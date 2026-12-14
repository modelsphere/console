package server

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"

	"github.com/modelsphere/console/internal/router"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/util/uuid"
)

func (a *fleetAccessService) KeyScope(ctx context.Context, key router.Key) (router.KeyScope, error) {
	if key.ConsumerUID == "" {
		return router.KeyScope{}, router.ErrInvalid
	}
	obj, err := a.getKeyConsumer(ctx, key)
	if err != nil {
		return router.KeyScope{}, err
	}
	return a.describeKeyScope(ctx, key, obj)
}

func (a *fleetAccessService) describeKeyScope(ctx context.Context, key router.Key, consumer *unstructured.Unstructured) (router.KeyScope, error) {
	scope, _, err := a.inspectKeyBindings(ctx, key, consumer, "", false)
	return scope, err
}

func (a *fleetAccessService) resolveKeyBindings(ctx context.Context, key router.Key, model string) ([]router.ModelAccess, *corev1.Secret, error) {
	if key.ConsumerUID == "" {
		return nil, nil, router.ErrInvalid
	}
	consumer, err := a.getKeyConsumer(ctx, key)
	if err != nil {
		return nil, nil, err
	}
	scope, secret, err := a.inspectKeyBindings(ctx, key, consumer, model, true)
	if err != nil {
		return nil, nil, err
	}
	models := make([]router.ModelAccess, 0, len(scope.Fleets))
	for _, f := range scope.Fleets {
		if f.State == "effective" {
			models = append(models, router.ModelAccess{Name: f.DefaultName, FleetUID: f.FleetUID})
		} else if model != "" && f.State == "pending" {
			return nil, nil, router.ErrModelPending
		}
	}
	if model != "" && len(models) != 1 {
		return nil, nil, router.ErrModelForbidden
	}
	return models, secret, nil
}

func (a *fleetAccessService) inspectKeyBindings(ctx context.Context, key router.Key, consumer *unstructured.Unstructured, model string, requireServing bool) (router.KeyScope, *corev1.Secret, error) {
	rev, err := scopeRevision(consumer)
	if err != nil {
		return router.KeyScope{}, nil, err
	}
	out := router.KeyScope{ConsumerUID: string(consumer.GetUID()), Revision: rev, Fleets: []router.KeyFleet{}}
	bindings, err := consumerBindings(consumer)
	if err != nil {
		return out, nil, err
	}
	targets, err := bindingTargets(consumer)
	if err != nil {
		return out, nil, err
	}
	if len(targets) != len(bindings) {
		return out, nil, errors.New("inconsistent Fleet UID metadata")
	}
	id, err := a.scopeIdentity(ctx, router.KeyOwner{UID: key.OwnerUID, SiteID: key.SiteID}, key.CreatedBy)
	if err != nil {
		return out, nil, err
	}
	selected := make([]fleetBinding, 0, len(bindings))
	seen := map[string]bool{}
	for _, b := range bindings {
		if targets[b.Name] == "" || seen[b.Name] {
			return out, nil, errors.New("ambiguous Fleet binding")
		}
		seen[b.Name] = true
		if model == "" || model == b.Name {
			selected = append(selected, b)
		}
	}
	var secret *corev1.Secret
	credential := sync.OnceValues(func() (*corev1.Secret, error) {
		var err error
		secret, err = a.getKeyCredential(ctx, key)
		return secret, err
	})
	clusterUID := sync.OnceValues(func() (string, error) { return a.clusterUID(ctx) })
	podSet := sync.OnceValues(func() (string, error) { return a.currentGatewayPodSet(ctx) })
	out.Fleets = make([]router.KeyFleet, len(selected))
	err = runFleetAccessReads(ctx, len(selected), func(ctx context.Context, index int) error {
		b := selected[index]
		uid := targets[b.Name]
		f := router.KeyFleet{FleetUID: uid, Namespace: a.site.Namespace, FleetName: b.Fleet, DefaultName: b.Name, State: "rejected"}
		defer func() { out.Fleets[index] = f }()
		fleet, err := a.getFleet(ctx, b.Fleet, uid)
		if apierrors.IsNotFound(err) || errors.Is(err, errWrongFleet) {
			return nil
		}
		if err != nil {
			return err
		}
		if fleetModelName(fleet) != b.Name || publicFleet(fleet) || fleet.GetDeletionTimestamp() != nil {
			return nil
		}
		allowed, err := a.canUse(ctx, id, fleet)
		if err != nil || !allowed {
			return err
		}
		cluster, err := clusterUID()
		if err != nil {
			return err
		}
		guard, err := a.readGuard(ctx, cluster, uid)
		if err != nil {
			return err
		}
		accepted, reason := publishedBinding(consumer, b)
		if guard.DeleteTask != "" || reason != "" {
			return nil
		}
		f.State = "pending"
		if accepted && !requireServing {
			f.State = "effective"
			return nil
		}
		if accepted && observed(fleet) && currentCondition(fleet, "Ready") && currentCondition(fleet, "GatewaySynced") {
			credential, err := credential()
			if err != nil {
				return err
			}
			proof, err := a.readConfirmation(ctx, consumer, fleet, credential, b.Name, podSet)
			if err != nil {
				return err
			}
			if proof != nil && proof.ExpectedReplicas == proof.ConfirmedReplicas {
				f.State = "effective"
			}
		}
		return nil
	})
	if err != nil {
		return out, nil, err
	}
	slices.SortFunc(out.Fleets, func(l, r router.KeyFleet) int { return strings.Compare(l.DefaultName, r.DefaultName) })
	return out, secret, nil
}

func (a *fleetAccessService) reconcileKeyScope(ctx context.Context, key router.Key) error {
	obj, err := a.getKeyConsumer(ctx, key)
	if err != nil {
		return err
	}
	bindings, err := consumerBindings(obj)
	if err != nil {
		return err
	}
	if len(bindings) == 0 {
		return nil
	}
	targets, err := bindingTargets(obj)
	if err != nil {
		return err
	}
	rev, err := scopeRevision(obj)
	if err != nil {
		return err
	}
	id, err := a.scopeIdentity(ctx, router.KeyOwner{UID: key.OwnerUID, SiteID: key.SiteID}, key.CreatedBy)
	if err != nil {
		return err
	}
	kept := make([]fleetBinding, 0, len(bindings))
	rename := false
	for _, b := range bindings {
		uid := targets[b.Name]
		if uid == "" {
			return errors.New("missing Fleet UID")
		}
		fleet, err := a.getFleet(ctx, b.Fleet, uid)
		if apierrors.IsNotFound(err) || errors.Is(err, errWrongFleet) {
			delete(targets, b.Name)
			continue
		}
		if err != nil {
			return err
		}
		allowed, err := a.canUse(ctx, id, fleet)
		if err != nil {
			return err
		}
		if !allowed || fleet.GetDeletionTimestamp() != nil || publicFleet(fleet) {
			delete(targets, b.Name)
			continue
		}
		kept = append(kept, b)
		rename = rename || fleetModelName(fleet) != b.Name
	}
	if len(kept) != len(bindings) {
		// This patch only removes entries from this exact resource version. It cannot
		// restore a grant removed by another editor or the Fleet deletion worker.
		_, err = a.patchConsumer(ctx, obj, kept, targets, rev+1, string(uuid.NewUUID()))
		return err
	}
	if !rename {
		return nil
	}
	choices, err := a.scopeChoices(ctx, key)
	if err != nil {
		return err
	}
	selected := make([]router.KeyFleet, 0, len(kept))
	for _, b := range kept {
		f, ok := choices[targets[b.Name]]
		// A temporary default-name conflict must not erase the owner's selection.
		// Inference rejects mismatched names until the new mapping can be published.
		if !ok {
			return nil
		}
		selected = append(selected, f)
	}
	slices.SortFunc(selected, func(l, r router.KeyFleet) int { return strings.Compare(l.FleetUID, r.FleetUID) })
	_, err = a.saveKeyScope(ctx, key, rev, selected, false)
	return err
}

func (a *fleetAccessService) RemoveKey(ctx context.Context, key router.Key) error {
	if key.ID == "" || key.OwnerUID == "" || key.SiteID != a.site.Site {
		return errOwnerClash
	}
	name := a.consumerName(key.ID)
	obj, err := a.consumers.Get(ctx, name, metav1.GetOptions{})
	if err == nil {
		if !a.ownedKeyConsumer(obj, key) || obj.GetUID() == "" {
			return errOwnerClash
		}
		uid := obj.GetUID()
		if obj.GetDeletionTimestamp() == nil {
			err = a.consumers.Delete(ctx, name, metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &uid}})
			if err != nil && !apierrors.IsNotFound(err) {
				return err
			}
		}
		_, err = a.consumers.Get(ctx, name, metav1.GetOptions{})
		if err == nil {
			return router.ErrModelPending
		}
	}
	if !apierrors.IsNotFound(err) {
		return err
	}
	secrets := a.s.kube.Typed().CoreV1().Secrets(a.site.Namespace)
	secret, err := secrets.Get(ctx, name, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if !a.keyMetadata(key, secret) || secret.UID == "" {
		return errOwnerClash
	}
	// A timed-out controller finalizer can release the CR before all gateways have withdrawn it.
	withdrawn, err := a.gatewayConsumerWithdrawn(ctx, name)
	if err != nil {
		return err
	}
	if !withdrawn {
		return router.ErrModelPending
	}
	err = secrets.Delete(ctx, name, metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &secret.UID, ResourceVersion: &secret.ResourceVersion}})
	if apierrors.IsNotFound(err) {
		return nil
	}
	return err
}
