package stack

import (
	"context"
	"fmt"
	"io"
	"strings"
	"text/tabwriter"

	"github.com/Masterminds/semver/v3"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

const minKubernetesVersion = ">=1.25.0"

// CheckStatus indicates the outcome of a single preflight check.
type CheckStatus string

const (
	CheckPass CheckStatus = "PASS"
	CheckWarn CheckStatus = "WARN"
	CheckFail CheckStatus = "FAIL"
)

// PreflightCheck is one cluster readiness check result.
type PreflightCheck struct {
	Name   string
	Status CheckStatus
	Detail string
}

// PreflightReport summarizes cluster readiness before installing ModelSphere.
type PreflightReport struct {
	Checks              []PreflightCheck
	DefaultStorageClass string
	GPUNodes            int
	TotalGPUs           int64
}

// HasFailures reports whether any mandatory preflight check failed.
func (r *PreflightReport) HasFailures() bool {
	for _, c := range r.Checks {
		if c.Status == CheckFail {
			return true
		}
	}
	return false
}

// WriteTable formats the preflight report cleanly for terminal output.
func (r *PreflightReport) WriteTable(w io.Writer) error {
	tw := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
	if _, err := fmt.Fprintln(tw, "CHECK\tSTATUS\tDETAIL"); err != nil {
		return err
	}
	for _, c := range r.Checks {
		if _, err := fmt.Fprintf(tw, "%s\t%s\t%s\n", c.Name, c.Status, c.Detail); err != nil {
			return err
		}
	}
	return tw.Flush()
}

// RunPreflight inspects the target Kubernetes cluster without mutating state.
func RunPreflight(ctx context.Context, client kubernetes.Interface, helmVersion string) (*PreflightReport, error) {
	report := &PreflightReport{}

	// 1. Kubernetes server version
	sv, err := client.Discovery().ServerVersion()
	if err != nil {
		report.Checks = append(report.Checks, PreflightCheck{
			Name:   "kubernetes-version",
			Status: CheckFail,
			Detail: fmt.Sprintf("unable to query server version: %v", err),
		})
	} else {
		raw := strings.TrimPrefix(sv.GitVersion, "v")
		if base, _, ok := strings.Cut(raw, "+"); ok {
			raw = base
		}
		if base, _, ok := strings.Cut(raw, "-"); ok {
			raw = base
		}
		constraint, _ := semver.NewConstraint(minKubernetesVersion)
		parsed, parseErr := semver.NewVersion(raw)
		if parseErr != nil {
			report.Checks = append(report.Checks, PreflightCheck{
				Name:   "kubernetes-version",
				Status: CheckWarn,
				Detail: fmt.Sprintf("%s (could not parse SemVer)", sv.GitVersion),
			})
		} else if constraint.Check(parsed) {
			report.Checks = append(report.Checks, PreflightCheck{
				Name:   "kubernetes-version",
				Status: CheckPass,
				Detail: fmt.Sprintf("%s (satisfies %s)", sv.GitVersion, minKubernetesVersion),
			})
		} else {
			report.Checks = append(report.Checks, PreflightCheck{
				Name:   "kubernetes-version",
				Status: CheckFail,
				Detail: fmt.Sprintf("%s is below required %s", sv.GitVersion, minKubernetesVersion),
			})
		}
	}

	// 2. Nodes & CNI readiness + GPU/NPU inventory
	nodes, err := client.CoreV1().Nodes().List(ctx, metav1.ListOptions{})
	if err != nil {
		report.Checks = append(report.Checks, PreflightCheck{
			Name:   "nodes",
			Status: CheckFail,
			Detail: fmt.Sprintf("list nodes failed: %v", err),
		})
	} else {
		readyCount := 0
		for _, node := range nodes.Items {
			for _, cond := range node.Status.Conditions {
				if cond.Type == corev1.NodeReady && cond.Status == corev1.ConditionTrue {
					readyCount++
					break
				}
			}
			var nodeGPUs int64
			for _, resName := range []corev1.ResourceName{
				"nvidia.com/gpu",
				"huawei.com/Ascend910",
				"volcano.sh/Ascend910B4-1",
				"amd.com/gpu",
			} {
				if qty, ok := node.Status.Allocatable[resName]; ok && qty.Value() > 0 {
					nodeGPUs += qty.Value()
				}
			}
			if nodeGPUs > 0 {
				report.GPUNodes++
				report.TotalGPUs += nodeGPUs
			}
		}
		nodeStatus := CheckPass
		if readyCount == 0 {
			nodeStatus = CheckFail
		} else if readyCount < len(nodes.Items) {
			nodeStatus = CheckWarn
		}
		report.Checks = append(report.Checks, PreflightCheck{
			Name:   "nodes",
			Status: nodeStatus,
			Detail: fmt.Sprintf("%d/%d Ready", readyCount, len(nodes.Items)),
		})
		accelStatus := CheckPass
		accelDetail := fmt.Sprintf("%d accelerator(s) across %d node(s)", report.TotalGPUs, report.GPUNodes)
		if report.TotalGPUs == 0 {
			accelStatus = CheckWarn
			accelDetail = "no GPU/NPU allocatable resources detected (control-plane only install still works)"
		}
		report.Checks = append(report.Checks, PreflightCheck{
			Name:   "accelerators",
			Status: accelStatus,
			Detail: accelDetail,
		})
	}

	// 3. Default StorageClass detection
	scs, err := client.StorageV1().StorageClasses().List(ctx, metav1.ListOptions{})
	if err != nil {
		report.Checks = append(report.Checks, PreflightCheck{
			Name:   "storage-class",
			Status: CheckWarn,
			Detail: fmt.Sprintf("unable to list StorageClasses: %v", err),
		})
	} else {
		for _, sc := range scs.Items {
			if sc.Annotations["storageclass.kubernetes.io/is-default-class"] == "true" ||
				sc.Annotations["storageclass.beta.kubernetes.io/is-default-class"] == "true" {
				report.DefaultStorageClass = sc.Name
				break
			}
		}
		if report.DefaultStorageClass != "" {
			report.Checks = append(report.Checks, PreflightCheck{
				Name:   "storage-class",
				Status: CheckPass,
				Detail: fmt.Sprintf("default=%s (auto-persistence enabled)", report.DefaultStorageClass),
			})
		} else {
			report.Checks = append(report.Checks, PreflightCheck{
				Name:   "storage-class",
				Status: CheckWarn,
				Detail: fmt.Sprintf("%d StorageClass(es), no default set (components fall back to emptyDir)", len(scs.Items)),
			})
		}
	}

	// 4. Helm version
	if strings.TrimSpace(helmVersion) != "" {
		report.Checks = append(report.Checks, PreflightCheck{
			Name:   "helm",
			Status: CheckPass,
			Detail: strings.TrimSpace(helmVersion),
		})
	} else {
		report.Checks = append(report.Checks, PreflightCheck{
			Name:   "helm",
			Status: CheckWarn,
			Detail: "helm binary not checked",
		})
	}

	return report, nil
}
