#!/usr/bin/env bash
# ModelSphere one-line installer for open-source users, with first-class support
# for layering commercial plugins (e.g. NorthStar / Canary) afterwards.
#
# Quick start:
#   curl -fsSL https://raw.githubusercontent.com/modelsphere/console/main/install.sh | bash
#   CNZONE=cn ./install.sh
#   ./install.sh --dry-run
set -euo pipefail

MIRROR="${MODELSPHERE_MIRROR:-}"
if [ -z "$MIRROR" ]; then
  case "$(printf '%s' "${CNZONE:-${cnzone:-}}" | tr '[:upper:]' '[:lower:]')" in
    cn|1|true|yes) MIRROR="cn" ;;
  esac
fi
CHART_REPO="${MODELSPHERE_CHART_REPO:-}"
NAMESPACE="${MODELSPHERE_NAMESPACE:-modelsphere-system}"
REGISTRY="${MODELSPHERE_REGISTRY:-}"
OFFLINE_DIR="${MODELSPHERE_OFFLINE_DIR:-}"
SITE_FILE="${MODELSPHERE_SITE_FILE:-}"
BOM_FILE="${MODELSPHERE_BOM_FILE:-}"
VERSIONS_FILE="${MODELSPHERE_VERSIONS_FILE:-}"
CONSOLE_VERSION="${MODELSPHERE_VERSION:-}"
DRY_RUN=0
CLI_ONLY=0
WAIT=1
SKIP_CHECK=0

usage() {
  cat <<'EOF'
ModelSphere Installer

Usage:
  install.sh [options]

Options:
      --mirror NAME        Mirror preset: global | cn
      --chart-repo URL     Unified ChartMuseum / Helm chart repository URL
  -n, --namespace NAME     Target namespace (default: modelsphere-system)
      --registry PREFIX    Override image registry prefix
      --offline DIR        Install from a local air-gapped bundle directory
  -f, --site FILE          External site configuration YAML
      --bom FILE           Custom Release BOM YAML
      --versions FILE      Component versions YAML (e.g. modelsphere environments/default.yaml)
      --version VER        Pin Console chart version (fallback helm mode)
      --dry-run            Print the resolved plan without mutating the cluster
      --cli-only           Only ensure the modelsphere CLI binary is available
      --no-wait            Do not wait for Helm releases to finish
      --skip-check         Skip cluster environment check before installing
  -h, --help               Show this help message

Examples:
  # 1. Open-source quick install in China (KubeKey-style CNZONE=cn)
  export CNZONE=cn
  ./install.sh

  # 2. Preview install plan without modifying the cluster
  ./install.sh --dry-run

  # 3. After installation, add commercial / enterprise plugins (e.g. Canary)
  modelsphere plugin install oci://registry.example.com/modelsphere/canaryd --version 0.4.2 --register
  modelsphere plugin install ./canaryd-0.4.2.tgz --register
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --mirror)         MIRROR="$2"; shift ;;
    --chart-repo)     CHART_REPO="$2"; shift ;;
    -n|--namespace)   NAMESPACE="$2"; shift ;;
    --registry)       REGISTRY="$2"; shift ;;
    --offline)        OFFLINE_DIR="$2"; shift ;;
    -f|--site)        SITE_FILE="$2"; shift ;;
    --bom)            BOM_FILE="$2"; shift ;;
    --versions)       VERSIONS_FILE="$2"; shift ;;
    --version)        CONSOLE_VERSION="$2"; shift ;;
    --dry-run)        DRY_RUN=1 ;;
    --cli-only)       CLI_ONLY=1 ;;
    --no-wait)        WAIT=0 ;;
    --skip-check)     SKIP_CHECK=1 ;;
    -h|--help)        usage; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done

info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33mWARN:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "Required tool not found: $1"
}

SCRIPT_DIR=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
fi

resolve_cli() {
  if command -v modelsphere >/dev/null 2>&1; then
    command -v modelsphere
    return 0
  fi
  # Build locally if invoked from a console git checkout with Go installed.
  if [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/cmd/modelsphere/main.go" ] && command -v go >/dev/null 2>&1; then
    local bin_dir="${HOME}/.local/bin"
    mkdir -p "$bin_dir"
    info "Building modelsphere CLI from local checkout into $bin_dir/modelsphere" >&2
    (cd "$SCRIPT_DIR" && go build -o "$bin_dir/modelsphere" ./cmd/modelsphere)
    echo "$bin_dir/modelsphere"
    return 0
  fi
  # Try downloading a prebuilt binary from GitHub Releases if curl is available.
  if command -v curl >/dev/null 2>&1; then
    local os arch bin_dir url tmp
    os=$(uname -s | tr '[:upper:]' '[:lower:]')
    arch=$(uname -m)
    case "$arch" in
      x86_64|amd64) arch=amd64 ;;
      aarch64|arm64) arch=arm64 ;;
      *) return 1 ;;
    esac
    bin_dir="${HOME}/.local/bin"
    url="https://github.com/modelsphere/console/releases/latest/download/modelsphere_${os}_${arch}"
    tmp=$(mktemp)
    if curl -fsSL --connect-timeout 10 --max-time 60 "$url" -o "$tmp" 2>/dev/null && [ -s "$tmp" ]; then
      mkdir -p "$bin_dir"
      chmod 0755 "$tmp"
      mv "$tmp" "$bin_dir/modelsphere"
      echo "$bin_dir/modelsphere"
      return 0
    fi
    rm -f "$tmp"
  fi
  return 1
}

CLI_BIN=""
if CLI_BIN=$(resolve_cli); then
  info "Using CLI: $CLI_BIN"
fi

if [ "$CLI_ONLY" -eq 1 ]; then
  [ -n "$CLI_BIN" ] || die "Could not locate, build, or download modelsphere CLI"
  echo "$CLI_BIN"
  exit 0
fi

require_cmd kubectl
require_cmd helm

if [ -n "$CLI_BIN" ]; then
  ARGS=(install --namespace "$NAMESPACE")
  [ -n "$MIRROR" ]      && ARGS+=(--mirror "$MIRROR")
  [ -n "$CHART_REPO" ]  && ARGS+=(--chart-repo "$CHART_REPO")
  [ -n "$REGISTRY" ]    && ARGS+=(--registry "$REGISTRY")
  [ -n "$OFFLINE_DIR" ] && ARGS+=(--offline "$OFFLINE_DIR")
  [ -n "$SITE_FILE" ]   && ARGS+=(-f "$SITE_FILE")
  [ -n "$BOM_FILE" ]    && ARGS+=(--bom "$BOM_FILE")
  [ -n "$VERSIONS_FILE" ] && ARGS+=(--versions "$VERSIONS_FILE")
  [ "$DRY_RUN" -eq 1 ]  && ARGS+=(--dry-run)
  [ "$WAIT" -eq 0 ]     && ARGS+=(--wait=false)
  [ "$SKIP_CHECK" -eq 1 ] && ARGS+=(--skip-check)

  info "Running: $CLI_BIN ${ARGS[*]}"
  "$CLI_BIN" "${ARGS[@]}"
else
  warn "modelsphere CLI binary not available; falling back to direct Helm install for Console"
  CHART_REF="oci://ghcr.io/modelsphere/charts/console"
  if [ "$MIRROR" = "cn" ] && [ -z "$REGISTRY" ]; then
    REGISTRY="modelsphere.tencentcloudcr.com/4pdosc"
  fi
  if [ -n "$OFFLINE_DIR" ]; then
    CHART_REF=$(ls "$OFFLINE_DIR"/charts/console-*.tgz 2>/dev/null | tail -n 1 || true)
    [ -n "$CHART_REF" ] || die "console chart archive not found in $OFFLINE_DIR/charts"
  elif [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/helm/console/Chart.yaml" ]; then
    CHART_REF="$SCRIPT_DIR/helm/console"
  fi

  HELM_ARGS=(upgrade --install console "$CHART_REF" --namespace "$NAMESPACE" --create-namespace)
  [ -n "$CONSOLE_VERSION" ] && HELM_ARGS+=(--version "$CONSOLE_VERSION")
  [ -n "$REGISTRY" ]        && HELM_ARGS+=(--set "image.repository=${REGISTRY}/console")
  [ "$WAIT" -eq 1 ]         && HELM_ARGS+=(--wait --atomic --timeout 15m)
  [ "$DRY_RUN" -eq 1 ]      && HELM_ARGS+=(--dry-run)

  info "Running: helm ${HELM_ARGS[*]}"
  helm "${HELM_ARGS[@]}"
fi

if [ "$DRY_RUN" -eq 0 ]; then
  cat <<EOF

ModelSphere installation finished in namespace: ${NAMESPACE}

Access Console:
  kubectl -n ${NAMESPACE} port-forward svc/console-console 8080:8080
  # Then open http://127.0.0.1:8080

Optional: install enterprise / commercial plugins (e.g. NorthStar Canary):
  modelsphere plugin install ./canaryd-<version>.tgz --register
  # or from an enterprise OCI registry:
  modelsphere plugin install oci://<registry>/<org>/canaryd --version <version> --register
EOF
fi
