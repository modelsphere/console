package router

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync/atomic"
	"testing"
	"time"
)

type listScopeResources struct {
	KeyResources
	scope func(context.Context, Key) (KeyScope, error)
}

func (f listScopeResources) KeyScope(ctx context.Context, key Key) (KeyScope, error) {
	return f.scope(ctx, key)
}

func ownKeyListFixture(t *testing.T, count int) (*Router, KeyOwner, []Key) {
	t.Helper()
	secret := &fakeSecret{data: map[string][]byte{}}
	store, clock := testStore(secret)
	owner := KeyOwner{UID: "owner", SiteID: "site"}
	for i := range count {
		key := Key{ID: string(rune('a' + i)), Name: string(rune('a' + i)), OwnerUID: owner.UID, SiteID: owner.SiteID,
			CreatedBy: "person", State: KeyActive, ConsumerUID: "consumer", CreatedAt: clock.t.Add(time.Duration(i) * time.Second)}
		value, err := json.Marshal(key)
		if err != nil {
			t.Fatal(err)
		}
		secret.data[key.ID] = value
	}
	keys, err := store.OwnedKeys(t.Context(), owner)
	if err != nil {
		t.Fatal(err)
	}
	return &Router{keys: store, log: slog.New(slog.DiscardHandler)}, owner, keys
}

func waitScopeCall(t *testing.T, ctx context.Context, calls <-chan string) string {
	t.Helper()
	select {
	case id := <-calls:
		return id
	case <-ctx.Done():
		t.Fatal("scope call did not complete")
		return ""
	}
}

func TestListOwnKeysBoundsConcurrentReadsAndPreservesOrder(t *testing.T) {
	router, owner, keys := ownKeyListFixture(t, 9)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	started := make(chan string, len(keys))
	finished := make(chan string, len(keys))
	permits := make(map[string]chan struct{}, len(keys))
	for _, key := range keys {
		permits[key.ID] = make(chan struct{})
	}
	var active, peak atomic.Int32
	resources := listScopeResources{scope: func(ctx context.Context, key Key) (KeyScope, error) {
		current := active.Add(1)
		defer active.Add(-1)
		for current > peak.Load() {
			previous := peak.Load()
			if current <= previous || peak.CompareAndSwap(previous, current) {
				break
			}
		}
		started <- key.ID
		select {
		case <-permits[key.ID]:
		case <-ctx.Done():
			return KeyScope{}, ctx.Err()
		}
		finished <- key.ID
		return KeyScope{Fleets: []KeyFleet{{FleetUID: key.ID}}}, nil
	}}
	response := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		router.ListOwnKeys(response, httptest.NewRequest(http.MethodGet, "/", nil).WithContext(ctx), owner, resources)
	}()
	batch := make([]string, 4)
	for i := range batch {
		batch[i] = waitScopeCall(t, ctx, started)
	}
	select {
	case id := <-started:
		t.Fatalf("fifth concurrent scope read: %s", id)
	default:
	}
	for _, id := range slices.Backward(batch) {
		close(permits[id])
		if got := waitScopeCall(t, ctx, finished); got != id {
			t.Fatalf("finished %s, want %s", got, id)
		}
	}
	for range len(keys) - len(batch) {
		close(permits[waitScopeCall(t, ctx, started)])
	}
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("list did not finish")
	}
	if response.Code != http.StatusOK || peak.Load() != 4 {
		t.Fatalf("status = %d, peak concurrent reads = %d", response.Code, peak.Load())
	}
	var body struct{ Items []ownedKeyView }
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || len(body.Items) != len(keys) {
		t.Fatalf("invalid response: %v, %s", err, response.Body.String())
	}
	for i, key := range keys {
		if body.Items[i].ID != key.ID || len(body.Items[i].FleetUIDs) != 1 || body.Items[i].FleetUIDs[0] != key.ID {
			t.Fatalf("item %d out of order: %+v, want %s", i, body.Items[i], key.ID)
		}
	}
}

func TestListOwnKeysCancelsOtherReadsAndReturnsNoPartialList(t *testing.T) {
	router, owner, keys := ownKeyListFixture(t, 8)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	started := make(chan string, len(keys))
	canceled := make(chan string, len(keys))
	fail := make(chan struct{})
	resources := listScopeResources{scope: func(ctx context.Context, key Key) (KeyScope, error) {
		started <- key.ID
		if key.ID == keys[0].ID {
			select {
			case <-fail:
				return KeyScope{}, errors.New("scope dependency failed")
			case <-ctx.Done():
				return KeyScope{}, ctx.Err()
			}
		}
		<-ctx.Done()
		canceled <- key.ID
		return KeyScope{}, ctx.Err()
	}}
	response := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		router.ListOwnKeys(response, httptest.NewRequest(http.MethodGet, "/", nil).WithContext(ctx), owner, resources)
	}()
	for range 4 {
		waitScopeCall(t, ctx, started)
	}
	close(fail)
	for range 3 {
		waitScopeCall(t, ctx, canceled)
	}
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("failure did not stop the list")
	}
	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	var body map[string]json.RawMessage
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || body["items"] != nil {
		t.Fatalf("returned partial key list: %s", response.Body.String())
	}
	select {
	case id := <-started:
		t.Fatalf("started a new scope read after failure: %s", id)
	default:
	}
}
