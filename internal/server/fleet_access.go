package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/modelsphere/console/internal/config"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/dynamic"
	coreclient "k8s.io/client-go/kubernetes/typed/core/v1"
)

const (
	routingAPIVersion = "routing.modelsphere.dev/v1alpha1"
	accessLabel       = "console.modelsphere.dev/fleet-access"
	accessSite        = "console.modelsphere.dev/site"
	accessKeyID       = "console.modelsphere.dev/key-id"
	accessOperation   = "console.modelsphere.dev/scope-write"
	accessRevision    = "console.modelsphere.dev/scope-revision"
	accessOwner       = "console.modelsphere.dev/owner-uid"
	accessTargets     = "console.modelsphere.dev/fleet-uids"
)

var (
	fleetsGVR      = schema.GroupVersionResource{Group: "routing.modelsphere.dev", Version: "v1alpha1", Resource: "modelfleets"}
	consumersGVR   = schema.GroupVersionResource{Group: fleetsGVR.Group, Version: fleetsGVR.Version, Resource: "apiconsumers"}
	errWrongFleet  = errors.New("Fleet UID, namespace or gateway did not match")
	errFleetClosed = errors.New("Fleet is closed for authorization changes")
	errOwnerClash  = errors.New("consumer or credential name is already in use")
)

type fleetAccessService struct {
	s            *Server
	site         config.FleetAccess
	namespace    string
	installation string
	fleets       dynamic.ResourceInterface
	consumers    dynamic.ResourceInterface
	now          func() time.Time
	gatewayCheck func(context.Context) ([]gatewayReplicaConfig, error)
}

func newFleetAccess(s *Server, site config.FleetAccess) *fleetAccessService {
	namespace, _, _ := strings.Cut(s.cfg.Router.Secret, "/")
	return &fleetAccessService{
		s: s, site: site, namespace: namespace, installation: accessDigest(s.cfg.Router.Secret, site.Site),
		fleets:    s.kube.Dynamic().Resource(fleetsGVR).Namespace(site.Namespace),
		consumers: s.kube.Dynamic().Resource(consumersGVR).Namespace(site.Namespace),
		now:       time.Now,
	}
}

func accessDigest(parts ...string) string {
	raw, _ := json.Marshal(parts)
	digest := sha256.Sum256(raw)
	return hex.EncodeToString(digest[:16])
}

func (a *fleetAccessService) consumerName(keyID string) string {
	return "console-" + accessDigest(a.installation, a.site.GatewayNamespace, "key", keyID)
}

func (a *fleetAccessService) configMaps() coreclient.ConfigMapInterface {
	return a.s.kube.Typed().CoreV1().ConfigMaps(a.namespace)
}

func (a *fleetAccessService) clusterUID(ctx context.Context) (string, error) {
	return readFleetAccess(ctx, fleetAccessReadKey{service: a, resource: "cluster-uid"}, func() (string, error) {
		ns, err := a.s.kube.Typed().CoreV1().Namespaces().Get(ctx, "kube-system", metav1.GetOptions{})
		if err != nil {
			return "", err
		}
		if ns.UID == "" {
			return "", errors.New("target cluster has no kube-system namespace UID")
		}
		return string(ns.UID), nil
	})
}

func gatewayNamespace(obj *unstructured.Unstructured) string {
	ns, _, _ := unstructured.NestedString(obj.Object, "spec", "gateway", "namespace")
	if ns == "" {
		return "higress-system"
	}
	return ns
}

func fleetModelName(obj *unstructured.Unstructured) string {
	name, _, _ := unstructured.NestedString(obj.Object, "spec", "modelName")
	if name == "" {
		return obj.GetName()
	}
	return name
}

func publicFleet(obj *unstructured.Unstructured) bool {
	values, _, _ := unstructured.NestedStringSlice(obj.Object, "spec", "gateway", "authConsumers")
	return slices.Contains(values, "*")
}

func (a *fleetAccessService) getFleet(ctx context.Context, name, uid string) (*unstructured.Unstructured, error) {
	obj, err := readFleetAccess(ctx, fleetAccessReadKey{service: a, resource: "fleet", name: name}, func() (*unstructured.Unstructured, error) {
		return a.fleets.Get(ctx, name, metav1.GetOptions{})
	})
	if err != nil {
		return nil, err
	}
	if obj.GetUID() == "" || (uid != "" && string(obj.GetUID()) != uid) || gatewayNamespace(obj) != a.site.GatewayNamespace {
		return nil, errWrongFleet
	}
	return obj.DeepCopy(), nil
}

func listFleetObjects(ctx context.Context, client dynamic.ResourceInterface) ([]unstructured.Unstructured, error) {
	var items []unstructured.Unstructured
	opts := metav1.ListOptions{Limit: 250}
	for {
		page, err := client.List(ctx, opts)
		if err != nil {
			return nil, err
		}
		items = append(items, page.Items...)
		opts.Continue = page.GetContinue()
		if opts.Continue == "" {
			return items, nil
		}
	}
}

type fleetBinding struct {
	Name  string `json:"name"`
	Fleet string `json:"fleet"`
}

func consumerBindings(obj *unstructured.Unstructured) ([]fleetBinding, error) {
	models, _, err := unstructured.NestedSlice(obj.Object, "spec", "models")
	if err != nil {
		return nil, err
	}
	var bindings []fleetBinding
	for _, entry := range models {
		model, ok := entry.(map[string]any)
		name, nameOK := model["name"].(string)
		fleet, fleetOK := model["fleet"].(string)
		if !ok || !nameOK || !fleetOK || name == "" || fleet == "" {
			return nil, errors.New("APIConsumer has an invalid model binding")
		}
		bindings = append(bindings, fleetBinding{Name: name, Fleet: fleet})
	}
	return bindings, nil
}

func bindingTargets(obj *unstructured.Unstructured) (map[string]string, error) {
	targets := map[string]string{}
	if raw := obj.GetAnnotations()[accessTargets]; raw != "" {
		if err := json.Unmarshal([]byte(raw), &targets); err != nil || targets == nil {
			return nil, errors.New("APIConsumer has invalid Fleet UID metadata")
		}
	}
	return targets, nil
}

type consumerPatch struct {
	Op    string `json:"op"`
	Path  string `json:"path"`
	Value any    `json:"value"`
}

func (a *fleetAccessService) patchConsumer(ctx context.Context, obj *unstructured.Unstructured, bindings []fleetBinding, targets map[string]string, revision uint64, op string) (*unstructured.Unstructured, error) {
	if obj.GetUID() == "" || obj.GetResourceVersion() == "" {
		return nil, errors.New("APIConsumer has no UID or resource version")
	}
	annotations := maps.Clone(obj.GetAnnotations())
	encoded, err := json.Marshal(targets)
	if err != nil {
		return nil, err
	}
	annotations[accessTargets] = string(encoded)
	annotations[accessOperation] = op
	annotations[accessRevision] = strconv.FormatUint(revision, 10)
	if bindings == nil {
		bindings = []fleetBinding{}
	}
	payload, err := json.Marshal([]consumerPatch{
		{Op: "test", Path: "/metadata/uid", Value: obj.GetUID()},
		{Op: "test", Path: "/metadata/resourceVersion", Value: obj.GetResourceVersion()},
		{Op: "add", Path: "/spec/models", Value: bindings},
		{Op: "add", Path: "/metadata/annotations", Value: annotations},
	})
	if err != nil {
		return nil, err
	}
	return a.consumers.Patch(ctx, obj.GetName(), types.JSONPatchType, payload, metav1.PatchOptions{FieldValidation: metav1.FieldValidationStrict})
}

func observed(obj *unstructured.Unstructured) bool {
	n, _, _ := unstructured.NestedInt64(obj.Object, "status", "observedGeneration")
	return obj.GetGeneration() > 0 && n == obj.GetGeneration()
}

func currentCondition(obj *unstructured.Unstructured, condition string) bool {
	rows, _, _ := unstructured.NestedSlice(obj.Object, "status", "conditions")
	for _, raw := range rows {
		row, ok := raw.(map[string]any)
		if !ok || row["type"] != condition {
			continue
		}
		return row["status"] == "True" && row["observedGeneration"] == obj.GetGeneration()
	}
	return false
}

func consumerPublished(obj *unstructured.Unstructured) bool {
	ns, _, _ := unstructured.NestedString(obj.Object, "status", "appliedGatewayNamespace")
	name, _, _ := unstructured.NestedString(obj.Object, "status", "consumerName")
	return observed(obj) && currentCondition(obj, "Programmed") && ns == gatewayNamespace(obj) && name == obj.GetName()
}

func publishedBinding(obj *unstructured.Unstructured, binding fleetBinding) (bool, string) {
	if !consumerPublished(obj) {
		return false, ""
	}
	rows, _, _ := unstructured.NestedSlice(obj.Object, "status", "models")
	for _, raw := range rows {
		row, ok := raw.(map[string]any)
		if !ok || row["name"] != binding.Name || row["fleet"] != binding.Fleet {
			continue
		}
		if row["accepted"] == true {
			return true, ""
		}
		reason, _ := row["reason"].(string)
		if rejected, ok := row["accepted"].(bool); ok && !rejected && reason == "" {
			reason = "BindingRejected"
		}
		return false, reason
	}
	return false, ""
}

type bindingConfirmation struct {
	PodSet             string    `json:"podSet"`
	ConsumerUID        string    `json:"consumerUID"`
	ConsumerGeneration int64     `json:"consumerGeneration"`
	FleetUID           string    `json:"fleetUID"`
	FleetGeneration    int64     `json:"fleetGeneration"`
	CredentialUID      string    `json:"credentialUID"`
	CredentialRevision string    `json:"credentialRevision"`
	ExpectedReplicas   int       `json:"expectedReplicas"`
	ConfirmedReplicas  int       `json:"confirmedReplicas"`
	VerifiedAt         time.Time `json:"verifiedAt"`
	ExpiresAt          time.Time `json:"expiresAt"`
}

func (a *fleetAccessService) confirmationName(obj *unstructured.Unstructured, alias string) string {
	return "fleet-confirm-" + accessDigest(a.installation, a.site.GatewayNamespace, string(obj.GetUID()), alias)
}

func (a *fleetAccessService) readConfirmation(ctx context.Context, consumer, fleet *unstructured.Unstructured, secret *corev1.Secret, alias string, currentPods func() (string, error)) (*bindingConfirmation, error) {
	if consumer.GetUID() == "" || secret.UID == "" || secret.ResourceVersion == "" {
		return nil, nil
	}
	cm, err := a.configMaps().Get(ctx, a.confirmationName(consumer, alias), metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var proof bindingConfirmation
	if cm.Labels[accessLabel] != a.installation || json.Unmarshal([]byte(cm.Data["confirmation.json"]), &proof) != nil {
		return nil, errors.New("invalid Fleet binding confirmation")
	}
	now := a.now()
	current := proof.ConsumerUID == string(consumer.GetUID()) && proof.ConsumerGeneration == consumer.GetGeneration() &&
		proof.FleetUID == string(fleet.GetUID()) && proof.FleetGeneration == fleet.GetGeneration() &&
		proof.CredentialUID == string(secret.UID) && proof.CredentialRevision == secret.ResourceVersion &&
		proof.ExpectedReplicas > 0 && proof.ConfirmedReplicas >= 0 && proof.ConfirmedReplicas <= proof.ExpectedReplicas &&
		!proof.VerifiedAt.IsZero() && !proof.VerifiedAt.After(now) && now.Before(proof.ExpiresAt)
	if !current || proof.PodSet == "" {
		return nil, nil
	}
	set, err := currentPods()
	if err != nil {
		return nil, err
	}
	if set != proof.PodSet {
		return nil, nil
	}
	return &proof, nil
}
