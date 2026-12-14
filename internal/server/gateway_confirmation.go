package server

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/modelsphere/console/internal/cluster"
	"github.com/modelsphere/console/internal/router"
	corev1 "k8s.io/api/core/v1"
	discoveryv1 "k8s.io/api/discovery/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
)

type gatewayPod struct {
	Name, UID, Containers string
	Port                  uint32
}

func (a *fleetAccessService) gatewayPods(ctx context.Context) (map[string]gatewayPod, error) {
	service := a.site.GatewayService
	u, err := a.site.InferenceGateway()
	if err != nil && (service == "" || a.site.GatewayServicePort == 0) {
		return nil, err
	}
	if service == "" {
		name, ns, ok := cluster.ParseClusterServiceHost(u.Hostname())
		if !ok || ns != a.site.GatewayNamespace {
			return nil, errors.New("configure gatewayService for the actual Higress inference entrypoint")
		}
		service = name
	}
	ns := a.site.GatewayNamespace
	port := int(a.site.GatewayServicePort)
	if port == 0 {
		if raw := u.Port(); raw != "" {
			port, err = strconv.Atoi(raw)
			if err != nil {
				return nil, err
			}
		} else if u.Scheme == "https" {
			port = 443
		} else {
			port = 80
		}
	}
	svc, err := a.s.kube.Typed().CoreV1().Services(ns).Get(ctx, service, metav1.GetOptions{})
	if err != nil {
		return nil, err
	}
	svcIndex := slices.IndexFunc(svc.Spec.Ports, func(sp corev1.ServicePort) bool {
		return (sp.Protocol == "" || sp.Protocol == corev1.ProtocolTCP) && int(sp.Port) == port
	})
	if svcIndex < 0 {
		return nil, errors.New("gateway Service has no matching TCP inference port")
	}
	portName := svc.Spec.Ports[svcIndex].Name
	pages := a.s.kube.Typed().DiscoveryV1().EndpointSlices(ns)
	items, err := pages.List(ctx, metav1.ListOptions{LabelSelector: labels.Set{discoveryv1.LabelServiceName: service}.String()})
	if err != nil {
		return nil, err
	}
	out := map[string]gatewayPod{}
	for _, es := range items.Items {
		var targetPort uint32
		for _, p := range es.Ports {
			name := ""
			if p.Name != nil {
				name = *p.Name
			}
			if name != portName || p.Protocol != nil && *p.Protocol != corev1.ProtocolTCP {
				continue
			}
			if p.Port == nil || *p.Port < 1 || *p.Port > 65535 || targetPort != 0 {
				return nil, errors.New("invalid gateway endpoint port")
			}
			targetPort = uint32(*p.Port)
		}
		if targetPort == 0 {
			continue
		}
		for _, ep := range es.Endpoints {
			if ep.Conditions.Ready != nil && !*ep.Conditions.Ready && (ep.Conditions.Serving == nil || !*ep.Conditions.Serving) {
				continue
			}
			ref := ep.TargetRef
			if ref == nil || ref.Kind != "Pod" || ref.Namespace != ns || ref.Name == "" || ref.UID == "" {
				return nil, errors.New("gateway endpoint is not a named Pod")
			}
			if prev, exists := out[string(ref.UID)]; exists {
				if prev.Port != targetPort {
					return nil, errors.New("inconsistent gateway endpoint port")
				}
				continue
			}
			pod, err := a.s.kube.Typed().CoreV1().Pods(ns).Get(ctx, ref.Name, metav1.GetOptions{})
			if err != nil {
				return nil, err
			}
			if pod.UID != ref.UID || len(pod.Status.ContainerStatuses) == 0 {
				return nil, errors.New("gateway process identity is unavailable")
			}
			ids := []string{}
			for _, c := range pod.Status.ContainerStatuses {
				if c.ContainerID == "" {
					return nil, errors.New("gateway container identity is unavailable")
				}
				ids = append(ids, c.ContainerID)
			}
			slices.Sort(ids)
			out[string(ref.UID)] = gatewayPod{ref.Name, string(ref.UID), strings.Join(ids, ","), targetPort}
		}
	}
	if len(out) == 0 {
		return nil, errors.New("gateway has no serving Pods")
	}
	return out, nil
}

func gatewayPodSet(pods map[string]gatewayPod) string {
	b, _ := json.Marshal(pods)
	return fmt.Sprintf("%x", sha256.Sum256(b))
}

func (a *fleetAccessService) currentGatewayPodSet(ctx context.Context) (string, error) {
	return readFleetAccess(ctx, fleetAccessReadKey{service: a, resource: "gateway-pod-set"}, func() (string, error) {
		pods, err := a.gatewayPods(ctx)
		if err != nil {
			return "", err
		}
		return gatewayPodSet(pods), nil
	})
}

func (a *fleetAccessService) gatewayConfigs(ctx context.Context) ([]gatewayReplicaConfig, error) {
	if a.gatewayCheck != nil {
		return a.gatewayCheck(ctx)
	}
	before, err := a.gatewayPods(ctx)
	if err != nil {
		return nil, err
	}
	names := slices.Sorted(maps.Keys(before))
	configs := make([]gatewayReplicaConfig, len(names))
	identity := gatewayPodSet(before)
	if err := runBoundedReads(ctx, len(names), func(ctx context.Context, index int) error {
		pod := before[names[index]]
		b, err := a.s.kube.ReadGatewayConfigDump(ctx, a.site.GatewayNamespace, pod.Name)
		if err != nil {
			return err
		}
		config, err := parseGatewayDump(b, a.site.GatewayNamespace, pod.Port, a.site.GatewayURL)
		if err != nil {
			return err
		}
		config.podSet = identity
		configs[index] = config
		return nil
	}); err != nil {
		return nil, err
	}
	after, err := a.gatewayPods(ctx)
	if err != nil {
		return nil, err
	}
	if !maps.Equal(before, after) {
		return nil, errors.New("serving gateway Pods changed during verification")
	}
	return configs, nil
}

func (a *fleetAccessService) gatewayConsumerWithdrawn(ctx context.Context, name string) (bool, error) {
	ctx, cancel := context.WithTimeout(ctx, gatewayCheckTimeout)
	defer cancel()
	replicas, err := a.gatewayConfigs(ctx)
	if err != nil || len(replicas) == 0 {
		return false, err
	}
	for _, r := range replicas {
		if _, ok := r.consumers[name]; ok {
			return false, nil
		}
	}
	return true, nil
}

const gatewayCheckTimeout = 25 * time.Second

func (a *fleetAccessService) runGatewayConfirmations(ctx context.Context) {
	tick := time.NewTicker(5 * time.Second)
	defer tick.Stop()
	sweep := time.NewTicker(time.Minute)
	defer sweep.Stop()
	for {
		cycle, cancel := context.WithTimeout(ctx, gatewayCheckTimeout)
		err := a.confirmGatewayBindings(cycle)
		cancel()
		if err != nil && ctx.Err() == nil {
			a.s.log.Warn("gateway binding verification is pending", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-sweep.C:
			sweepCtx, cancel := context.WithTimeout(ctx, 25*time.Second)
			err := a.deleteExpiredConfirmations(sweepCtx)
			cancel()
			if err != nil && ctx.Err() == nil {
				a.s.log.Warn("clean expired gateway confirmations", "err", err)
			}
		}
	}
}

type gatewaySnapshot struct {
	replicas []gatewayReplicaConfig
	captured time.Time
}

func (a *fleetAccessService) confirmGatewayBindings(ctx context.Context) error {
	objects, err := listFleetObjects(ctx, a.consumers)
	if err != nil {
		return err
	}
	readGateway := sync.OnceValues(func() (gatewaySnapshot, error) {
		snapshot := gatewaySnapshot{captured: a.now().UTC()}
		replicas, err := a.gatewayConfigs(ctx)
		if err == nil && len(replicas) == 0 {
			err = errors.New("no serving gateway configuration")
		}
		snapshot.replicas = replicas
		return snapshot, err
	})
	var firstErr error
	for i := range objects {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := a.confirmConsumerBindings(ctx, &objects[i], readGateway); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

func (a *fleetAccessService) confirmConsumerBindings(ctx context.Context, o *unstructured.Unstructured, readGateway func() (gatewaySnapshot, error)) error {
	ann := o.GetAnnotations()
	if o.GetLabels()[accessLabel] != a.installation || ann[accessSite] != a.site.Site || ann[accessKeyID] == "" || o.GetDeletionTimestamp() != nil || !consumerPublished(o) {
		return nil
	}
	key, err := a.s.keyStore.GetActiveOwned(ctx, router.KeyOwner{UID: ann[accessOwner], SiteID: a.site.Site}, ann[accessKeyID])
	if errors.Is(err, router.ErrNotFound) || errors.Is(err, router.ErrExpired) || errors.Is(err, router.ErrInvalid) {
		return nil
	}
	if err != nil {
		return err
	}
	if !a.ownedKeyConsumer(o, key) {
		return nil
	}
	bindings, err := consumerBindings(o)
	if err != nil {
		return err
	}
	targets, err := bindingTargets(o)
	if err != nil {
		return err
	}
	credential := sync.OnceValues(func() (*corev1.Secret, error) { return a.getKeyCredential(ctx, key) })
	for _, b := range bindings {
		if accepted, _ := publishedBinding(o, b); !accepted || targets[b.Name] == "" {
			continue
		}
		f, err := a.getFleet(ctx, b.Fleet, targets[b.Name])
		if apierrors.IsNotFound(err) || errors.Is(err, errWrongFleet) {
			continue
		}
		if err != nil {
			return err
		}
		if fleetModelName(f) != b.Name || publicFleet(f) || f.GetDeletionTimestamp() != nil {
			continue
		}
		secret, err := credential()
		if err != nil {
			return err
		}
		snapshot, err := readGateway()
		if err != nil {
			return err
		}
		replicas, captured := snapshot.replicas, snapshot.captured
		n := 0
		route := "llm-fleet-" + f.GetName()
		if f.GetNamespace() != a.site.GatewayNamespace {
			route = f.GetNamespace() + "/" + route
		}
		for _, r := range replicas {
			if r.confirms(o.GetName(), string(secret.Data["key"]), route, b.Name) {
				n++
			}
		}
		proof := bindingConfirmation{PodSet: replicas[0].podSet, ConsumerUID: string(o.GetUID()), ConsumerGeneration: o.GetGeneration(), FleetUID: string(f.GetUID()), FleetGeneration: f.GetGeneration(),
			CredentialUID: string(secret.UID), CredentialRevision: secret.ResourceVersion, ExpectedReplicas: len(replicas), ConfirmedReplicas: n, VerifiedAt: captured, ExpiresAt: captured.Add(20 * time.Second)}
		if err := a.saveGatewayConfirmation(ctx, o, b.Name, proof); err != nil {
			return err
		}
	}
	return nil
}

func (a *fleetAccessService) saveGatewayConfirmation(ctx context.Context, c *unstructured.Unstructured, name string, p bindingConfirmation) error {
	cms := a.configMaps()
	id := a.confirmationName(c, name)
	raw, err := json.Marshal(p)
	if err != nil {
		return err
	}
	cm, err := cms.Get(ctx, id, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		_, err = cms.Create(ctx, &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: id, Labels: map[string]string{accessLabel: a.installation, confirmationLabel: a.installation}}, Data: map[string]string{"confirmation.json": string(raw)}}, metav1.CreateOptions{})
		if apierrors.IsAlreadyExists(err) {
			return nil
		}
		return err
	}
	if err != nil {
		return err
	}
	kind, marked := cm.Labels[confirmationLabel]
	if cm.Labels[accessLabel] != a.installation || (marked && kind != a.installation) {
		return fmt.Errorf("binding confirmation %s has a different owner", id)
	}
	var prev bindingConfirmation
	if err := json.Unmarshal([]byte(cm.Data["confirmation.json"]), &prev); err != nil {
		return errors.New("invalid stored binding confirmation")
	}
	if !prev.VerifiedAt.Before(p.VerifiedAt) {
		return nil
	}
	cm.Labels[confirmationLabel] = a.installation
	cm.Data["confirmation.json"] = string(raw)
	_, err = cms.Update(ctx, cm, metav1.UpdateOptions{})
	if apierrors.IsConflict(err) {
		return nil
	}
	return err
}
