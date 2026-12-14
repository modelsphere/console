package router

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
)

type KeyState string

const (
	KeyCreating KeyState = "creating"
	KeyActive   KeyState = "active"
	KeyDeleting KeyState = "deleting"
	KeyDeleted  KeyState = "deleted"
)

type KeyFleet struct {
	FleetUID    string `json:"fleetUID"`
	Namespace   string `json:"namespace"`
	FleetName   string `json:"fleetName"`
	DefaultName string `json:"defaultName"`
	State       string `json:"state,omitempty"`
}

type KeyScope struct {
	Fleets      []KeyFleet
	Revision    uint64
	ConsumerUID string
}

type KeyResources interface {
	ScopeOptions(context.Context, KeyOwner) ([]KeyFleet, error)
	ProvisionKey(context.Context, Key, string, []string) (KeyScope, error)
	KeyScope(context.Context, Key) (KeyScope, error)
	ReplaceKeyScope(context.Context, Key, uint64, []string) (KeyScope, error)
	RemoveKey(context.Context, Key) error
}

var (
	errReplay           = errors.New("existing issuance request")
	errDifferentRequest = errors.New("idempotency key already used for different input")
)

func (k Key) active() bool { return k.State == KeyActive && k.ConsumerUID != "" }

type issuance struct {
	Name          string   `json:"name"`
	Description   string   `json:"description,omitempty"`
	ExpiresInDays int      `json:"expiresInDays"`
	FleetUIDs     []string `json:"fleetUIDs"`
}

func validateFleetUIDs(ids []string) error {
	if ids == nil {
		return fmt.Errorf("%w: fleetUIDs must be an explicit array", ErrBadScope)
	}
	seen := make(map[string]bool, len(ids))
	for _, uid := range ids {
		if uid == "" || strings.TrimSpace(uid) != uid || len(uid) > 128 || seen[uid] {
			return fmt.Errorf("%w: invalid or duplicate Fleet UID", ErrBadScope)
		}
		seen[uid] = true
	}
	return nil
}

func issuanceFingerprint(owner KeyOwner, requestID string, in issuance) (string, string) {
	sorted := slices.Clone(in.FleetUIDs)
	slices.Sort(sorted)
	in.FleetUIDs = sorted
	raw, _ := json.Marshal(in)
	return digest(owner.SiteID+"\x00"+owner.UID+"\x00", requestID), digest("", string(raw))
}

// A reserved credential cannot authenticate until the consumer reference has been committed.
func (s *Store) reserveKey(ctx context.Context, owner KeyOwner, username, idempotencyKey string, in issuance, validate func() error) (Key, string, bool, error) {
	requestID, hash := issuanceFingerprint(owner, idempotencyKey, in)
	key, value, err := newKey()
	if err != nil {
		return Key{}, "", false, err
	}
	key.Name, key.Description, key.OwnerUID, key.SiteID, key.CreatedBy = in.Name, in.Description, owner.UID, owner.SiteID, username
	key.State, key.RequestID, key.RequestHash, key.CreatedAt = KeyCreating, requestID, hash, s.now().UTC()
	if in.ExpiresInDays > 0 {
		t := key.CreatedAt.Add(time.Duration(in.ExpiresInDays) * 24 * time.Hour)
		key.ExpiresAt = &t
	}
	var existing Key
	err = s.mutate(ctx, func(state *keySnapshot) error {
		if state.migration.Site != owner.SiteID || owner.SiteID == "" || owner.UID == "" {
			return ErrMigrationInactive
		}
		for _, k := range state.keys {
			if k.belongsTo(owner) && k.RequestID == requestID {
				if k.RequestHash != hash {
					return errDifferentRequest
				}
				existing = k
				return errReplay
			}
		}
		for _, k := range state.keys {
			if k.belongsTo(owner) && k.Name == in.Name && k.State != KeyDeleting && k.State != KeyDeleted {
				return ErrExists
			}
		}
		if validate != nil {
			if err := validate(); err != nil {
				return err
			}
		}
		if _, exists := state.keys[key.ID]; exists {
			return ErrExists
		}
		state.keys[key.ID] = key
		return nil
	})
	if errors.Is(err, errReplay) {
		return existing, "", true, nil
	}
	return key, value, false, err
}

func (s *Store) activateKey(ctx context.Context, key Key, uid string) (Key, error) {
	if uid == "" {
		return key, ErrUnavailable
	}
	err := s.mutate(ctx, func(state *keySnapshot) error {
		k, ok := state.keys[key.ID]
		if !ok || k.State != KeyCreating || k.RequestID != key.RequestID {
			return ErrNotFound
		}
		k.State, k.ConsumerUID = KeyActive, uid
		state.keys[k.ID] = k
		key = k
		return nil
	})
	return key, err
}

func (s *Store) ownedKey(ctx context.Context, owner KeyOwner, id string) (Key, error) {
	data, _, _, err := s.readSecret(ctx)
	if err != nil {
		return Key{}, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	var k Key
	if json.Unmarshal(data[id], &k) != nil || k.ID != id || !k.belongsTo(owner) || k.State == KeyDeleted || k.State == KeyDeleting {
		return Key{}, ErrNotFound
	}
	return k, nil
}

func (s *Store) GetActiveOwned(ctx context.Context, owner KeyOwner, id string) (Key, error) {
	k, err := s.ownedKey(ctx, owner, id)
	if err != nil {
		return Key{}, err
	}
	if !k.active() {
		return Key{}, ErrInvalid
	}
	if k.Expired(s.now()) {
		return Key{}, ErrExpired
	}
	return k, nil
}

func (s *Store) OwnedKeys(ctx context.Context, owner KeyOwner) ([]Key, error) {
	ks, err := s.listFor(ctx, owner)
	return slices.DeleteFunc(ks, func(k Key) bool { return k.State == KeyDeleted || k.State == KeyDeleting }), err
}

func (s *Store) revokeKey(ctx context.Context, owner KeyOwner, id string) (Key, error) {
	var key Key
	err := s.mutate(ctx, func(state *keySnapshot) error {
		k, ok := state.keys[id]
		if !ok || !k.belongsTo(owner) || k.State == KeyDeleted {
			return ErrNotFound
		}
		k.State, k.Hash, k.Salt = KeyDeleting, "", ""
		state.keys[id], key = k, k
		return nil
	})
	return key, err
}

func (s *Store) finishCleanup(ctx context.Context, key Key) error {
	return s.mutate(ctx, func(state *keySnapshot) error {
		k, ok := state.keys[key.ID]
		if !ok || k.State == KeyDeleted {
			return errReplay
		}
		if k.State != KeyDeleting {
			return ErrStaleKey
		}
		k.State, k.DeletedAt = KeyDeleted, s.now().UTC()
		state.keys[k.ID] = k
		return nil
	})
}

// CleanManagedKeys leaves a durable tombstone while Kubernetes removal is pending.
// Leave time for canceled create requests to finish before collecting partial resources.
func (s *Store) CleanManagedKeys(ctx context.Context, site string, resources KeyResources, ownerActive func(context.Context, Key) (bool, error)) error {
	state, err := s.read(ctx)
	if err != nil {
		return err
	}
	var result error
	for _, k := range state.keys {
		if k.SiteID != site || !k.hasOwner() {
			continue
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if k.State == KeyDeleted {
			if s.now().Sub(k.DeletedAt) > 24*time.Hour {
				err := s.mutate(ctx, func(snapshot *keySnapshot) error {
					if old := snapshot.keys[k.ID]; old.State != KeyDeleted || !old.DeletedAt.Equal(k.DeletedAt) {
						return errReplay
					}
					delete(snapshot.keys, k.ID)
					return nil
				})
				if !errors.Is(err, errReplay) {
					result = errors.Join(result, err)
				}
			}
			continue
		}
		if k.State == KeyCreating && s.now().Sub(k.CreatedAt) < 2*time.Minute {
			continue
		}
		if k.State == KeyActive && !k.Expired(s.now()) {
			ok, err := ownerActive(ctx, k)
			if err != nil {
				result = errors.Join(result, err)
				continue
			}
			if ok {
				continue
			}
		}
		if k.State != KeyDeleting {
			k, err = s.revokeKey(ctx, KeyOwner{UID: k.OwnerUID, SiteID: site}, k.ID)
			if errors.Is(err, ErrNotFound) {
				continue
			}
			if err != nil {
				result = errors.Join(result, err)
				continue
			}
		}
		if err := s.cleanupKey(ctx, k, resources); err != nil {
			result = errors.Join(result, err)
		}
	}
	return result
}

func (s *Store) cleanupKey(ctx context.Context, k Key, resources KeyResources) error {
	// A cancellation/deletion can race the initial Kubernetes CREATE calls.
	if k.ConsumerUID == "" && s.now().Sub(k.CreatedAt) < 2*time.Minute {
		return nil
	}
	if err := resources.RemoveKey(ctx, k); err != nil {
		return err
	}
	err := s.finishCleanup(ctx, k)
	if errors.Is(err, errReplay) {
		return nil
	}
	return err
}

func (s *Store) abandonCreation(ctx context.Context, owner KeyOwner, id string) error {
	return s.mutate(ctx, func(state *keySnapshot) error {
		k, ok := state.keys[id]
		if !ok || !k.belongsTo(owner) || k.State != KeyCreating {
			return errReplay
		}
		k.State, k.Hash, k.Salt = KeyDeleting, "", ""
		state.keys[id] = k
		return nil
	})
}
