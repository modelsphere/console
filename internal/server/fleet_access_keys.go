package server

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/modelsphere/console/internal/iam"
	"github.com/modelsphere/console/internal/router"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/util/uuid"
	"k8s.io/client-go/util/retry"
)

func validAlias(name string) bool {
	return len(name) > 0 && len(name) <= 200 && strings.IndexFunc(name, func(r rune) bool { return r < '!' || r > '~' }) < 0
}

func (a *fleetAccessService) keyOf(obj *unstructured.Unstructured) router.Key {
	ann := obj.GetAnnotations()
	return router.Key{ID: ann[accessKeyID], OwnerUID: ann[accessOwner], SiteID: ann[accessSite], ConsumerUID: string(obj.GetUID())}
}

func (a *fleetAccessService) keyMetadata(key router.Key, obj metav1.Object) bool {
	return key.ID != "" && key.OwnerUID != "" && key.SiteID == a.site.Site &&
		obj.GetName() == a.consumerName(key.ID) && obj.GetNamespace() == a.site.Namespace &&
		obj.GetLabels()[accessLabel] == a.installation && obj.GetAnnotations()[accessOwner] == key.OwnerUID &&
		obj.GetAnnotations()[accessKeyID] == key.ID && obj.GetAnnotations()[accessSite] == key.SiteID
}

func (a *fleetAccessService) ownedKeyConsumer(obj *unstructured.Unstructured, key router.Key) bool {
	ref, _, _ := unstructured.NestedString(obj.Object, "spec", "credentialsSecretRef")
	name, _, _ := unstructured.NestedString(obj.Object, "spec", "consumerName")
	return a.keyMetadata(key, obj) && (key.ConsumerUID == "" || key.ConsumerUID == string(obj.GetUID())) &&
		ref == obj.GetName() && name == obj.GetName() && gatewayNamespace(obj) == a.site.GatewayNamespace
}

func (a *fleetAccessService) getKeyConsumer(ctx context.Context, key router.Key) (*unstructured.Unstructured, error) {
	obj, err := a.consumers.Get(ctx, a.consumerName(key.ID), metav1.GetOptions{})
	if err != nil {
		return nil, err
	}
	if !a.ownedKeyConsumer(obj, key) || obj.GetDeletionTimestamp() != nil {
		return nil, errOwnerClash
	}
	return obj, nil
}

func (a *fleetAccessService) getKeyCredential(ctx context.Context, key router.Key) (*corev1.Secret, error) {
	secret, err := a.s.kube.Typed().CoreV1().Secrets(a.site.Namespace).Get(ctx, a.consumerName(key.ID), metav1.GetOptions{})
	if err != nil {
		return nil, err
	}
	if !a.keyMetadata(key, secret) || secret.DeletionTimestamp != nil || len(secret.Data) != 1 || !key.MatchesValue(string(secret.Data["key"])) {
		return nil, errOwnerClash
	}
	return secret, nil
}

func (a *fleetAccessService) ensureKeyResources(ctx context.Context, key router.Key, value string) (*unstructured.Unstructured, error) {
	if !key.MatchesValue(value) || key.OwnerUID == "" || key.SiteID != a.site.Site {
		return nil, errOwnerClash
	}
	metadata := metav1.ObjectMeta{Name: a.consumerName(key.ID), Namespace: a.site.Namespace,
		Labels: map[string]string{accessLabel: a.installation}, Annotations: map[string]string{accessOwner: key.OwnerUID, accessKeyID: key.ID, accessSite: key.SiteID}}
	secret, err := a.getKeyCredential(ctx, key)
	if apierrors.IsNotFound(err) {
		if key.ConsumerUID != "" {
			return nil, errOwnerClash
		}
		_, err = a.s.kube.Typed().CoreV1().Secrets(a.site.Namespace).Create(ctx, &corev1.Secret{ObjectMeta: metadata, Data: map[string][]byte{"key": []byte(value)}}, metav1.CreateOptions{})
		if err != nil && !apierrors.IsAlreadyExists(err) {
			return nil, err
		}
		secret, err = a.getKeyCredential(ctx, key)
	}
	if err != nil {
		return nil, err
	}
	if string(secret.Data["key"]) != value {
		return nil, errOwnerClash
	}
	obj, err := a.getKeyConsumer(ctx, key)
	if !apierrors.IsNotFound(err) {
		return obj, err
	}
	if key.ConsumerUID != "" {
		return nil, errOwnerClash
	}
	obj = &unstructured.Unstructured{Object: map[string]any{"apiVersion": routingAPIVersion, "kind": "APIConsumer", "spec": map[string]any{
		"consumerName": metadata.Name, "credentialsSecretRef": metadata.Name, "gateway": map[string]any{"namespace": a.site.GatewayNamespace}, "models": []any{},
	}}}
	obj.SetName(metadata.Name)
	obj.SetNamespace(metadata.Namespace)
	obj.SetLabels(metadata.Labels)
	ann := maps.Clone(metadata.Annotations)
	ann[accessRevision] = "0"
	obj.SetAnnotations(ann)
	obj, err = a.consumers.Create(ctx, obj, metav1.CreateOptions{FieldValidation: metav1.FieldValidationStrict})
	if apierrors.IsAlreadyExists(err) {
		return a.getKeyConsumer(ctx, key)
	}
	return obj, err
}

func scopeRevision(consumer *unstructured.Unstructured) (uint64, error) {
	rev, err := strconv.ParseUint(consumer.GetAnnotations()[accessRevision], 10, 64)
	if err != nil {
		return 0, fmt.Errorf("invalid consumer scope revision: %w", err)
	}
	return rev, nil
}

func (a *fleetAccessService) scopeIdentity(ctx context.Context, owner router.KeyOwner, username string) (*iam.Identity, error) {
	if username == "" || owner.UID == "" || owner.SiteID != a.site.Site {
		return nil, router.ErrModelForbidden
	}
	u, err := a.scopeUser(ctx, username)
	if apierrors.IsNotFound(err) {
		return nil, router.ErrModelForbidden
	}
	if err != nil {
		return nil, err
	}
	id := selfKeyIdentity(&iam.Identity{Name: username, UID: owner.UID}, u)
	if id == nil || u.RequiresPasswordReset() {
		return nil, router.ErrModelForbidden
	}
	return id, nil
}

func (a *fleetAccessService) canUse(ctx context.Context, id *iam.Identity, fleet *unstructured.Unstructured) (bool, error) {
	return a.s.authz.Authorize(ctx, id, iam.Attributes{Verb: "use", APIGroup: fleetsGVR.Group, Resource: fleetsGVR.Resource, Name: fleet.GetName()})
}

func (a *fleetAccessService) ScopeOptions(ctx context.Context, owner router.KeyOwner) ([]router.KeyFleet, error) {
	id := identityFrom(ctx)
	if id == nil || id.UID != owner.UID {
		return nil, router.ErrModelForbidden
	}
	options, err := a.scopeChoices(ctx, router.Key{OwnerUID: owner.UID, SiteID: owner.SiteID, CreatedBy: id.Name})
	if err != nil {
		return nil, err
	}
	result := slices.Collect(maps.Values(options))
	slices.SortFunc(result, func(l, r router.KeyFleet) int { return strings.Compare(l.DefaultName, r.DefaultName) })
	if result == nil {
		result = []router.KeyFleet{}
	}
	return result, nil
}

func (a *fleetAccessService) scopeChoices(ctx context.Context, key router.Key) (map[string]router.KeyFleet, error) {
	id, err := a.scopeIdentity(ctx, router.KeyOwner{UID: key.OwnerUID, SiteID: key.SiteID}, key.CreatedBy)
	if err != nil {
		return nil, err
	}
	objects, err := listFleetObjects(ctx, a.fleets)
	if err != nil {
		return nil, err
	}
	cluster, err := a.clusterUID(ctx)
	if err != nil {
		return nil, err
	}
	names := map[string]int{}
	for i := range objects {
		f := &objects[i]
		if gatewayNamespace(f) != a.site.GatewayNamespace || f.GetDeletionTimestamp() != nil {
			continue
		}
		names[fleetModelName(f)]++
		legacy, _, err := unstructured.NestedStringSlice(f.Object, "spec", "gateway", "authConsumers")
		if err != nil {
			return nil, err
		}
		if key.ID != "" && slices.Contains(legacy, a.consumerName(key.ID)) {
			return nil, errOwnerClash
		}
	}
	options := map[string]router.KeyFleet{}
	for i := range objects {
		f := &objects[i]
		uid := string(f.GetUID())
		name := fleetModelName(f)
		if uid == "" || gatewayNamespace(f) != a.site.GatewayNamespace || f.GetDeletionTimestamp() != nil || publicFleet(f) || names[name] != 1 || !validAlias(name) {
			continue
		}
		allowed, err := a.canUse(ctx, id, f)
		if err != nil {
			return nil, err
		}
		if !allowed {
			continue
		}
		guard, err := a.readGuard(ctx, cluster, uid)
		if err != nil {
			return nil, err
		}
		if guard.DeleteTask != "" {
			continue
		}
		options[uid] = router.KeyFleet{FleetUID: uid, Namespace: f.GetNamespace(), FleetName: f.GetName(), DefaultName: name}
	}
	return options, nil
}

func (a *fleetAccessService) selectFleets(ctx context.Context, key router.Key, ids []string) ([]router.KeyFleet, error) {
	if ids == nil || len(ids) > 256 {
		return nil, router.ErrBadScope
	}
	options, err := a.scopeChoices(ctx, key)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	selected := make([]router.KeyFleet, 0, len(ids))
	for _, uid := range ids {
		if uid == "" || seen[uid] {
			return nil, router.ErrBadScope
		}
		f, ok := options[uid]
		if !ok {
			return nil, router.ErrModelForbidden
		}
		selected = append(selected, f)
		seen[uid] = true
	}
	slices.SortFunc(selected, func(l, r router.KeyFleet) int { return strings.Compare(l.FleetUID, r.FleetUID) })
	return selected, nil
}

func (a *fleetAccessService) ProvisionKey(ctx context.Context, key router.Key, value string, ids []string) (router.KeyScope, error) {
	selected, err := a.selectFleets(ctx, key, ids)
	if err != nil {
		return router.KeyScope{}, err
	}
	consumer, err := a.ensureKeyResources(ctx, key, value)
	if err != nil {
		return router.KeyScope{}, err
	}
	key.ConsumerUID = string(consumer.GetUID())
	return a.saveKeyScope(ctx, key, 0, selected, true)
}

func (a *fleetAccessService) ReplaceKeyScope(ctx context.Context, key router.Key, revision uint64, ids []string) (router.KeyScope, error) {
	if key.ConsumerUID == "" || revision == 0 {
		return router.KeyScope{}, router.ErrStaleKey
	}
	selected, err := a.selectFleets(ctx, key, ids)
	if err != nil {
		return router.KeyScope{}, err
	}
	return a.saveKeyScope(ctx, key, revision, selected, false)
}

func scopeWriteConflict(err error) bool { return apierrors.IsInvalid(err) || apierrors.IsConflict(err) }

func (a *fleetAccessService) saveKeyScope(ctx context.Context, key router.Key, revision uint64, selected []router.KeyFleet, creating bool) (router.KeyScope, error) {
	bindings := make([]fleetBinding, 0, len(selected))
	targets := make(map[string]string, len(selected))
	for _, f := range selected {
		bindings = append(bindings, fleetBinding{Name: f.DefaultName, Fleet: f.FleetName})
		targets[f.DefaultName] = f.FleetUID
	}
	cluster, err := a.clusterUID(ctx)
	if err != nil {
		return router.KeyScope{}, err
	}
	var updated *unstructured.Unstructured
	err = retry.OnError(retry.DefaultRetry, scopeWriteConflict, func() error {
		obj, err := a.getKeyConsumer(ctx, key)
		if err != nil {
			return err
		}
		rev, err := scopeRevision(obj)
		if err != nil {
			return err
		}
		if rev != revision {
			if creating && rev == 1 {
				existing, err := consumerBindings(obj)
				if err != nil {
					return err
				}
				uids, err := bindingTargets(obj)
				if err != nil {
					return err
				}
				if slices.Equal(existing, bindings) && maps.Equal(uids, targets) {
					updated = obj
					return nil
				}
			}
			return router.ErrStaleKey
		}
		attempt := grantAttempt{ConsumerName: obj.GetName(), ConsumerUID: string(obj.GetUID()), Version: obj.GetResourceVersion()}
		if attempt.ConsumerUID == "" || attempt.Version == "" {
			return errors.New("consumer version unavailable")
		}
		op := string(uuid.NewUUID())
		registered := []string{}
		// Keep a registration if neither the PATCH nor its fence can be confirmed.
		release := true
		defer func() {
			if release {
				cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
				defer cancel()
				for _, uid := range registered {
					if err := a.unregisterScopeWrite(cleanupCtx, cluster, uid, op); err != nil {
						a.s.log.Warn("release Fleet scope write", "fleetUID", uid, "err", err)
					}
				}
			}
		}()
		for _, f := range selected {
			if err := a.registerScopeWrite(ctx, cluster, f.FleetUID, op, attempt); err != nil {
				return err
			}
			registered = append(registered, f.FleetUID)
			latest, err := a.getFleet(ctx, f.FleetName, f.FleetUID)
			if err != nil {
				return err
			}
			if latest.GetDeletionTimestamp() != nil || publicFleet(latest) || fleetModelName(latest) != f.DefaultName {
				return router.ErrStaleKey
			}
		}
		updated, err = a.patchConsumer(ctx, obj, bindings, targets, rev+1, op)
		if err != nil && !scopeWriteConflict(err) {
			// The API server may have committed a PATCH whose response was lost.
			recoverCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
			defer cancel()
			fresh, getErr := a.getKeyConsumer(recoverCtx, key)
			if getErr == nil && fresh.GetAnnotations()[accessOperation] == op {
				updated = fresh
				return nil
			}
			release = a.fenceScopeWrite(recoverCtx, op, attempt) == nil
		}
		return err
	})
	if err != nil {
		return router.KeyScope{}, err
	}
	// Refuse a cluster that prunes the binding fields. A separate status lookup
	// failing after a successful write does not roll back the saved scope.
	if _, present, err := unstructured.NestedSlice(updated.Object, "spec", "models"); err != nil || !present {
		return router.KeyScope{}, errors.New("API server did not preserve APIConsumer.spec.models")
	}
	saved, err := consumerBindings(updated)
	if err != nil {
		return router.KeyScope{}, err
	}
	savedTargets, err := bindingTargets(updated)
	if err != nil {
		return router.KeyScope{}, err
	}
	savedRevision, err := scopeRevision(updated)
	if err != nil {
		return router.KeyScope{}, err
	}
	if !slices.Equal(saved, bindings) || !maps.Equal(savedTargets, targets) || savedRevision != revision+1 {
		return router.KeyScope{}, errors.New("API server did not persist the complete APIConsumer model scope")
	}
	result, err := a.describeKeyScope(ctx, key, updated)
	if err != nil {
		result = router.KeyScope{ConsumerUID: string(updated.GetUID()), Revision: savedRevision, Fleets: slices.Clone(selected)}
		for i := range result.Fleets {
			result.Fleets[i].State = "pending"
		}
	}
	return result, nil
}
