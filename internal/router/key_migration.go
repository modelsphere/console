package router

import (
	"context"
	"errors"
	"time"
)

const (
	migrationEntry    = "_modelsphere_key_migration"
	MigrationPrepared = "prepared"
	MigrationOverlap  = "overlap"
	MigrationRetired  = "retired"
)

var (
	ErrLegacyIssuanceClosed = errors.New("legacy API key issuance is closed")
	ErrMigrationInactive    = errors.New("the site has not enabled owner-scoped API keys")
	ErrMigrationConflict    = errors.New("the requested key migration transition is not allowed")
)

type KeyMigration struct {
	Site        string    `json:"site,omitempty"`
	LegacyUntil time.Time `json:"legacyUntil,omitzero"`
	RetiredAt   time.Time `json:"retiredAt,omitzero"`
}

func (m KeyMigration) valid() bool {
	return m.Site != "" && (!m.LegacyUntil.IsZero() || !m.RetiredAt.IsZero())
}

func (m KeyMigration) Phase(now time.Time) string {
	switch {
	case m.Site == "":
		return MigrationPrepared
	case !m.RetiredAt.IsZero() || !now.Before(m.LegacyUntil):
		return MigrationRetired
	default:
		return MigrationOverlap
	}
}

type KeyMigrationStatus struct {
	KeyMigration
	Phase      string `json:"phase"`
	LegacyKeys int    `json:"legacyKeys"`
}

func (s *Store) KeyMigration(ctx context.Context) (KeyMigration, error) {
	_, _, migration, err := s.readSecret(ctx)
	return migration, err
}

func (s *Store) KeyMigrationStatus(ctx context.Context) (KeyMigrationStatus, error) {
	state, err := s.read(ctx)
	if err != nil {
		return KeyMigrationStatus{}, err
	}
	count := 0
	for _, key := range state.keys {
		if !key.hasOwner() {
			count++
		}
	}
	return KeyMigrationStatus{KeyMigration: state.migration, Phase: state.migration.Phase(s.now()), LegacyKeys: count}, nil
}

func (s *Store) StartKeyMigration(ctx context.Context, site string, until time.Time) error {
	return s.mutate(ctx, func(state *keySnapshot) error {
		phase := state.migration.Phase(s.now())
		if phase == MigrationOverlap && state.migration.Site == site && state.migration.LegacyUntil.Equal(until) {
			return nil
		}
		if phase != MigrationPrepared {
			return ErrMigrationConflict
		}
		if site == "" || !until.After(s.now()) {
			return ErrBadInput
		}
		state.migration = KeyMigration{Site: site, LegacyUntil: until.UTC()}
		return nil
	})
}

func (s *Store) RetireLegacyKeys(ctx context.Context, site string) error {
	return s.mutate(ctx, func(state *keySnapshot) error {
		m := &state.migration
		if site == "" || (m.Site != "" && m.Site != site) {
			return ErrMigrationConflict
		}
		if m.Site == "" {
			for _, key := range state.keys {
				if !key.hasOwner() {
					return ErrMigrationConflict
				}
			}
		}
		if m.RetiredAt.IsZero() {
			m.Site, m.RetiredAt = site, s.now().UTC()
		}
		return nil
	})
}
