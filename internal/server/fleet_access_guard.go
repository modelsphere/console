package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/util/retry"
)

type grantAttempt struct {
	ConsumerName string `json:"consumerName"`
	ConsumerUID  string `json:"consumerUID"`
	Version      string `json:"version"`
}

func (attempt grantAttempt) matches(consumer *unstructured.Unstructured) bool {
	return attempt.ConsumerUID == string(consumer.GetUID()) && attempt.Version == consumer.GetResourceVersion()
}

type fleetGrantGuard struct {
	DeleteTask string                  `json:"deleteTask,omitempty"`
	InFlight   map[string]grantAttempt `json:"inFlight,omitempty"`
}

func (a *fleetAccessService) guardName(cluster, fleetUID string) string {
	return "fleet-guard-" + accessDigest(a.installation, cluster, fleetUID)
}

func (a *fleetAccessService) loadGuard(ctx context.Context, cluster, fleetUID string) (*corev1.ConfigMap, fleetGrantGuard, error) {
	name := a.guardName(cluster, fleetUID)
	record, err := a.configMaps().Get(ctx, name, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return nil, fleetGrantGuard{InFlight: map[string]grantAttempt{}}, nil
	}
	if err != nil {
		return nil, fleetGrantGuard{}, err
	}
	var guard fleetGrantGuard
	if record.Labels[accessLabel] != a.installation || json.Unmarshal([]byte(record.Data["coordination.json"]), &guard) != nil {
		return nil, guard, errors.New("invalid Fleet grant coordination record")
	}
	if guard.InFlight == nil {
		guard.InFlight = map[string]grantAttempt{}
	}
	return record, guard, nil
}

func (a *fleetAccessService) readGuard(ctx context.Context, cluster, fleetUID string) (fleetGrantGuard, error) {
	guard, err := readFleetAccess(ctx, fleetAccessReadKey{service: a, resource: "guard", name: fleetUID, parent: cluster}, func() (fleetGrantGuard, error) {
		_, guard, err := a.loadGuard(ctx, cluster, fleetUID)
		return guard, err
	})
	guard.InFlight = maps.Clone(guard.InFlight)
	return guard, err
}

func (a *fleetAccessService) updateGuard(ctx context.Context, cluster, uid string, update func(*fleetGrantGuard) (bool, error)) error {
	return retry.OnError(retry.DefaultRetry, func(err error) bool {
		return apierrors.IsAlreadyExists(err) || apierrors.IsConflict(err)
	}, func() error {
		cm, guard, err := a.loadGuard(ctx, cluster, uid)
		if err != nil {
			return err
		}
		changed, err := update(&guard)
		if err != nil || !changed {
			return err
		}
		data, err := json.Marshal(guard)
		if err != nil {
			return err
		}
		if cm == nil {
			_, err = a.configMaps().Create(ctx, &corev1.ConfigMap{
				ObjectMeta: metav1.ObjectMeta{Name: a.guardName(cluster, uid), Namespace: a.namespace, Labels: map[string]string{accessLabel: a.installation}},
				Data:       map[string]string{"coordination.json": string(data)},
			}, metav1.CreateOptions{})
			return err
		}
		cm = cm.DeepCopy()
		cm.Data["coordination.json"] = string(data)
		_, err = a.configMaps().Update(ctx, cm, metav1.UpdateOptions{})
		return err
	})
}

func (a *fleetAccessService) registerScopeWrite(ctx context.Context, cluster, uid, op string, attempt grantAttempt) error {
	return a.updateGuard(ctx, cluster, uid, func(g *fleetGrantGuard) (bool, error) {
		if g.DeleteTask != "" {
			return false, errFleetClosed
		}
		g.InFlight[op] = attempt
		return true, nil
	})
}

func (a *fleetAccessService) unregisterScopeWrite(ctx context.Context, cluster, uid, op string) error {
	return a.updateGuard(ctx, cluster, uid, func(g *fleetGrantGuard) (bool, error) {
		if _, ok := g.InFlight[op]; !ok {
			return false, nil
		}
		delete(g.InFlight, op)
		return true, nil
	})
}

func (a *fleetAccessService) fenceScopeWrite(ctx context.Context, op string, attempt grantAttempt) error {
	if attempt.ConsumerName == "" {
		return errors.New("Fleet guard is missing the consumer name")
	}
	return retry.OnError(retry.DefaultRetry, scopeWriteConflict, func() error {
		consumer, err := a.consumers.Get(ctx, attempt.ConsumerName, metav1.GetOptions{})
		if apierrors.IsNotFound(err) {
			return nil
		}
		if err != nil {
			return err
		}
		if !attempt.matches(consumer) {
			return nil
		}
		patch, err := json.Marshal([]consumerPatch{
			{Op: "test", Path: "/metadata/uid", Value: attempt.ConsumerUID},
			{Op: "test", Path: "/metadata/resourceVersion", Value: attempt.Version},
			{Op: "add", Path: "/metadata/annotations/console.modelsphere.dev~1fenced-grant", Value: op},
		})
		if err != nil {
			return err
		}
		_, err = a.consumers.Patch(ctx, consumer.GetName(), types.JSONPatchType, patch, metav1.PatchOptions{})
		return err
	})
}
func (a *fleetAccessService) closeFleetAccess(ctx context.Context, name, uid, task, expectedCluster string) error {
	fleet, err := a.getFleet(ctx, name, uid)
	if err != nil {
		return err
	}
	cluster, err := a.clusterUID(ctx)
	if err != nil {
		return err
	}
	if expectedCluster != "" && expectedCluster != cluster {
		return errWrongFleet
	}
	if err := a.updateGuard(ctx, cluster, uid, func(g *fleetGrantGuard) (bool, error) {
		if g.DeleteTask == task {
			return false, nil
		}
		if g.DeleteTask != "" {
			return false, errFleetClosed
		}
		g.DeleteTask = task
		return true, nil
	}); err != nil {
		return err
	}
	guard, err := a.readGuard(ctx, cluster, uid)
	if err != nil {
		return err
	}
	for op, attempt := range guard.InFlight {
		if err := a.fenceScopeWrite(ctx, op, attempt); err != nil {
			return err
		}
		if err := a.unregisterScopeWrite(ctx, cluster, uid, op); err != nil {
			return err
		}
	}
	items, err := listFleetObjects(ctx, a.consumers)
	if err != nil {
		return err
	}
	for i := range items {
		consumer := &items[i]
		if a.ownedKeyConsumer(consumer, a.keyOf(consumer)) {
			if err := a.removeFleetBindings(ctx, consumer, fleet); err != nil {
				return err
			}
		}
	}
	items, err = listFleetObjects(ctx, a.consumers)
	if err != nil {
		return err
	}
	for i := range items {
		consumer := &items[i]
		if !a.ownedKeyConsumer(consumer, a.keyOf(consumer)) {
			continue
		}
		bindings, err := consumerBindings(consumer)
		if err != nil {
			return err
		}
		targets, err := bindingTargets(consumer)
		if err != nil {
			return err
		}
		if slices.ContainsFunc(bindings, func(item fleetBinding) bool { return bindingReferences(item, targets, fleet) }) {
			return fmt.Errorf("Fleet %q still has Console grants", name)
		}
	}
	return nil
}

func bindingReferences(item fleetBinding, targets map[string]string, fleet *unstructured.Unstructured) bool {
	uid := targets[item.Name]
	return item.Fleet == fleet.GetName() && (uid == "" || uid == string(fleet.GetUID()))
}

func (a *fleetAccessService) removeFleetBindings(ctx context.Context, obj, fleet *unstructured.Unstructured) error {
	name, key := obj.GetName(), a.keyOf(obj)
	return retry.OnError(retry.DefaultRetry, func(err error) bool {
		return apierrors.IsConflict(err) || apierrors.IsInvalid(err)
	}, func() error {
		consumer, err := a.consumers.Get(ctx, name, metav1.GetOptions{})
		if apierrors.IsNotFound(err) {
			return nil
		}
		if err != nil {
			return err
		}
		if !a.ownedKeyConsumer(consumer, key) {
			return nil
		}
		bindings, err := consumerBindings(consumer)
		if err != nil {
			return err
		}
		targets, err := bindingTargets(consumer)
		if err != nil {
			return err
		}
		count := len(bindings)
		bindings = slices.DeleteFunc(bindings, func(item fleetBinding) bool {
			if bindingReferences(item, targets, fleet) {
				delete(targets, item.Name)
				return true
			}
			return false
		})
		if len(bindings) == count {
			return nil
		}
		revision, err := scopeRevision(consumer)
		if err != nil {
			return err
		}
		_, err = a.patchConsumer(ctx, consumer, bindings, targets, revision+1, "remove-fleet-"+string(fleet.GetUID()))
		return err
	})
}
