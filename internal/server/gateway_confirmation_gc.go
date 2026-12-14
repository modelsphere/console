package server

import (
	"context"
	"encoding/json"
	"strings"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
)

const confirmationLabel = "console.modelsphere.dev/gateway-confirmation"

func (a *fleetAccessService) deleteExpiredConfirmations(ctx context.Context) error {
	cms := a.configMaps()
	selector := labels.SelectorFromSet(labels.Set{accessLabel: a.installation, confirmationLabel: a.installation})
	opts := metav1.ListOptions{Limit: 250, LabelSelector: selector.String()}
	now := a.now()
	for {
		page, err := cms.List(ctx, opts)
		if err != nil {
			return err
		}
		for i := range page.Items {
			cm := &page.Items[i]
			if !selector.Matches(labels.Set(cm.Labels)) || !strings.HasPrefix(cm.Name, "fleet-confirm-") || cm.UID == "" || cm.ResourceVersion == "" {
				continue
			}
			var proof bindingConfirmation
			if json.Unmarshal([]byte(cm.Data["confirmation.json"]), &proof) != nil || proof.ConsumerUID == "" || proof.VerifiedAt.IsZero() || !proof.ExpiresAt.After(proof.VerifiedAt) || now.Before(proof.ExpiresAt) {
				continue
			}
			// A verifier can refresh or recreate this exact name between List and Delete.
			err = cms.Delete(ctx, cm.Name, metav1.DeleteOptions{Preconditions: &metav1.Preconditions{UID: &cm.UID, ResourceVersion: &cm.ResourceVersion}})
			if err != nil && !apierrors.IsNotFound(err) && !apierrors.IsConflict(err) {
				return err
			}
		}
		if page.Continue == "" {
			return nil
		}
		opts.Continue = page.Continue
	}
}
