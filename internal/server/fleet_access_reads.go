package server

import (
	"context"
	"net/http"
	"sync"
	"sync/atomic"

	"github.com/modelsphere/console/internal/iam"
)

type fleetAccessReadsKey struct{}

type fleetAccessReadKey struct {
	service  *fleetAccessService
	resource string
	name     string
	parent   string
}

type fleetAccessReads struct {
	mu      sync.Mutex
	entries map[fleetAccessReadKey]*fleetAccessRead
}

type fleetAccessRead struct {
	once  sync.Once
	value any
	err   error
}

func withFleetAccessReads(r *http.Request) *http.Request {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return r
	}
	reads := &fleetAccessReads{entries: make(map[fleetAccessReadKey]*fleetAccessRead)}
	return r.WithContext(context.WithValue(r.Context(), fleetAccessReadsKey{}, reads))
}

func readFleetAccess[T any](ctx context.Context, key fleetAccessReadKey, load func() (T, error)) (T, error) {
	reads, ok := ctx.Value(fleetAccessReadsKey{}).(*fleetAccessReads)
	if !ok {
		return load()
	}
	reads.mu.Lock()
	entry := reads.entries[key]
	if entry == nil {
		entry = &fleetAccessRead{}
		reads.entries[key] = entry
	}
	reads.mu.Unlock()
	entry.once.Do(func() { entry.value, entry.err = load() })
	if entry.err != nil {
		var zero T
		return zero, entry.err
	}
	return entry.value.(T), nil
}

func (a *fleetAccessService) scopeUser(ctx context.Context, name string) (*iam.User, error) {
	return readFleetAccess(ctx, fleetAccessReadKey{service: a, resource: "user", name: name}, func() (*iam.User, error) {
		if _, cached := ctx.Value(fleetAccessReadsKey{}).(*fleetAccessReads); cached {
			if user, ok := ctx.Value(activeUserKey).(*iam.User); ok && user != nil && user.Name == name {
				return user, nil
			}
		}
		return a.s.store.GetUser(ctx, name)
	})
}

func runFleetAccessReads(ctx context.Context, count int, load func(context.Context, int) error) error {
	if _, cached := ctx.Value(fleetAccessReadsKey{}).(*fleetAccessReads); !cached || count < 2 {
		for index := range count {
			if err := load(ctx, index); err != nil {
				return err
			}
		}
		return nil
	}
	return runBoundedReads(ctx, count, load)
}

func runBoundedReads(ctx context.Context, count int, load func(context.Context, int) error) error {
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	var next atomic.Int64
	var workers sync.WaitGroup
	for range min(count, 4) {
		workers.Go(func() {
			for ctx.Err() == nil {
				index := int(next.Add(1)) - 1
				if index >= count {
					return
				}
				if err := load(ctx, index); err != nil {
					cancel(err)
					return
				}
			}
		})
	}
	workers.Wait()
	return context.Cause(ctx)
}
