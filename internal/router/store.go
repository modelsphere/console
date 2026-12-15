package router

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

var (
	ErrInvalid     = errors.New("invalid api key")
	ErrExpired     = errors.New("api key expired")
	ErrExists      = errors.New("an api key with this name already exists")
	ErrNotFound    = errors.New("api key not found")
	ErrUnavailable = errors.New("api keys cannot be read")
	ErrBadInput    = errors.New("bad api key input")
	ErrBadScope    = errors.New("invalid model scope")
	ErrStaleKey    = errors.New("API key changed; refresh and try again")
)

// backend is the one Secret the keys live in.
type backend interface {
	SecretVersioned(ctx context.Context, namespace, name string) (map[string][]byte, string, error)
	WriteSecret(ctx context.Context, namespace, name string, data map[string][]byte, create bool, resourceVersion string) error
}

const writeTries = 5

// Store keeps the keys in one Secret, one entry per key id holding its JSON.
type Store struct {
	b         backend
	namespace string
	name      string
	log       *slog.Logger
	now       func() time.Time
}

func NewStore(b backend, namespace, name string, log *slog.Logger) *Store {
	return &Store{b: b, namespace: namespace, name: name, log: log, now: time.Now}
}

func (s *Store) Ref() string { return s.namespace + "/" + s.name }

type Input struct {
	Name        string
	Description string
	Models      []string
	// ExpiresIn zero means the key never expires.
	ExpiresIn time.Duration
	CreatedBy string
}

// Create issues a key and returns its plaintext value, the only time it exists.
func (s *Store) Create(ctx context.Context, in Input) (Key, string, error) {
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" {
		return Key{}, "", fmt.Errorf("%w: name is required", ErrBadInput)
	}
	if in.ExpiresIn < 0 {
		return Key{}, "", fmt.Errorf("%w: expiry must not be negative", ErrBadInput)
	}
	key, value, err := newKey()
	if err != nil {
		return Key{}, "", err
	}
	key.Name = in.Name
	key.Description = strings.TrimSpace(in.Description)
	key.Models = cleanModels(in.Models)
	key.CreatedBy = in.CreatedBy
	key.CreatedAt = s.now().UTC().Truncate(time.Second)
	if in.ExpiresIn > 0 {
		at := key.CreatedAt.Add(in.ExpiresIn)
		key.ExpiresAt = &at
	}
	err = s.mutate(ctx, func(state *keySnapshot) error {
		if state.migration.Site != "" {
			return ErrLegacyIssuanceClosed
		}
		for _, k := range state.keys {
			if k.Name == key.Name && !k.hasOwner() {
				return ErrExists
			}
		}
		state.keys[key.ID] = key
		return nil
	})
	if err != nil {
		return Key{}, "", err
	}
	return key, value, nil
}

func (s *Store) Delete(ctx context.Context, id string) error {
	return s.deleteFor(ctx, KeyOwner{}, id)
}

func (s *Store) deleteFor(ctx context.Context, owner KeyOwner, id string) error {
	return s.mutate(ctx, func(state *keySnapshot) error {
		if k, ok := state.keys[id]; !ok || !k.belongsTo(owner) {
			return ErrNotFound
		}
		delete(state.keys, id)
		return nil
	})
}

// List reads the Secret afresh, newest first.
func (s *Store) List(ctx context.Context) ([]Key, error) {
	return s.listFor(ctx, KeyOwner{})
}

func (s *Store) listFor(ctx context.Context, owner KeyOwner) ([]Key, error) {
	state, err := s.read(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]Key, 0)
	for _, key := range state.keys {
		if key.belongsTo(owner) {
			out = append(out, key)
		}
	}
	slices.SortFunc(out, func(a, b Key) int { return b.CreatedAt.Compare(a.CreatedAt) })
	return out, nil
}

func (s *Store) Verify(ctx context.Context, value string) (Key, error) {
	key, _, err := s.VerifyCurrent(ctx, value)
	return key, err
}

// VerifyCurrent reads the key and migration phase in a single Secret version.
func (s *Store) VerifyCurrent(ctx context.Context, value string) (Key, KeyMigration, error) {
	id, secret, ok := Parse(value)
	if !ok {
		return Key{}, KeyMigration{}, ErrInvalid
	}
	data, _, migration, err := s.readSecret(ctx)
	if err != nil {
		return Key{}, KeyMigration{}, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	var key Key
	found := json.Unmarshal(data[id], &key) == nil && key.ID == id
	now := s.now()
	if !key.hasOwner() && migration.Phase(now) == MigrationRetired {
		return Key{}, migration, ErrInvalid
	}
	key, err = checkKey(key, found, secret, now)
	return key, migration, err
}

func checkKey(key Key, found bool, secret string, now time.Time) (Key, error) {
	if !found || (key.hasOwner() && !key.active()) || !key.matches(secret) {
		return Key{}, ErrInvalid
	}
	if key.Expired(now) {
		return Key{}, ErrExpired
	}
	return key, nil
}

// mutate is a read-modify-write of the Secret, retried when another replica
// wrote in between.
func (s *Store) mutate(ctx context.Context, change func(*keySnapshot) error) error {
	for try := 1; ; try++ {
		state, err := s.read(ctx)
		if err != nil {
			return err
		}
		if err := change(state); err != nil {
			return err
		}
		err = s.write(ctx, state)
		if err == nil {
			return nil
		}
		if try < writeTries && (apierrors.IsConflict(err) || apierrors.IsAlreadyExists(err)) {
			continue
		}
		return fmt.Errorf("write api keys %s: %w", s.Ref(), err)
	}
}

type keySnapshot struct {
	keys      map[string]Key
	version   *string
	migration KeyMigration
}

// A nil version means the Secret has yet to be created.
func (s *Store) read(ctx context.Context) (*keySnapshot, error) {
	data, version, migration, err := s.readSecret(ctx)
	if err != nil {
		return nil, err
	}
	state := &keySnapshot{keys: make(map[string]Key, len(data)), version: version, migration: migration}
	for id, raw := range data {
		if id == migrationEntry {
			continue
		}
		var k Key
		if err := json.Unmarshal(raw, &k); err != nil || k.ID != id {
			s.log.Warn("api key entry skipped: not a key this console wrote", "secret", s.Ref(), "entry", id)
			continue
		}
		state.keys[id] = k
	}
	return state, nil
}

func (s *Store) readSecret(ctx context.Context) (map[string][]byte, *string, KeyMigration, error) {
	data, rv, err := s.b.SecretVersioned(ctx, s.namespace, s.name)
	if apierrors.IsNotFound(err) {
		return nil, nil, KeyMigration{}, nil
	}
	if err != nil {
		return nil, nil, KeyMigration{}, fmt.Errorf("read api keys %s: %w", s.Ref(), err)
	}
	var migration KeyMigration
	if raw, ok := data[migrationEntry]; ok {
		if json.Unmarshal(raw, &migration) != nil || !migration.valid() {
			return nil, nil, KeyMigration{}, errors.New("invalid API key migration record")
		}
	}
	return data, &rv, migration, nil
}

func (s *Store) write(ctx context.Context, state *keySnapshot) error {
	data := make(map[string][]byte, len(state.keys)+1)
	for id, k := range state.keys {
		raw, err := json.Marshal(k)
		if err != nil {
			return err
		}
		data[id] = raw
	}
	if state.migration.Site != "" {
		raw, err := json.Marshal(state.migration)
		if err != nil {
			return err
		}
		data[migrationEntry] = raw
	}
	if state.version == nil {
		return s.b.WriteSecret(ctx, s.namespace, s.name, data, true, "")
	}
	return s.b.WriteSecret(ctx, s.namespace, s.name, data, false, *state.version)
}

func cleanModels(models []string) []string {
	var out []string
	for _, m := range models {
		if m = strings.TrimSpace(m); m != "" && !slices.Contains(out, m) {
			out = append(out, m)
		}
	}
	return out
}
