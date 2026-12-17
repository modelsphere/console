{{- define "console.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "console.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name (include "console.name" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}

{{- define "console.labels" -}}
app.kubernetes.io/name: {{ include "console.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end -}}

{{- /* Reserved exclusively for the main Console Deployment, Service, PDB, and
       ServiceMonitor. Auxiliary workloads (such as ChartMuseum) must define their
       own selector labels so Kubernetes Service subset-matching cannot route
       Console traffic to them. */ -}}
{{- define "console.selectorLabels" -}}
app.kubernetes.io/name: {{ include "console.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{- define "console.chartmuseum.selectorLabels" -}}
app.kubernetes.io/name: {{ include "console.name" . }}-chartmuseum
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/component: chartmuseum
{{- end -}}

{{- define "console.chartmuseum.labels" -}}
{{ include "console.chartmuseum.selectorLabels" . }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ .Chart.Name }}-{{ .Chart.Version }}
{{- end -}}

{{- define "console.chartmuseum.authEnabled" -}}
{{- $auth := .Values.chartmuseum.auth | default dict -}}
{{- $enabled := true -}}
{{- if hasKey $auth "enabled" -}}
{{- $enabled = $auth.enabled -}}
{{- end -}}
{{- if and .Values.chartmuseum.enabled $enabled -}}true{{- end -}}
{{- end -}}

{{- define "console.chartmuseum.anonymousGet" -}}
{{- $auth := .Values.chartmuseum.auth | default dict -}}
{{- if and (hasKey $auth "anonymousGet") (not (kindIs "invalid" $auth.anonymousGet)) -}}
{{-   if $auth.anonymousGet -}}true{{- end -}}
{{- else if or (and .Values.stackManager .Values.stackManager.enabled) (and .Values.swiss .Values.swiss.enabled) -}}
true
{{- end -}}
{{- end -}}

{{- define "console.chartmuseum.authSecretName" -}}
{{- $auth := .Values.chartmuseum.auth | default dict -}}
{{- if $auth.existingSecret -}}
{{- $auth.existingSecret -}}
{{- else -}}
{{- printf "%s-chartmuseum-auth" (include "console.fullname" .) -}}
{{- end -}}
{{- end -}}

{{- /* Resolve chart-managed ChartMuseum credentials without generating randomness
       so both Deployments compute identical checksums across a single render. */ -}}
{{- define "console.chartmuseum.authState" -}}
{{- $auth := .Values.chartmuseum.auth | default dict -}}
{{- $secretName := include "console.chartmuseum.authSecretName" . -}}
{{- $existing := lookup "v1" "Secret" .Release.Namespace $secretName -}}
{{- $existingUser := "" -}}
{{- $existingPass := "" -}}
{{- $existingInitHash := "" -}}
{{- if $existing -}}
{{-   $existingMap := $existing | toYaml | fromYaml -}}
{{-   $data := $existingMap.data | default dict -}}
{{-   if index $data "username" -}}
{{-     $existingUser = index $data "username" | b64dec -}}
{{-   end -}}
{{-   if index $data "password" -}}
{{-     $existingPass = index $data "password" | b64dec -}}
{{-   end -}}
{{-   $annotations := (dig "metadata" "annotations" (dict) $existingMap) | default dict -}}
{{-   if index $annotations "console.modelsphere.dev/initial-password-sha256" -}}
{{-     $existingInitHash = index $annotations "console.modelsphere.dev/initial-password-sha256" | toString -}}
{{-   end -}}
{{- end -}}
{{- $rawUser := "" -}}
{{- if and (hasKey $auth "username") (not (kindIs "invalid" $auth.username)) -}}
{{-   $rawUser = toString $auth.username -}}
{{- end -}}
{{- $rawPass := "" -}}
{{- if and (hasKey $auth "password") (not (kindIs "invalid" $auth.password)) -}}
{{-   $rawPass = toString $auth.password -}}
{{- end -}}
{{- $username := $rawUser | default $existingUser | default "console" -}}
{{- $password := $rawPass | default $existingPass -}}
{{- dict "username" $username "password" $password "initialHash" $existingInitHash | toJson -}}
{{- end -}}

{{- define "console.chartmuseum.authChecksum" -}}
{{- $auth := .Values.chartmuseum.auth | default dict -}}
{{- if and (eq (include "console.chartmuseum.authEnabled" .) "true") (not $auth.existingSecret) -}}
{{-   $state := include "console.chartmuseum.authState" . | fromJson -}}
{{-   $isInitial := or (not $state.password) (and $state.initialHash (eq (sha256sum $state.password) $state.initialHash)) -}}
{{-   if $isInitial -}}
{{-     list $state.username "initial" | toJson | sha256sum -}}
{{-   else -}}
{{-     list $state.username "explicit" $state.password | toJson | sha256sum -}}
{{-   end -}}
{{- end -}}
{{- end -}}

{{- define "console.serviceAccountName" -}}
{{ include "console.fullname" . }}
{{- end -}}

{{- /* The swiss subchart's own helpers, called with the context they expect. Only
       defined while swiss.enabled: a disabled subchart is not loaded at all. */ -}}
{{- define "console.swiss" -}}
{{- toJson (dict "Values" .Values.swiss "Release" .Release "Chart" (dict "Name" "swiss")) -}}
{{- end -}}

{{- /* Validate swiss / externalSwiss configuration before rendering templates. */ -}}
{{- define "console.swiss.validate" -}}
{{- $ext := .Values.externalSwiss -}}
{{- if and .Values.swiss.enabled $ext.url -}}
{{- fail "swiss.enabled installs a swissd and externalSwiss.url names another; set one" -}}
{{- end -}}
{{- if and .Values.swiss.enabled (not (or .Values.swiss.auth.proxyKey .Values.swiss.auth.disabled)) -}}
{{- fail "swiss.enabled needs swiss.auth.proxyKey: it is how console gets into swissd without the password" -}}
{{- end -}}
{{- if or .Values.swiss.enabled $ext.url -}}
{{- range .Values.backends -}}
{{- if eq .name "swiss" }}{{ fail "backends names \"swiss\" and swiss.enabled or externalSwiss.url wires Swiss via ReverseProxy; drop the backends entry" }}{{ end -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- /* The site profile the Playground reads: playground.gateway.profile, or
       swissd's when nothing else names the models. */ -}}
{{- define "console.gateway.profile" -}}
{{- $gw := .Values.playground.gateway -}}
{{- if $gw.profile -}}
{{- $gw.profile -}}
{{- else if not $gw.configMap -}}
{{- if .Values.swiss.enabled -}}
{{- include "swiss.effectiveProfileRef" (include "console.swiss" . | fromJson) -}}
{{- else -}}
{{- .Values.externalSwiss.profile -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- /* An existing gateway to resolve from the cluster. */ -}}
{{- define "console.gateway" -}}
{{- if or (include "console.gateway.profile" .) .Values.playground.gateway.configMap -}}true{{- end -}}
{{- end -}}

{{- /* The router needs a legacy gateway or a trusted managed origin. */ -}}
{{- define "console.router.enabled" -}}
{{- $managed := and .Values.router.selfAPIKeysSite .Values.router.fleetAccess.gatewayURL -}}
{{- if and .Values.router.enabled (or (include "console.gateway" .) $managed) -}}true{{- end -}}
{{- end -}}

{{- define "console.router.secret" -}}
{{ include "console.fullname" . }}-api-keys
{{- end -}}

