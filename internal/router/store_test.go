package router

import (
	"context"
	"errors"
	"log/slog"
	"maps"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

type fakeSecret struct {
	mu        sync.Mutex
	data      map[string][]byte
	version   int
	reads     int
	failReads error
	// conflicts makes the next n writes fail as if another replica wrote first.
	conflicts int
}

var secrets = schema.GroupResource{Resource: "secrets"}

func (f *fakeSecret) SecretVersioned(_ context.Context, _, name string) (map[string][]byte, string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.reads++
	if f.failReads != nil {
		return nil, "", f.failReads
	}
	if f.data == nil {
		return nil, "", apierrors.NewNotFound(secrets, name)
	}
	return maps.Clone(f.data), strconv.Itoa(f.version), nil
}

func (f *fakeSecret) WriteSecret(_ context.Context, _, name string, data map[string][]byte, create bool, version string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.conflicts > 0 {
		f.conflicts--
		f.version++
		return apierrors.NewConflict(secrets, name, errors.New("changed"))
	}
	switch {
	case create && f.data != nil:
		return apierrors.NewAlreadyExists(secrets, name)
	case !create && (f.data == nil || version != strconv.Itoa(f.version)):
		return apierrors.NewConflict(secrets, name, errors.New("changed"))
	}
	f.data = maps.Clone(data)
	f.version++
	return nil
}

type clock struct{ t time.Time }

func (c *clock) now() time.Time          { return c.t }
func (c *clock) advance(d time.Duration) { c.t = c.t.Add(d) }
func testStore(f *fakeSecret) (*Store, *clock) {
	c := &clock{t: time.Date(2026, 9, 27, 10, 0, 0, 0, time.UTC)}
	s := NewStore(f, "console", "console-api-keys", slog.New(slog.DiscardHandler))
	s.now = c.now
	return s, c
}

func TestParse(t *testing.T) {
	_, value, err := newKey()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(value, "ms_") || len(value) != len("ms_")+16+1+32 {
		t.Fatalf("value %q", value)
	}
	if _, _, ok := Parse(value); !ok {
		t.Fatalf("own value does not parse: %q", value)
	}
	for _, bad := range []string{"", "ms_", "sk-abc", "ms_0123456789abcdef", "ms_0123456789abcdeF_0123456789abcdef0123456789abcdef", "gpustack_0123456789abcdef_0123456789abcdef0123456789abcdef"} {
		if _, _, ok := Parse(bad); ok {
			t.Errorf("%q parsed", bad)
		}
	}
}

func TestCreateVerifyDelete(t *testing.T) {
	f := &fakeSecret{}
	s, c := testStore(f)
	ctx := context.Background()

	key, value, err := s.Create(ctx, Input{Name: " ci ", Models: []string{"qwen", "qwen", " "}, ExpiresIn: 7 * 24 * time.Hour, CreatedBy: "admin"})
	if err != nil {
		t.Fatal(err)
	}
	if key.Name != "ci" || len(key.Models) != 1 || key.ExpiresAt == nil || strings.Contains(string(f.data[key.ID]), value[len("ms_")+17:]) {
		t.Fatalf("stored %+v / %s", key, f.data[key.ID])
	}
	if key.Masked() != "ms_"+key.ID[:4]+"***" {
		t.Fatalf("masked %q", key.Masked())
	}

	got, err := s.Verify(ctx, value)
	if err != nil || got.ID != key.ID || !got.Allows("qwen") || got.Allows("llama") {
		t.Fatalf("verify: %+v %v", got, err)
	}
	wrong := value[:len(value)-1] + map[bool]string{true: "1", false: "0"}[value[len(value)-1] == '0']
	if _, err := s.Verify(ctx, wrong); !errors.Is(err, ErrInvalid) {
		t.Fatalf("wrong secret: %v", err)
	}
	if _, _, err := s.Create(ctx, Input{Name: "ci"}); !errors.Is(err, ErrExists) {
		t.Fatalf("duplicate name: %v", err)
	}

	c.advance(7 * 24 * time.Hour)
	if _, err := s.Verify(ctx, value); !errors.Is(err, ErrExpired) {
		t.Fatalf("expired: %v", err)
	}

	if err := s.Delete(ctx, key.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Verify(ctx, value); !errors.Is(err, ErrInvalid) {
		t.Fatalf("deleted: %v", err)
	}
	if err := s.Delete(ctx, key.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("delete twice: %v", err)
	}
}

func TestVerifyObservesRevocationAndRejectsStaleStorage(t *testing.T) {
	f := &fakeSecret{}
	here, c := testStore(f)
	there, _ := testStore(f)
	there.now = c.now
	ctx := t.Context()

	key, value, err := there.Create(ctx, Input{Name: "a"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := here.Verify(ctx, value); err != nil {
		t.Fatalf("new key from another replica: %v", err)
	}
	f.failReads = errors.New("apiserver down")
	if _, err := here.Verify(ctx, value); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("read error should fail closed: %v", err)
	}
	f.failReads = nil
	if err := there.Delete(ctx, key.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := here.Verify(ctx, value); !errors.Is(err, ErrInvalid) {
		t.Fatalf("deleted key should be rejected immediately: %v", err)
	}
}

func TestMigrationDeadlineAndStateSurviveKeyWrites(t *testing.T) {
	backend := &fakeSecret{}
	first, c := testStore(backend)
	second, _ := testStore(backend)
	second.now = c.now
	ctx := t.Context()
	key, value, err := first.Create(ctx, Input{Name: "legacy"})
	if err != nil {
		t.Fatal(err)
	}
	if err := first.RetireLegacyKeys(ctx, "site-a"); !errors.Is(err, ErrMigrationConflict) {
		t.Fatalf("direct retirement with legacy records: %v", err)
	}
	until := c.now().Add(time.Hour)
	backend.conflicts = 1
	if err := first.StartKeyMigration(ctx, "site-a", until); err != nil {
		t.Fatal(err)
	}
	if _, _, err := second.Create(ctx, Input{Name: "another legacy key"}); !errors.Is(err, ErrLegacyIssuanceClosed) {
		t.Fatalf("issuance did not freeze on the other replica: %v", err)
	}
	k, owned, _, err := second.reserveKey(ctx, KeyOwner{SiteID: "site-a", UID: "uid"}, "alice", "first", issuance{Name: "owned", FleetUIDs: []string{}}, nil)
	if err == nil {
		_, err = second.activateKey(ctx, k, "consumer-uid")
	}
	if err != nil {
		t.Fatal(err)
	}
	if _, err := first.Verify(ctx, value); err != nil {
		t.Fatalf("existing legacy key failed during overlap: %v", err)
	}
	c.advance(time.Hour)
	if _, err := first.Verify(ctx, value); !errors.Is(err, ErrInvalid) {
		t.Fatalf("legacy key survived deadline: %v", err)
	}
	if _, err := first.Verify(ctx, owned); err != nil {
		t.Fatalf("owned key failed after deadline: %v", err)
	}
	if err := second.StartKeyMigration(ctx, "site-a", until.Add(time.Hour)); !errors.Is(err, ErrMigrationConflict) {
		t.Fatalf("overlap could be restarted: %v", err)
	}
	if err := second.RetireLegacyKeys(ctx, "site-a"); err != nil {
		t.Fatal(err)
	}
	if err := first.Delete(ctx, key.ID); err != nil {
		t.Fatal(err)
	}
	status, err := second.KeyMigrationStatus(ctx)
	if err != nil || status.Phase != MigrationRetired || status.LegacyKeys != 0 || status.RetiredAt.IsZero() {
		t.Fatalf("retirement was lost on cleanup: %+v %v", status, err)
	}
}

func TestWritesRetryOnConflict(t *testing.T) {
	f := &fakeSecret{}
	s, _ := testStore(f)
	ctx := context.Background()
	if _, _, err := s.Create(ctx, Input{Name: "a"}); err != nil {
		t.Fatal(err)
	}
	f.conflicts = 2
	if _, _, err := s.Create(ctx, Input{Name: "b"}); err != nil {
		t.Fatalf("retried create: %v", err)
	}
	if len(f.data) != 2 {
		t.Fatalf("%d keys", len(f.data))
	}
	f.conflicts = writeTries
	if _, _, err := s.Create(ctx, Input{Name: "c"}); err == nil {
		t.Fatal("gave up after writeTries conflicts, want an error")
	}
}

func TestManagedCredentialLifecycleIsSharedAcrossReplicas(t *testing.T) {
	backend := &fakeSecret{}
	first, _ := testStore(backend)
	second, _ := testStore(backend)
	owner := KeyOwner{UID: "user", SiteID: "site-a"}
	ctx := t.Context()
	if err := first.RetireLegacyKeys(ctx, owner.SiteID); err != nil {
		t.Fatal(err)
	}
	input := issuance{Name: "power", FleetUIDs: []string{"fast", "deep"}}
	key, value, replay, err := first.reserveKey(ctx, owner, "alice", "request", input, nil)
	if err != nil || replay || !key.MatchesValue(value) {
		t.Fatalf("first signing: %v", err)
	}
	if _, err := second.Verify(ctx, value); !errors.Is(err, ErrInvalid) {
		t.Fatal("creating key usable")
	}
	backend.conflicts = 1
	key, err = first.activateKey(ctx, key, "consumer-uid")
	if err != nil {
		t.Fatal(err)
	}
	again, secret, replay, err := second.reserveKey(ctx, owner, "alice", "request", issuance{Name: "power", FleetUIDs: []string{"deep", "fast"}}, nil)
	if err != nil || !replay || secret != "" || again.ID != key.ID {
		t.Fatalf("idempotency failed: %v", err)
	}
	if _, _, _, err := second.reserveKey(ctx, owner, "alice", "request", issuance{Name: "other", FleetUIDs: []string{}}, nil); !errors.Is(err, errDifferentRequest) {
		t.Fatal("request token used with different content")
	}
	if _, err := second.GetActiveOwned(ctx, KeyOwner{SiteID: "site-b", UID: owner.UID}, key.ID); !errors.Is(err, ErrNotFound) {
		t.Fatal("key crossed sites")
	}
	if _, err := second.Verify(ctx, value); err != nil {
		t.Fatal(err)
	}
	if err := first.Delete(ctx, key.ID); !errors.Is(err, ErrNotFound) {
		t.Fatal("legacy manager deleted the managed key")
	}
	backend.conflicts = 1
	revoked, err := second.revokeKey(ctx, owner, key.ID)
	if err != nil || revoked.Hash != "" || revoked.ConsumerUID != "consumer-uid" {
		t.Fatal("revocation lost identity or did not erase hash")
	}
	if _, err := first.Verify(ctx, value); !errors.Is(err, ErrInvalid) {
		t.Fatal("revocation not immediately visible to peer")
	}
	if err := first.finishCleanup(ctx, revoked); err != nil {
		t.Fatal(err)
	}
	again, secret, replay, err = second.reserveKey(ctx, owner, "alice", "request", input, nil)
	if err != nil || !replay || secret != "" || again.State != KeyDeleted || again.ID != key.ID {
		t.Fatal("late issuance replay revived revoked key")
	}
}

type cleanupResources struct {
	KeyResources
	removed []Key
	err     error
}

func (f *cleanupResources) RemoveKey(_ context.Context, key Key) error {
	f.removed = append(f.removed, key)
	return f.err
}

func TestCleanupResumesWithoutResurrectingKey(t *testing.T) {
	s, c := testStore(&fakeSecret{})
	ctx := t.Context()
	owner := KeyOwner{UID: "owner", SiteID: "site-a"}
	if err := s.RetireLegacyKeys(ctx, owner.SiteID); err != nil {
		t.Fatal(err)
	}
	issue := func(name string, days int) (Key, string) {
		t.Helper()
		key, value, _, err := s.reserveKey(ctx, owner, "person", name, issuance{Name: name, ExpiresInDays: days, FleetUIDs: []string{}}, nil)
		if err != nil {
			t.Fatal(err)
		}
		key, err = s.activateKey(ctx, key, "consumer-"+name)
		if err != nil {
			t.Fatal(err)
		}
		return key, value
	}
	expired, v1 := issue("expire", 7)
	keep, v2 := issue("keep", 0)
	c.advance(8 * 24 * time.Hour)
	cleanup := &cleanupResources{err: errors.New("controller offline")}
	active := func(context.Context, Key) (bool, error) { return true, nil }
	if err := s.CleanManagedKeys(ctx, owner.SiteID, cleanup, active); err == nil || len(cleanup.removed) != 1 || cleanup.removed[0].ConsumerUID != expired.ConsumerUID {
		t.Fatal("failed removal was not tracked safely")
	}
	if _, err := s.Verify(ctx, v1); !errors.Is(err, ErrInvalid) {
		t.Fatal("revoked key was accepted while cleanup was failing")
	}
	if _, err := s.Verify(ctx, v2); err != nil {
		t.Fatal("unrelated credential stopped working")
	}
	cleanup.err = nil
	if err := s.CleanManagedKeys(ctx, owner.SiteID, cleanup, active); err != nil || len(cleanup.removed) != 2 || cleanup.removed[1].ID != expired.ID {
		t.Fatal("cleanup did not retry")
	}
	if err := s.CleanManagedKeys(ctx, owner.SiteID, cleanup, func(ctx context.Context, key Key) (bool, error) { return false, errors.New("IAM unavailable") }); err == nil || len(cleanup.removed) != 2 {
		t.Fatal("identity outage was confused with a disabled account")
	}
	if err := s.CleanManagedKeys(ctx, owner.SiteID, cleanup, func(context.Context, Key) (bool, error) { return false, nil }); err != nil || len(cleanup.removed) != 3 || cleanup.removed[2].ID != keep.ID {
		t.Fatal("disabled account resources were not removed")
	}
}

func TestInterruptedCreationCannotBeActivatedAfterDelete(t *testing.T) {
	s, c := testStore(&fakeSecret{})
	ctx := t.Context()
	owner := KeyOwner{UID: "u", SiteID: "s"}
	if err := s.RetireLegacyKeys(ctx, owner.SiteID); err != nil {
		t.Fatal(err)
	}
	k, value, _, err := s.reserveKey(ctx, owner, "name", "request", issuance{Name: "interrupted", FleetUIDs: []string{}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	deleted, err := s.revokeKey(ctx, owner, k.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.activateKey(ctx, k, "late-consumer"); !errors.Is(err, ErrNotFound) {
		t.Fatal("stale create reactivated a deleted credential")
	}
	if _, err := s.Verify(ctx, value); !errors.Is(err, ErrInvalid) {
		t.Fatal("abandoned secret accepted")
	}
	res := new(cleanupResources)
	if err := s.cleanupKey(ctx, deleted, res); err != nil || len(res.removed) != 0 {
		t.Fatal("cleared creation record while resource writes could still be in flight")
	}
	c.advance(3 * time.Minute)
	if err := s.CleanManagedKeys(ctx, owner.SiteID, res, func(context.Context, Key) (bool, error) { return true, nil }); err != nil || len(res.removed) != 1 || res.removed[0].ID != k.ID {
		t.Fatal("did not collect interrupted create")
	}
	other, _, _, err := s.reserveKey(ctx, owner, "name", "other", issuance{Name: "interrupted", FleetUIDs: []string{}}, nil)
	if err != nil || other.ID == k.ID {
		t.Fatal("replacement reused the abandoned consumer identity")
	}
}

func TestLostActivationAcknowledgementKeepsActiveKey(t *testing.T) {
	s, _ := testStore(&fakeSecret{})
	ctx := t.Context()
	owner := KeyOwner{UID: "u", SiteID: "s"}
	if err := s.RetireLegacyKeys(ctx, owner.SiteID); err != nil {
		t.Fatal(err)
	}
	k, value, _, err := s.reserveKey(ctx, owner, "name", "request", issuance{Name: "service", FleetUIDs: []string{}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.activateKey(ctx, k, "consumer"); err != nil {
		t.Fatal(err)
	}
	if err := s.abandonCreation(ctx, owner, k.ID); !errors.Is(err, errReplay) {
		t.Fatal("late compensation revoked an active credential")
	}
	if _, err := s.Verify(ctx, value); err != nil {
		t.Fatal(err)
	}
}
