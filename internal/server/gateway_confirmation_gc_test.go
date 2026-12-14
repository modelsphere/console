package server

import (
	"encoding/json"
	"errors"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	kubefake "k8s.io/client-go/kubernetes/fake"
	ktest "k8s.io/client-go/testing"
)

func TestExpiredGatewayConfirmationsOnlyDeleteOwnedObservedVersions(t *testing.T) {
	s := fleetTestServer(t, nil)
	a := s.fleetAccess
	ctx := t.Context()
	cms := a.configMaps()
	now := time.Now().UTC()
	owned := map[string]string{accessLabel: a.installation, confirmationLabel: a.installation}
	create := func(name string, labels map[string]string, expires time.Time) {
		t.Helper()
		p := bindingConfirmation{ConsumerUID: "consumer", VerifiedAt: now.Add(-time.Hour), ExpiresAt: expires}
		b, _ := json.Marshal(p)
		_, err := cms.Create(ctx, &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: name, UID: types.UID("uid-" + name), ResourceVersion: "4", Labels: labels}, Data: map[string]string{"confirmation.json": string(b)}}, metav1.CreateOptions{})
		if err != nil {
			t.Fatal(err)
		}
	}
	expired := now.Add(-time.Minute)
	create("fleet-confirm-expired", owned, expired)
	create("fleet-confirm-refreshed", owned, expired)
	create("fleet-confirm-valid", owned, now.Add(time.Minute))
	create("fleet-guard-reserved", owned, expired)
	create("fleet-confirm-no-marker", map[string]string{accessLabel: a.installation}, expired)
	create("fleet-confirm-foreign", map[string]string{accessLabel: "other", confirmationLabel: "other"}, expired)
	kube := s.kube.Typed().(*kubefake.Clientset)
	sawRaced := false
	kube.PrependReactor("delete", "configmaps", func(action ktest.Action) (bool, runtime.Object, error) {
		del := action.(ktest.DeleteAction)
		pre := del.GetDeleteOptions().Preconditions
		if pre == nil || pre.UID == nil || *pre.UID != types.UID("uid-"+del.GetName()) || pre.ResourceVersion == nil || *pre.ResourceVersion != "4" {
			t.Fatal("missing observed delete preconditions")
		}
		if del.GetName() == "fleet-confirm-refreshed" {
			sawRaced = true
			return true, nil, apierrors.NewConflict(corev1.Resource("configmaps"), del.GetName(), errors.New("resource version changed"))
		}
		return false, nil, nil
	})
	if err := a.deleteExpiredConfirmations(ctx); err != nil {
		t.Fatal(err)
	}
	if !sawRaced {
		t.Fatal("expected refresh conflict")
	}
	if _, err := cms.Get(ctx, "fleet-confirm-expired", metav1.GetOptions{}); !apierrors.IsNotFound(err) {
		t.Fatalf("expired proof remains: %v", err)
	}
	for _, name := range []string{"fleet-confirm-valid", "fleet-confirm-refreshed", "fleet-guard-reserved", "fleet-confirm-no-marker", "fleet-confirm-foreign"} {
		if _, err := cms.Get(ctx, name, metav1.GetOptions{}); err != nil {
			t.Fatalf("%s was removed: %v", name, err)
		}
	}
}

func TestGatewayConfirmationWriteSetsCleanupMarker(t *testing.T) {
	s := fleetTestServer(t, nil)
	a := s.fleetAccess
	ctx := t.Context()
	cms := a.configMaps()
	c := &unstructured.Unstructured{}
	c.SetUID("consumer-uid")
	p := bindingConfirmation{ConsumerUID: string(c.GetUID()), VerifiedAt: a.now()}
	if err := a.saveGatewayConfirmation(ctx, c, "model", p); err != nil {
		t.Fatal(err)
	}
	cm, err := cms.Get(ctx, a.confirmationName(c, "model"), metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if cm.Labels[confirmationLabel] != a.installation {
		t.Fatal("new proof lacks cleanup marker")
	}
	delete(cm.Labels, confirmationLabel)
	if _, err = cms.Update(ctx, cm, metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	p.VerifiedAt = p.VerifiedAt.Add(time.Second)
	if err := a.saveGatewayConfirmation(ctx, c, "model", p); err != nil {
		t.Fatal(err)
	}
	cm, err = cms.Get(ctx, cm.Name, metav1.GetOptions{})
	if err != nil || cm.Labels[confirmationLabel] != a.installation {
		t.Fatalf("refreshed proof lacks cleanup marker: %v", err)
	}
}
