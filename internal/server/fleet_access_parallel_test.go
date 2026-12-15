package server

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"sync/atomic"
	"testing"
	"time"
)

func receiveFleetRead[T any](t *testing.T, ctx context.Context, results <-chan T) T {
	t.Helper()
	select {
	case result := <-results:
		return result
	case <-ctx.Done():
		t.Fatal("Fleet read did not finish")
		var zero T
		return zero
	}
}

func TestRunFleetAccessReadsBoundsConcurrency(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	ctx = fleetReadContext(ctx, http.MethodGet)
	const count = 11
	started := make(chan int, count)
	release := make(chan struct{})
	var active, peak atomic.Int32
	var calls [count]atomic.Int32
	done := make(chan error, 1)
	go func() {
		done <- runFleetAccessReads(ctx, count, func(ctx context.Context, index int) error {
			calls[index].Add(1)
			current := active.Add(1)
			defer active.Add(-1)
			for previous := peak.Load(); current > previous; previous = peak.Load() {
				if peak.CompareAndSwap(previous, current) {
					break
				}
			}
			started <- index
			select {
			case <-release:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		})
	}()
	for range 4 {
		receiveFleetRead(t, ctx, started)
	}
	select {
	case index := <-started:
		t.Fatalf("started fifth concurrent read: %d", index)
	default:
	}
	close(release)
	if err := receiveFleetRead(t, ctx, done); err != nil {
		t.Fatal(err)
	}
	if peak.Load() != 4 || active.Load() != 0 {
		t.Fatalf("peak = %d, active after return = %d", peak.Load(), active.Load())
	}
	for index := range calls {
		if got := calls[index].Load(); got != 1 {
			t.Errorf("index %d read %d times; want 1", index, got)
		}
	}
}

func TestRunFleetAccessReadsCancelsAndJoinsOnFailure(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	ctx = fleetReadContext(ctx, http.MethodGet)
	started := make(chan int, 8)
	canceled := make(chan int, 4)
	fail, finish := make(chan struct{}), make(chan struct{})
	want := errors.New("Fleet dependency failed")
	done := make(chan error, 1)
	go func() {
		done <- runFleetAccessReads(ctx, 8, func(ctx context.Context, index int) error {
			started <- index
			if index == 0 {
				select {
				case <-fail:
					return want
				case <-ctx.Done():
					return ctx.Err()
				}
			}
			<-ctx.Done()
			canceled <- index
			select {
			case <-finish:
			case <-t.Context().Done():
			}
			return ctx.Err()
		})
	}()
	for range 4 {
		receiveFleetRead(t, ctx, started)
	}
	close(fail)
	for range 3 {
		receiveFleetRead(t, ctx, canceled)
	}
	select {
	case err := <-done:
		t.Fatalf("returned before canceled workers exited: %v", err)
	default:
	}
	close(finish)
	if err := receiveFleetRead(t, ctx, done); !errors.Is(err, want) {
		t.Fatalf("error = %v, want original dependency failure", err)
	}
	select {
	case index := <-started:
		t.Fatalf("started read %d after failure", index)
	default:
	}
}

func TestRunFleetAccessReadsKeepsWritesAndBackgroundSerial(t *testing.T) {
	for _, method := range []string{"background", http.MethodPost, http.MethodPatch, http.MethodDelete} {
		t.Run(method, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			if method != "background" {
				ctx = fleetReadContext(ctx, method)
			}
			started := make(chan int, 6)
			release := make(chan struct{})
			want := errors.New("stop serial reads")
			done := make(chan error, 1)
			go func() {
				done <- runFleetAccessReads(ctx, 6, func(ctx context.Context, index int) error {
					started <- index
					if index == 0 {
						select {
						case <-release:
						case <-ctx.Done():
							return ctx.Err()
						}
					}
					if index == 2 {
						return want
					}
					return nil
				})
			}()
			if index := receiveFleetRead(t, ctx, started); index != 0 {
				t.Fatalf("first index = %d, want 0", index)
			}
			select {
			case index := <-started:
				t.Fatalf("read %d started before read 0 finished", index)
			case <-time.After(20 * time.Millisecond):
			}
			close(release)
			if err := receiveFleetRead(t, ctx, done); !errors.Is(err, want) {
				t.Fatalf("error = %v, want original dependency failure", err)
			}
			close(started)
			indices := []int{}
			for index := range started {
				indices = append(indices, index)
			}
			if !slices.Equal(indices, []int{1, 2}) {
				t.Fatalf("remaining reads = %v, want [1 2]", indices)
			}
		})
	}
}
