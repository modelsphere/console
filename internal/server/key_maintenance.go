package server

import (
	"context"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/uuid"
	"k8s.io/client-go/tools/leaderelection"
	"k8s.io/client-go/tools/leaderelection/resourcelock"
)

// Only one replica needs to read gateway dumps and reconcile the site's keys.
// User requests on every replica still read the shared authorization state.
func (s *Server) runKeyMaintenance(ctx context.Context) {
	a := s.fleetAccess
	lock := &resourcelock.LeaseLock{
		LeaseMeta:  metav1.ObjectMeta{Name: "console-key-maintenance-" + a.installation, Namespace: a.namespace},
		Client:     s.kube.Typed().CoordinationV1(),
		LockConfig: resourcelock.ResourceLockConfig{Identity: string(uuid.NewUUID())},
	}
	for ctx.Err() == nil {
		e, err := leaderelection.NewLeaderElector(leaderelection.LeaderElectionConfig{
			Lock: lock, LeaseDuration: 15 * time.Second, RenewDeadline: 10 * time.Second, RetryPeriod: 2 * time.Second,
			Callbacks: leaderelection.LeaderCallbacks{
				OnStartedLeading: func(leader context.Context) { go s.runKeyCleanup(leader); a.runGatewayConfirmations(leader) },
				OnStoppedLeading: func() {},
			},
		})
		if err != nil {
			s.log.Error("configure Key maintenance lease", "err", err)
			return
		}
		e.Run(ctx)
	}
}
