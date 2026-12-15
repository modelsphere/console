import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  LoadingBlock,
  SectionCard,
  Sheet,
  SheetCancelButton,
  SheetContent,
  SheetDescription,
  SheetTitle,
  Switch,
  TooltipProvider,
  useDirty,
} from "@modelsphere/ui";
import { Check, ChevronLeft, ChevronRight, TriangleAlert } from "lucide-react";
import { useModulePath } from "@/shell";
import { api, deployApi, type ApplyFlags, type ApplyResult, type ApplyWith, type Plan } from "@swiss/lib/api";
import { applyFlags, imageOf, reseed, siteSwitchDefaults, switchDefaults, type Form, type SwitchDefaults } from "@swiss/components/DeploySettings";
import { useImageSlots } from "@swiss/lib/useImageSlots";
import { deployCapacity, gpuShort, pickableProducts, productChoices, unlistedProducts, vendorResources } from "@swiss/lib/gpu";
import { isChartRange } from "@swiss/lib/upgrade";
import { CHECK_MS, inputRows, inputsAnswered, siteSaves } from "@swiss/lib/inputs";
import { affinityInvalid, affinityRules } from "@swiss/lib/affinity";
import { saveSiteAnswers } from "@swiss/lib/siteAnswers";
import { messageOf, useToast } from "@swiss/components/ui/toast";
import { useDebounced } from "@swiss/lib/useDebounced";
import { cacheCard } from "@swiss/lib/cache";
import { installMethod, llmsvcBlock } from "@swiss/lib/applyWith";
import { usePausePolling } from "@swiss/lib/polling";
import { useT } from "@/modules/inferences/i18n";
import { fitness } from "@/modules/inferences/catalog-lib";
import { detailPath, sloEnabled } from "@/modules/inferences/lib";
import { bodySizeInvalid, chartChoice, clusterTaints, defaultServiceId, extraValue, pipelineState, serviceIdError } from "@/modules/inferences/deploy-lib";
import { EMPTY, planRequest } from "../deployment-settings";
import { readRouteOptions } from "../api";
import { composeAdaptivePlan, withAdaptiveConcurrency } from "../adaptive-concurrency";
import { composeRecoveryPlan } from "../recovery-compose";
import { mergeValues as mergeRecoveryValues, recoveryError, recoveryInputError, recoverySettings, withRecovery, type RecoverySettings } from "../recovery";
import { overridePaths, readYaml } from "../override-yaml";
import {
  WIZARD_STEPS,
  effectiveWizardValues,
  getValuePath,
  kvCacheTierOf,
  preflightChecks,
  stepSummaryRows,
  topologyKindOf,
  type WizardStep,
} from "../inference-wizard-lib";
import { Review, type DeployTarget } from "./DeploySheet";
import { helmValuesQueryOptions, type HelmValuesSource } from "./OverrideYaml";
import {
  WizardCacheStep,
  WizardDetailColumn,
  WizardModelColumn,
  WizardOperationsStep,
  WizardRecipeColumn,
  WizardRuntimeStep,
  WizardScaleStep,
  WizardYamlWorkspace,
} from "./InferenceWizardSteps";
import "./inference-wizard.css";

const REFRESH = [["status"], ["revisions"], ["releasePlan"], ["release-plan"], ["runs"], ["deployments"], ["objects"]];

export interface InferenceCreateDialogProps {
  open: boolean;
  onClose: () => void;
  initialCatalog?: string;
  initialModel?: string;
  initialVariant?: string;
  initialLocalPath?: string;
  initialPinnedNode?: string;
  initialModelLabel?: string;
  onSwitchClassic?: (target: Extract<DeployTarget, { kind: "deploy" }>) => void;
}

export function InferenceCreateDialog(props: InferenceCreateDialogProps) {
  if (!props.open) return null;
  return (
    <InferenceCreateDialogBody
      key={JSON.stringify([props.initialCatalog, props.initialModel, props.initialVariant, props.initialLocalPath, props.initialPinnedNode, props.initialModelLabel])}
      {...props}
    />
  );
}

function InferenceCreateDialogBody({
  onClose,
  initialCatalog,
  initialModel,
  initialVariant,
  initialLocalPath,
  initialPinnedNode,
  initialModelLabel,
  onSwitchClassic,
}: InferenceCreateDialogProps) {
  usePausePolling();
  const t = useT();
  const p = useModulePath();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const bodyRef = useRef<HTMLDivElement>(null);

  const cluster = useQuery({ queryKey: ["cluster"], queryFn: api.cluster });
  const nodes = useQuery({
    queryKey: ["deploy-nodes"],
    queryFn: api.nodes,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const profile = useQuery({ queryKey: ["profile"], queryFn: api.profile, retry: false });
  const routeOptions = useQuery({
    queryKey: ["route-options", ""],
    queryFn: ({ signal }) => readRouteOptions(undefined, signal),
    staleTime: 30_000,
    retry: false,
  });

  const catalogs = cluster.data?.catalogs ?? [];
  const defaultCatalog =
    initialCatalog || catalogs.find((c) => c.default)?.name || catalogs[0]?.name || "";
  const [pickedCatalog, setPickedCatalog] = useState(initialCatalog ?? "");
  const catalogName = pickedCatalog || defaultCatalog;

  const catalog = useQuery({
    queryKey: ["catalog", catalogName],
    queryFn: () => api.catalog(catalogName),
    enabled: Boolean(catalogName),
    retry: false,
  });
  const catalogModels = catalog.data?.models ?? [];

  const [pickedModel, setPickedModel] = useState(initialModel ?? "");
  const [variant, setVariant] = useState(initialVariant ?? "");
  const [version, setVersion] = useState("");
  const [chartVersion, setChartVersion] = useState("");
  const [pickedMethod, setPickedMethod] = useState<ApplyWith>();

  const defaultModel =
    (!pickedCatalog || pickedCatalog === initialCatalog ? initialModel : "") ||
    catalogModels.find((m) => m.variants.length > 0)?.name ||
    catalogModels[0]?.name ||
    "";
  const modelName = pickedModel || defaultModel;

  const selectedModel = catalogModels.find((m) => m.name === modelName);
  const listedVariants = selectedModel?.variants ?? [];
  const gpuSpecs = profile.data?.profile?.nodes?.gpus;
  const recommendedVariant = useMemo(() => {
    if (!selectedModel) return "";
    if (selectedModel.defaultVariant && listedVariants.some((item) => item.id === selectedModel.defaultVariant)) {
      return selectedModel.defaultVariant;
    }
    const fitting = listedVariants.find((item) => {
      const fit = fitness(item, nodes.data?.nodes, gpuSpecs);
      return !fit || fit.ok;
    });
    return fitting?.id ?? listedVariants[0]?.id ?? "";
  }, [selectedModel, listedVariants, nodes.data?.nodes, gpuSpecs]);
  const keptVariant = variant || recommendedVariant;
  const latestVersion = listedVariants.find((item) => item.id === keptVariant)?.version;

  const history = useQuery({
    queryKey: ["history", catalogName, modelName, keptVariant],
    queryFn: () => api.history(modelName, { catalog: catalogName, variant: keptVariant }),
    enabled: Boolean(modelName && catalogName && latestVersion),
    retry: false,
  });
  const versions = history.data?.revisions.map((r) => r.version) ?? (latestVersion ? [latestVersion] : []);

  const entry = useQuery({
    queryKey: ["model", catalogName, modelName, keptVariant, version],
    queryFn: () => api.model(modelName, { catalog: catalogName, variant: keptVariant || undefined, version: version || undefined }),
    enabled: Boolean(modelName && catalogName),
    placeholderData: keepPreviousData,
  });
  const v = entry.data?.variant;
  const chartRange = Boolean(v && isChartRange(v.chart.version));
  const chartList = useQuery({
    queryKey: ["chart-versions", catalogName, modelName, version, keptVariant],
    queryFn: () => api.chartVersions(modelName, { catalog: catalogName, version: version || undefined, variant: keptVariant }),
    enabled: Boolean(modelName && catalogName && chartRange),
    retry: false,
  });
  const chart = chartChoice(chartList, chartVersion);
  const cache = cacheCard(profile.data?.profile, v, {
    name: v?.chart.name,
    version: chart.resolved ?? v?.chart.version,
  });
  const llm = cluster.data?.llmservice;
  const block = llmsvcBlock(llm, entry.data?.schema);
  const method = installMethod(pickedMethod, llm, entry.data?.schema);

  const defaultId = modelName ? defaultServiceId(modelName) : "";
  const initialRecovery = useMemo(
    () => recoverySettings(mergeRecoveryValues(entry.data?.variant.values, profile.data?.profile?.extra)),
    [entry.data?.variant.values, profile.data?.profile?.extra],
  );
  const [recoveryPatch, setRecoveryPatch] = useState<Partial<ReturnType<typeof recoverySettings>>>({});
  const recovery = { ...initialRecovery, ...recoveryPatch };

  const initialForm = useMemo<Form>(() => ({
    ...EMPTY,
    serviceId: initialModel ? defaultServiceId(initialModel) : "",
    localPath: initialLocalPath ?? "",
    affinity: initialPinnedNode || initialModelLabel ? affinityRules({
      affinity: {
        nodeAffinity: {
          requiredDuringSchedulingIgnoredDuringExecution: {
            nodeSelectorTerms: [{
              matchExpressions: [
                ...(initialPinnedNode ? [{ key: "kubernetes.io/hostname", operator: "In", values: [initialPinnedNode] }] : []),
                ...(initialModelLabel ? [{ key: initialModelLabel, operator: "In", values: ["ready"] }] : []),
              ],
            }],
          },
        },
      },
    }) : [],
  }), [initialModel, initialLocalPath, initialPinnedNode, initialModelLabel]);
  const [form, setForm] = useState<Form>(() => initialForm);
  const checkedInputs = useDebounced(form.inputs, CHECK_MS);
  const [remember, setRemember] = useState<Record<string, boolean>>({});
  const [seed, setSeed] = useState<SwitchDefaults | null>(null);
  const [stepIndex, setStepIndex] = useState(0);
  const step: WizardStep = WIZARD_STEPS[stepIndex];

  const [yamlMode, setYamlMode] = useState(false);
  const [yamlDraft, setYamlDraft] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [composedFlags, setComposedFlags] = useState<ApplyFlags | undefined>(undefined);
  const [applied, setApplied] = useState<ApplyResult | null>(null);
  const [note, setNote] = useState("");
  const [force, setForce] = useState(false);

  const seedReady = Boolean(modelName && entry.data && !entry.isPlaceholderData && !profile.isPending);
  const entryReady = Boolean(modelName && v && entry.data && !entry.isPlaceholderData && !entry.isPending && !entry.isError);
  const siteDefaults = useMemo(() => siteSwitchDefaults(profile.data), [profile.data]);
  const variantValues = entry.data?.variant.values;
  const composeSeqRef = useRef(0);

  useEffect(() => {
    if (!seedReady) return;
    const next = switchDefaults(siteDefaults, variantValues);
    if (seed && JSON.stringify(seed) === JSON.stringify(next)) return;
    setForm((current) => reseed(current, seed ?? {}, next));
    setSeed(next);
    if (seed) {
      composeSeqRef.current += 1;
      setPlan(null);
      setComposedFlags(undefined);
    }
  }, [seedReady, siteDefaults, variantValues, seed]);

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [stepIndex, yamlMode]);

  const initialFormSnapshot = useMemo(
    () => (seed ? reseed(initialForm, {}, seed) : initialForm),
    [seed, initialForm],
  );
  const dirty = useDirty(
    { form, modelName: pickedModel, variant, version, chartVersion, recovery, yamlDraft: yamlMode ? yamlDraft : form.edits },
    { form: initialFormSnapshot, modelName: initialModel ?? "", variant: initialVariant ?? "", version: "", chartVersion: "", recovery: initialRecovery, yamlDraft: initialFormSnapshot.edits },
  );

  const invalidatePlan = () => {
    composeSeqRef.current += 1;
    if (plan) {
      setPlan(null);
      setComposedFlags(undefined);
      dryRun.reset();
    }
  };

  const change = (patch: Partial<Form>) => {
    setForm((current) => ({ ...current, ...patch }));
    invalidatePlan();
  };

  const changeRecovery = (patch: Partial<RecoverySettings>) => {
    setRecoveryPatch((prev) => ({ ...prev, ...patch }));
    invalidatePlan();
  };

  const selectModel = (nextModel: string) => {
    if (nextModel === modelName) return;
    composeSeqRef.current += 1;
    const previousDefault = modelName ? defaultServiceId(modelName) : "";
    const nextDefault = defaultServiceId(nextModel);
    setPickedModel(nextModel);
    setVariant("");
    setVersion("");
    setChartVersion("");
    setPlan(null);
    setComposedFlags(undefined);
    dryRun.reset();
    setForm((current) => ({
      ...current,
      serviceId: !current.serviceId || current.serviceId === previousDefault ? nextDefault : current.serviceId,
    }));
  };

  const forceGpuProducts = unlistedProducts(v?.requires.gpuProduct, form.gpuProducts).length > 0;
  const inputs = inputRows(
    v?.inputs,
    profile.data?.profile,
    entry.data?.model.source?.hf ?? "",
    modelName,
    v?.values,
  );
  const canRemember = profile.data?.yaml !== undefined && !profile.data.error && Boolean(cluster.data?.allowDeploy);
  const saves = canRemember ? siteSaves(inputs, form.inputs, remember) : [];

  const requestFor = (f: Form) =>
    planRequest(
      { ...f, serviceId: f.serviceId || defaultId },
      {
        model: modelName,
        version,
        variant: keptVariant,
        catalog: catalogName,
        chartVersion: chartVersion || undefined,
        cacheUnsupported: Boolean(cache.unsupported),
        forceGpuProducts,
        gpuVendor: v?.requires.vendor,
        inputs: v?.inputs,
        hf: entry.data?.model.source?.hf,
        values: v?.values,
      },
      profile.data?.profile,
    );

  const canDiscover = Boolean(
    modelName && v && !entry.isPlaceholderData && !profile.isPending && cluster.data?.allowDeploy !== false,
  );

  const preview = useImageSlots(
    form,
    (f) => (canDiscover ? withAdaptiveConcurrency(withRecovery(requestFor(f), recovery), f, routeOptions.data) : undefined),
    canDiscover,
    gpuSpecs,
  );

  const valuesRequest = canDiscover
    ? withAdaptiveConcurrency(withRecovery(requestFor({ ...form, edits: "" }), recovery), form, routeOptions.data)
    : undefined;
  const helmValues = useQuery(helmValuesQueryOptions(valuesRequest, yamlMode && canDiscover));
  const valuesSource: HelmValuesSource = {
    data: helmValues.data,
    loading: helmValues.isFetching,
    error: helmValues.error instanceof Error ? helmValues.error : helmValues.error ? new Error(String(helmValues.error)) : null,
    load: async () => {
      if (!valuesRequest) return undefined;
      const res = await helmValues.refetch({ cancelRefetch: false });
      return res.error ? undefined : res.data;
    },
  };

  const dryRun = useMutation({
    mutationFn: ({ plan: pl, flags: nextFlags }: { plan: Plan; flags?: ApplyFlags }) =>
      deployApi.diff({ planHash: pl.hash, applyFlags: nextFlags }),
  });

  const compose = useMutation({
    mutationFn: async () => {
      const seq = ++composeSeqRef.current;
      const nextFlags = applyFlags(form);
      const inputErr = recoveryInputError(recovery);
      if (inputErr) throw new Error(t(`deploy.recovery.errors.${inputErr}`));
      const baseRequest = requestFor(form);
      const proposed = await composeRecoveryPlan(
        baseRequest,
        recovery,
        (request) => composeAdaptivePlan(request, form, routeOptions.data, deployApi.plan, catalogName),
        catalogName,
      );
      const invalid = recoveryError(proposed, recovery);
      if (invalid) throw new Error(t(`deploy.recovery.errors.${invalid}`));
      return { plan: proposed, flags: nextFlags, seq };
    },
    onSuccess: ({ plan: pl, flags: nextFlags, seq }) => {
      if (seq !== composeSeqRef.current) return;
      setPlan(pl);
      setComposedFlags(nextFlags);
      dryRun.mutate({ plan: pl, flags: nextFlags });
    },
  });

  const release = form.serviceId || defaultId;
  const namespace = form.namespace || cluster.data?.namespace || "";
  const live = useQuery({
    queryKey: ["status", namespace, release],
    queryFn: () => api.status(namespace, release),
    enabled: step === "review" && Boolean(release && namespace),
  });
  const flags = composedFlags ?? applyFlags(form);
  const diff = dryRun.data ?? null;
  const state = pipelineState({ diff, exists: live.data?.exists, applied: Boolean(applied) });

  const apply = useMutation({
    mutationFn: async () => {
      const submittedPlan = plan!;
      const submittedAction = state.action;
      const res =
        submittedAction === "install"
          ? await deployApi.install(submittedPlan.hash, note.trim(), method, flags)
          : await deployApi.apply(submittedPlan.hash, diff?.revision, note.trim(), force ? { ...flags, forceConflicts: true } : flags);
      return { res, submittedPlan, submittedAction };
    },
    onSuccess: ({ res, submittedPlan, submittedAction }) => {
      setApplied(res);
      for (const key of REFRESH) qc.invalidateQueries({ queryKey: key });
      if (saves.length) {
        saveSiteAnswers(saves).then(
          (saved) => {
            qc.setQueryData(["profile"], saved);
            toast.success(t("deploy.review.siteSaved", { keys: saves.map((s) => s.key).join(", ") }));
          },
          (e) => toast.error(t("deploy.review.siteNotSaved", { error: messageOf(e) })),
        );
      }
      onClose();
      navigate(p(detailPath(submittedPlan.release.name, submittedPlan.release.namespace)), {
        state: { sloSetup: submittedAction === "install" && sloEnabled(submittedPlan) },
      });
    },
  });

  const readOnly = cluster.data ? !cluster.data.allowDeploy : false;
  const routeEntrypointMissing = Boolean(profile.data?.profile && !profile.data.profile.route?.nginxService?.trim());

  const preflight = useMemo(
    () =>
      preflightChecks({
        modelName,
        variant: v,
        serviceId: release,
        namespace,
        form,
        inputs,
        recovery,
        messages: {
          modelMissing: t("wizard.preflight.modelMissing"),
          serviceInvalid: t("wizard.preflight.serviceInvalid"),
          inputsMissing: t("wizard.preflight.inputsMissing"),
          recoveryInvalid: t("wizard.preflight.recoveryInvalid"),
          routingInvalid: t("wizard.preflight.routingInvalid"),
          ready: t("wizard.preflight.ready"),
        },
      }),
    [modelName, v, release, namespace, form, inputs, recovery, t],
  );
  const preflightBlockers = preflight.filter((item) => !item.ok).length;

  const canLeaveBasics = Boolean(modelName && v);
  const canLeaveRuntime = Boolean(canLeaveBasics && !serviceIdError(release) && inputsAnswered(inputs, checkedInputs));
  const canCompose = Boolean(
    !readOnly &&
      cluster.data?.allowDeploy &&
      entryReady &&
      canLeaveRuntime &&
      !affinityInvalid(form.affinity) &&
      !bodySizeInvalid(extraValue(form, "max_body_size")) &&
      !recoveryInputError(recovery),
  );

  const goToStep = (nextIndex: number) => {
    if (apply.isPending) return;
    const clamped = Math.max(0, Math.min(WIZARD_STEPS.length - 1, nextIndex));
    if (clamped > 0 && !canLeaveBasics) {
      setSubmitted(true);
      return;
    }
    if (clamped > 1 && !canLeaveRuntime) {
      setSubmitted(true);
      setStepIndex(1);
      return;
    }
    setStepIndex(clamped);
    if (WIZARD_STEPS[clamped] === "review" && canCompose && !plan && !compose.isPending) {
      apply.reset();
      dryRun.reset();
      compose.mutate();
    }
  };

  const handleNext = () => {
    if (stepIndex === 0 || stepIndex === 1) setSubmitted(true);
    goToStep(stepIndex + 1);
  };

  const toggleYamlMode = (enabled: boolean) => {
    if (enabled) {
      setYamlDraft(form.edits);
      setYamlMode(true);
      return;
    }
    setYamlMode(false);
  };

  const applyYamlDraft = () => {
    const parsed = readYaml(yamlDraft);
    if (parsed.error) return;
    change({ edits: yamlDraft });
    setYamlMode(false);
  };

  const mergedValues = useMemo(
    () => effectiveWizardValues(v?.values, form.edits, { profile: profile.data?.profile, preset: form.preset }),
    [v?.values, form.edits, profile.data?.profile, form.preset],
  );
  const kvTier = kvCacheTierOf(mergedValues);
  const topology = topologyKindOf(v, preview.pd);
  const chartLabel = v ? `${v.chart.name} ${chart.resolved ?? v.chart.version}` : "";
  const overrideCount = overridePaths(form.edits)?.length ?? 0;

  const summaryRows = useMemo(
    () =>
      stepSummaryRows(step, {
        namespace: namespace || "default",
        modelName: entry.data?.model.displayName || modelName,
        variantId: keptVariant,
        engine: v?.engine ?? "",
        chartLabel,
        methodLabel: t(`deploy.fields.applyWithMethod.${method}`),
        topologyLabel: t(`wizard.topology.${topology}`),
        gpuSummary: v ? gpuShort(v.requires) : "",
        replicasLabel: form.scaler
          ? `${form.scalerMin || String(getValuePath(mergedValues, "scaler.minReplicas") ?? 1)} – ${form.scalerMax || String(getValuePath(mergedValues, "scaler.maxReplicas") ?? 1000)}`
          : form.replicaCount || String(getValuePath(mergedValues, "replicaCount") ?? 1),
        imageLabel: imageOf(v, entry.data?.imageRepository)?.site || imageOf(v, entry.data?.imageRepository)?.catalog || "",
        cacheEnabled: Boolean(cache && !cache.unsupported && form.cache),
        kvTier,
        kvHostBudget: (() => {
          const raw = getValuePath(
            mergedValues,
            (v?.engine ?? "").toLowerCase() === "vllm"
              ? "localKVOffload.mooncakeStore.globalSegmentSize"
              : kvTier === "shared"
                ? "storageKVOffload.hicache.size"
                : "localKVOffload.hicache.size",
          );
          if (raw !== undefined && raw !== null && String(raw) !== "") {
            return (v?.engine ?? "").toLowerCase() === "vllm" ? String(raw) : `${raw} GB`;
          }
          return (v?.engine ?? "").toLowerCase() === "vllm" ? "64GB" : t("wizard.cache.hostBudgetAutoShort");
        })(),
        kvStorageBackend: String(getValuePath(mergedValues, "storageKVOffload.storage_backend") ?? ""),
        scalerEnabled: form.scaler,
        sloEnabled: form.slo,
        ttftMs: String(getValuePath(mergedValues, "sloRequirement.extraSpec.ttftMs") ?? ""),
        tpotMs: String(getValuePath(mergedValues, "sloRequirement.extraSpec.tpotMs") ?? ""),
        routeEnabled: form.modelRoute,
        routePath: form.route ? `/${form.route}/` : release ? `/${release}/` : "",
        cartEnabled: form.cart,
        recoveryEnabled: recovery.enabled,
        hangWatcherEnabled: getValuePath(mergedValues, "hangWatcher.enabled") !== false,
        graceSeconds: String(getValuePath(mergedValues, "terminationGracePeriodSeconds") ?? 3600),
        overrideCount,
        onLabel: t("deploy.routeOptions.on"),
        offLabel: t("deploy.routeOptions.off"),
        unsetLabel: t("wizard.summary.unset"),
        kvTierLabels: {
          gpu: t("wizard.cache.tiers.gpu.label"),
          host: t("wizard.cache.tiers.host.label"),
          shared: t("wizard.cache.tiers.shared.label"),
        },
      }),
    [
      step,
      namespace,
      entry.data,
      modelName,
      keptVariant,
      v,
      chartLabel,
      method,
      topology,
      form,
      cache,
      kvTier,
      mergedValues,
      release,
      recovery.enabled,
      overrideCount,
      t,
    ],
  );

  const gpuOptions = productChoices(
    v?.requires.gpuProduct,
    pickableProducts(nodes.data?.nodes, v?.requires.vendor, gpuSpecs, form.gpuResource),
    form.gpuProducts,
  );
  const gpuResources =
    v?.requires.gpus && gpuSpecs ? vendorResources(gpuSpecs, v.requires.vendor) : undefined;
  const capacity = v?.requires.gpus
    ? {
        ...deployCapacity(v.requires, form, nodes.data?.nodes, gpuSpecs),
        refreshing: nodes.isFetching,
        onRefresh: () => void nodes.refetch(),
      }
    : undefined;
  const taints = clusterTaints(nodes.data?.nodes);
  const yamlInvalid = yamlMode && Boolean(readYaml(yamlDraft).error);
  const baseLoading = cluster.isPending || profile.isPending;
  const fillBody = !baseLoading && !yamlMode && step === "basics";

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} dirty={dirty && !applied} onDiscard={onClose}>
      <SheetContent
        side="right"
        size="full"
        data-mode={yamlMode ? "yaml" : "steps"}
        className="ms-wizard-sheet gap-0 p-0"
      >
        <TooltipProvider delay={100}>
        <header className="ms-wizard-header">
          <SheetTitle className="text-lg font-semibold">{t("wizard.title")}</SheetTitle>
          <SheetDescription className="sr-only">{t("wizard.description")}</SheetDescription>
          <div className="ms-wizard-header-actions">
            {onSwitchClassic && modelName && catalogName && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={apply.isPending}
                onClick={() => {
                  onClose();
                  onSwitchClassic({ kind: "deploy", model: modelName, catalog: catalogName, variant: keptVariant || undefined });
                }}
              >
                {t("wizard.switchClassic")}
              </Button>
            )}
            <div className="ms-wizard-yaml-pill">
              <span>{t("wizard.editYaml")}</span>
              <Switch
                aria-label={t("wizard.editYaml")}
                checked={yamlMode}
                disabled={!modelName || !v || compose.isPending || apply.isPending}
                onCheckedChange={toggleYamlMode}
              />
            </div>
          </div>
        </header>

          {(initialPinnedNode || initialLocalPath) && (
            <Alert className="mx-4 my-2 w-auto">
              <AlertDescription>
                {[initialPinnedNode && `已锁定节点 ${initialPinnedNode}`, initialLocalPath && `本地路径 ${form.localPath || "未设置"}`].filter(Boolean).join(" · ")}
              </AlertDescription>
            </Alert>
          )}

          {!yamlMode && (
            <nav aria-label={t("wizard.stepperLabel")} className="ms-wizard-stepper">
              {WIZARD_STEPS.map((id, idx) => {
                const stateAttr = idx < stepIndex ? "done" : idx === stepIndex ? "active" : "pending";
                const locked = (idx > 0 && !canLeaveBasics) || (idx > 1 && !canLeaveRuntime);
                return (
                  <div key={id} className="flex items-center gap-1">
                    {idx > 0 && <span className="ms-wizard-step-line" data-done={idx <= stepIndex} aria-hidden />}
                    <button
                      type="button"
                      className="ms-wizard-step"
                      data-state={stateAttr}
                      aria-current={idx === stepIndex ? "step" : undefined}
                      disabled={locked || apply.isPending}
                      onClick={() => goToStep(idx)}
                    >
                      <span className="ms-wizard-step-badge">
                        {idx < stepIndex ? <Check className="size-3.5" /> : idx + 1}
                      </span>
                      <span>{t(`wizard.steps.${id}`)}</span>
                    </button>
                  </div>
                );
              })}
            </nav>
          )}

          <div ref={bodyRef} data-fill={fillBody || undefined} className="ms-wizard-body">
            {readOnly && (
              <Alert variant="warning" className="mb-4">
                <TriangleAlert />
                <AlertDescription>{t("deploy.review.readOnly")}</AlertDescription>
              </Alert>
            )}
            {(cluster.error || catalog.error || entry.error || compose.error || apply.error) && (
              <Alert variant="destructive" className="mb-4">
                <TriangleAlert />
                <AlertDescription>
                  {(cluster.error ?? catalog.error ?? entry.error ?? compose.error ?? apply.error)?.message}
                </AlertDescription>
              </Alert>
            )}

            {baseLoading ? (
              <LoadingBlock className="bg-transparent" />
            ) : yamlMode ? (
              <WizardYamlWorkspace
                draft={yamlDraft}
                onDraftChange={setYamlDraft}
                source={readOnly ? undefined : valuesSource}
                engine={v?.engine ?? ""}
                chartLabel={chartLabel}
              />
            ) : step === "basics" ? (
              <div className="ms-wizard-grid-3">
                <div className="ms-wizard-col">
                  <WizardModelColumn
                    catalogs={catalogs}
                    catalogName={catalogName}
                    onCatalogChange={(next) => {
                      setPickedCatalog(next);
                      setPickedModel("");
                      setVariant("");
                      setVersion("");
                      setChartVersion("");
                      setPlan(null);
                    }}
                    catalogModels={catalogModels}
                    catalogLoading={catalog.isPending}
                    selectedModelName={modelName}
                    onSelectModel={selectModel}
                    disabled={compose.isPending}
                  />
                </div>
                <div className="ms-wizard-col">
                  <WizardRecipeColumn
                    variants={listedVariants}
                    selectedVariantId={keptVariant}
                    onSelectVariant={(next) => {
                      setVariant(next);
                      setVersion("");
                      setChartVersion("");
                      setPlan(null);
                    }}
                    nodes={nodes.data?.nodes}
                    gpuSpecs={gpuSpecs}
                    disabled={compose.isPending}
                  />
                </div>
                <div className="ms-wizard-col">
                  <WizardDetailColumn
                    catalogName={catalogName}
                    selectedModel={selectedModel}
                    entry={entry.data}
                    variant={v}
                    version={version}
                    latestVersion={latestVersion}
                    versions={versions}
                    onVersionChange={(next) => {
                      setVersion(next);
                      setChartVersion("");
                      setPlan(null);
                    }}
                    chartRange={chartRange}
                    chart={chart}
                    chartVersion={chartVersion}
                    onChartVersionChange={(next) => {
                      setChartVersion(next);
                      setPlan(null);
                    }}
                    nodes={nodes.data?.nodes}
                    gpuSpecs={gpuSpecs}
                    disabled={compose.isPending}
                  />
                </div>
              </div>
            ) : (
              <div className="ms-wizard-grid">
                <div className="ms-wizard-main">
                  {step === "runtime" && (
                    <WizardRuntimeStep
                      form={form}
                      onChange={change}
                      defaultId={defaultId}
                      submitted={submitted}
                      entry={entry.data}
                      inputs={inputs}
                      remember={canRemember ? remember : undefined}
                      onRemember={(key, on) => setRemember((r) => ({ ...r, [key]: on }))}
                      variant={v}
                      chartLabel={chartLabel}
                      cluster={cluster.data}
                      nodes={nodes.data?.nodes}
                      gpuSpecs={gpuSpecs}
                      gpuOptions={gpuOptions}
                      gpuResources={gpuResources}
                      capacity={capacity}
                      pd={preview.pd}
                      slots={preview.slots}
                      defaultImage={imageOf(v, entry.data?.imageRepository)}
                      cache={cache}
                      presets={profile.data?.profile?.presets}
                      taints={taints}
                      llm={llm}
                      llmsvcBlock={block}
                      method={method}
                      onMethodChange={setPickedMethod}
                      disabled={compose.isPending}
                    />
                  )}
                  {step === "cache" && (
                    <WizardCacheStep
                      form={form}
                      onChange={change}
                      variant={v}
                      profile={profile.data?.profile}
                      pd={preview.pd}
                      disabled={compose.isPending}
                    />
                  )}
                  {step === "scale" && (
                    <WizardScaleStep form={form} onChange={change} variant={v} profile={profile.data?.profile} pd={preview.pd} disabled={compose.isPending} />
                  )}
                  {step === "operations" && (
                    <WizardOperationsStep
                      form={form}
                      onChange={change}
                      variant={v}
                      profile={profile.data?.profile}
                      defaultId={defaultId}
                      routeEntrypointMissing={routeEntrypointMissing}
                      recovery={recovery}
                      onRecoveryChange={changeRecovery}
                      disabled={compose.isPending}
                    />
                  )}
                  {step === "review" && (
                    <div className="flex flex-col gap-4">
                      <SectionCard
                        title={t("wizard.preflight.title")}
                        actions={
                          <Badge variant={preflightBlockers ? "warning" : "info"}>
                            {preflightBlockers
                              ? t("wizard.preflight.blocked", { n: preflightBlockers })
                              : t("wizard.preflight.passed")}
                          </Badge>
                        }
                      >
                        <div className="divide-y">
                          {preflight.map((item) => (
                            <div key={item.key} className="flex items-start justify-between gap-3 py-2.5">
                              <div className="min-w-0">
                                <p className="text-sm font-medium">{t(item.labelKey)}</p>
                                <p className="text-xs text-muted-foreground">{item.detail}</p>
                              </div>
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                onClick={() => goToStep(WIZARD_STEPS.indexOf(item.step))}
                              >
                                {item.ok ? t("wizard.preflight.ok") : t("wizard.preflight.fix")}
                              </Button>
                            </div>
                          ))}
                        </div>
                      </SectionCard>

                      {compose.isPending ? (
                        <LoadingBlock className="bg-transparent" />
                      ) : plan ? (
                        <Review
                          upgrade={false}
                          plan={plan}
                          diff={diff}
                          diffing={dryRun.isPending}
                          diffError={dryRun.error?.message}
                          state={state}
                          note={note}
                          onNote={setNote}
                          force={force}
                          onForce={setForce}
                          method={method}
                          siteSaves={saves}
                        />
                      ) : (
                        <SectionCard title={t("deploy.review.diff")}>
                          <div className="flex items-center justify-between gap-3">
                            <p className="text-sm text-muted-foreground">{t("wizard.review.notComposed")}</p>
                            <Button type="button" variant="outline" size="sm" disabled={!canCompose} onClick={() => compose.mutate()}>
                              {t("deploy.review.compose")}
                            </Button>
                          </div>
                        </SectionCard>
                      )}
                    </div>
                  )}
                </div>

                <aside className="ms-wizard-aside">
                  <SectionCard
                    title={
                      step === "review"
                        ? t("wizard.summary.deployTitle")
                        : t("wizard.summary.stepTitle", { step: t(`wizard.steps.${step}`) })
                    }
                  >
                    <dl className="flex flex-col gap-2.5 text-xs">
                      {summaryRows.map((row) => (
                        <div key={row.key} className="flex items-baseline justify-between gap-3 border-b pb-2 last:border-b-0 last:pb-0">
                          <dt className="text-muted-foreground">{t(row.labelKey)}</dt>
                          <dd className="max-w-[170px] truncate text-right font-medium text-foreground" title={row.value}>
                            {row.value}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </SectionCard>
                </aside>
              </div>
            )}
          </div>

          <footer className="ms-wizard-footer">
            {yamlMode ? (
              <>
                <Button type="button" variant="outline" onClick={() => setYamlMode(false)}>
                  {t("common:actions.cancel")}
                </Button>
                <Button type="button" disabled={yamlInvalid} onClick={applyYamlDraft}>
                  {t("wizard.yaml.apply")}
                </Button>
              </>
            ) : (
              <>
                <SheetCancelButton disabled={apply.isPending}>
                  {t("common:actions.cancel")}
                </SheetCancelButton>
                <div className="ms-wizard-footer-group">
                  {stepIndex > 0 && (
                    <Button
                      type="button"
                      variant="outline"
                      disabled={compose.isPending || apply.isPending}
                      onClick={() => goToStep(stepIndex - 1)}
                    >
                      <ChevronLeft className="size-4" />
                      {t("wizard.prev")}
                    </Button>
                  )}
                  {stepIndex < WIZARD_STEPS.length - 1 ? (
                    <Button
                      type="button"
                      disabled={(stepIndex === 0 && !canLeaveBasics) || compose.isPending}
                      onClick={handleNext}
                    >
                      {t("wizard.next")}
                      <ChevronRight className="size-4" />
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      disabled={!plan || !state.canApply || apply.isPending || compose.isPending || readOnly}
                      onClick={() => apply.mutate()}
                    >
                      {apply.isPending ? t("deploy.review.busy") : t("wizard.submit")}
                    </Button>
                  )}
                </div>
              </>
            )}
          </footer>
        </TooltipProvider>
      </SheetContent>
    </Sheet>
  );
}
