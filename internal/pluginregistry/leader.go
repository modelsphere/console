package pluginregistry

import (
	"context"
	"os"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/tools/leaderelection"
	"k8s.io/client-go/tools/leaderelection/resourcelock"
)

const defaultStatusLeaseName = "modelsphere-console-plugin-status"

// StatusElection configures single-writer leader election for Plugin.status.
type StatusElection struct {
	Client        kubernetes.Interface
	Namespace     string
	LeaseName     string
	Identity      string
	LeaseDuration time.Duration
	RenewDeadline time.Duration
	RetryPeriod   time.Duration
}

func (r *Registry) runStatusElection(ctx context.Context, onBecomeLeader func()) {
	cfg := r.election
	if cfg == nil || cfg.Client == nil || cfg.Namespace == "" {
		return
	}
	leaseName := cfg.LeaseName
	if leaseName == "" {
		leaseName = defaultStatusLeaseName
	}
	identity := cfg.Identity
	if identity == "" {
		identity = defaultHolderIdentity()
	}
	leaseDuration := cfg.LeaseDuration
	if leaseDuration <= 0 {
		leaseDuration = 15 * time.Second
	}
	renewDeadline := cfg.RenewDeadline
	if renewDeadline <= 0 {
		renewDeadline = 10 * time.Second
	}
	retryPeriod := cfg.RetryPeriod
	if retryPeriod <= 0 {
		retryPeriod = 2 * time.Second
	}

	lock := &resourcelock.LeaseLock{
		LeaseMeta: metav1.ObjectMeta{
			Name:      leaseName,
			Namespace: cfg.Namespace,
		},
		Client: cfg.Client.CoordinationV1(),
		LockConfig: resourcelock.ResourceLockConfig{
			Identity: identity,
		},
	}

	for ctx.Err() == nil {
		elector, err := leaderelection.NewLeaderElector(leaderelection.LeaderElectionConfig{
			Lock:            lock,
			ReleaseOnCancel: true,
			LeaseDuration:   leaseDuration,
			RenewDeadline:   renewDeadline,
			RetryPeriod:     retryPeriod,
			Callbacks: leaderelection.LeaderCallbacks{
				OnStartedLeading: func(leadCtx context.Context) {
					r.log.Info("acquired plugin status leader lease", "lease", cfg.Namespace+"/"+leaseName, "identity", identity)
					r.writeStatus.Store(true)
					if onBecomeLeader != nil {
						onBecomeLeader()
					}
					<-leadCtx.Done()
				},
				OnStoppedLeading: func() {
					r.writeStatus.Store(false)
					r.log.Info("released plugin status leader lease", "lease", cfg.Namespace+"/"+leaseName, "identity", identity)
				},
			},
		})
		if err != nil {
			r.log.Error("configure plugin status leader election", "error", err)
			return
		}
		elector.Run(ctx)
		if ctx.Err() != nil {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(retryPeriod):
		}
	}
}

func defaultHolderIdentity() string {
	if pod := os.Getenv("POD_NAME"); pod != "" {
		return pod
	}
	host, err := os.Hostname()
	if err == nil && host != "" {
		return host
	}
	return "modelsphere-console"
}
