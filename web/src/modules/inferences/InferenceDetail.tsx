import { useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { DetailLoadState, DetailHeader, PanelTabs, SectionCard, Tabs, TabsContent } from "@modelsphere/ui";
import { useModulePath } from "@/shell";
import { api, ApiError } from "@swiss/lib/api";
import { isUninstalling } from "@swiss/lib/phase";
import { pollOptions, usePollingPaused } from "@swiss/lib/polling";
import { useReleaseObjects } from "@swiss/components/ReleaseObjects";
import { ReleaseObjects } from "@swiss/components/ReleaseObjects";
import { Endpoint } from "@swiss/components/Endpoint";
import { Provenance } from "@swiss/components/Provenance";
import { useT } from "@/modules/inferences/i18n";
import { modelLine, parseTab, releaseState, sloBlocked, visibleTabs, type Tab } from "@/modules/inferences/lib";
import { evaluateResourceAction } from "@/extensions/registry";
import { extractServicePolicy, useResourceExtensionData } from "@/extensions/queries";
import { ResourceExtensionSurface } from "@/extensions/surface";
import { serviceRelationship } from "./service-relationship";
import { ServiceRelationshipBadge } from "@/modules/inferences/components/ServiceOwnership";
import { statusOf } from "@/modules/inferences/components/StatusDot";
import { DeploySheet } from "@/modules/inferences/components/DeploySheet";
import { UninstallDialog } from "@/modules/inferences/components/UninstallDialog";
import { SLOSheet } from "@/modules/inferences/components/SLOSheet";
import { Overview } from "@/modules/inferences/tabs/Overview";
import { Instances } from "@/modules/inferences/tabs/Instances";
import { Versions } from "@/modules/inferences/tabs/Versions";
import { Runs } from "@/modules/inferences/tabs/Runs";
import { Logs } from "@/modules/inferences/tabs/Logs";
import { Events } from "@/modules/inferences/tabs/Events";

export function InferenceDetail() {
  const t = useT();
  const p = useModulePath();
  const navigate = useNavigate();
  const location = useLocation();
  const { release = "" } = useParams();
  const [search, setSearch] = useSearchParams();
  const namespace = search.get("namespace") ?? "";
  const [uninstalling, setUninstalling] = useState(false);
  const [upgrading, setUpgrading] = useState(false);
  const [editingSLO, setEditingSLO] = useState(false);
  // Set by the deploy sheet after a first install with SLO on.
  const [sloSetup, setSloSetup] = useState(() => (location.state as { sloSetup?: boolean } | null)?.sloSetup === true);
  const paused = usePollingPaused();
  const poll = !upgrading && !paused;

  // Query keys match swiss's pages, so the two views share one cache.
  // Polling pauses while the upgrade sheet covers the page.
  const status = useQuery({
    queryKey: ["status", namespace, release],
    queryFn: () => api.status(namespace, release),
    ...pollOptions(poll, 15_000),
    enabled: !!namespace,
  });
  // A release swiss did not deploy has no plan beside it: untracked, not an error.
  const plan = useQuery({
    queryKey: ["releasePlan", namespace, release],
    queryFn: () => api.releasePlan(namespace, release),
    retry: false,
    enabled: !!namespace,
  });
  const cluster = useQuery({ queryKey: ["cluster"], queryFn: api.cluster });
  const objects = useReleaseObjects(namespace, release, poll);
  const revisions = useQuery({
    queryKey: ["revisions", namespace, release],
    queryFn: () => api.revisions(namespace, release),
    enabled: !!namespace,
  });

  const s = status.data;
  const resourceKey = `${namespace}/${release}`;
  const extensionData = useResourceExtensionData("inference-service", s ? [{ resourceKey, resource: s }] : []);
  const loadedData = extensionData.get(resourceKey);
  const policy = extractServicePolicy(loadedData);
  const visible = visibleTabs({ plan: !!plan.data });
  const tab = parseTab(search.get("tab"), visible);
  const setTab = (next: Tab, pod?: string) =>
    setSearch(
      (q) => {
        if (next === "overview") q.delete("tab");
        else q.set("tab", next);
        if (pod) q.set("pod", pod);
        else q.delete("pod");
        return q;
      },
      { replace: true, state: location.state },
    );

  const back = () => location.state?.fromList ? navigate(-1) : navigate(p(""));
  if (!namespace || !s || status.error) {
    const forbidden = status.error instanceof ApiError && status.error.status === 403;
    return <DetailLoadState title={release} backLabel={t("detail.back")} onBack={back}
      tabs={visible.map((key) => ({ value: key, label: t(`tabs.${key}`) }))}
      tab={tab} onTabChange={(value) => setTab(value as Tab)}
      situation={!namespace ? "unavailable" : forbidden ? "forbidden" : status.isPending ? undefined : "error"}
      message={forbidden ? undefined : t(namespace ? "loadState.instance" : "loadState.namespace")}
      onRetry={namespace && !forbidden ? () => void status.refetch() : undefined} />;
  }

  const readOnly = cluster.data ? !cluster.data.allowDeploy : false;
  const removing = isUninstalling(s);
  const { owned, referenced, assignmentLocked, adaptiveOnly, uninstallLocked } = serviceRelationship(s, { mutable: policy?.mutable });
  const actionBlocked = (action: string) => evaluateResourceAction("inference-service", resourceKey, s, action, loadedData);
  const writeUnavailable = readOnly ? t("disabled.readOnly") : removing ? t("disabled.uninstalling") : false;
  const baseWriteBlocked = owned ? t("disabled.serviceManaged") : assignmentLocked ? t("disabled.serviceAssigned") : writeUnavailable;
  const blockedWrite = actionBlocked("uninstall") || (uninstallLocked ? t("disabled.serviceAssigned") : baseWriteBlocked);
  const upgradeBlocked = actionBlocked("upgrade") || (adaptiveOnly ? writeUnavailable : baseWriteBlocked);
  const sloLocked = owned || (referenced && !s.assignedTo?.verified);
  const sloViewOnly = !!policy?.slo?.inherited && !!policy.slo.config && !sloLocked;
  const sloWriteBlocked =
    (sloLocked ? (owned ? t("disabled.serviceManaged") : t("disabled.serviceAssigned")) : false) ||
    actionBlocked("slo") ||
    writeUnavailable;
  const sloButtonBlocked = sloViewOnly ? false : sloWriteBlocked;
  const external = s.external;
  const untracked = !plan.data && plan.isError;
  const source = plan.data?.source;
  const model = modelLine(source ?? {}) || s.model;
  const pods = s.pods.map((p) => p.name);
  const blocked = policy?.slo?.inherited ? (s.planStatus?.phase !== "applied" ? "pending" : undefined) : sloBlocked(s, plan.data);
  const sloOpen = !sloLocked && !removing && (editingSLO || (sloSetup && blocked !== "off" && s.planStatus?.phase !== "failed"));
  const closeSLO = () => {
    setEditingSLO(false);
    if (!sloSetup) return;
    setSloSetup(false);
    navigate(location, { replace: true, state: null });
  };
  const counts: Partial<Record<Tab, number>> = { instances: s.pods.length, versions: revisions.data?.revisions.length };

  return (
    <Page>
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="flex-col gap-4">
        <DetailHeader
          onBack={back}
          backLabel={t("detail.back")}
          title={release}
          status={statusOf(releaseState(s), t, s.total > 0 ? `${s.ready}/${s.total}` : undefined)}
          notice={untracked ? { tone: "warning", title: t("detail.untracked") } : s.editedInPlace ? { tone: "info", title: t("detail.editedInPlace") } : undefined}
          actions={[
            { key: "check", label: t("actions.check"), onClick: () => setTab("check") },
            {
              key: "slo",
              label: t("actions.slo"),
              disabled: sloButtonBlocked || (external ? t("disabled.external") : blocked === "off" ? t("disabled.sloOff") : blocked === "pending" ? t("disabled.sloPending") : false),
              onClick: () => setEditingSLO(true),
            },
            {
              key: "upgrade",
              label: t("actions.upgrade"),
              disabled: upgradeBlocked || (external ? t("disabled.external") : !plan.data ? t("disabled.untracked") : false),
              onClick: () => setUpgrading(true),
            },
            {
              key: "uninstall",
              label: t("actions.uninstall"),
              danger: true,
              disabled: blockedWrite || !s.exists,
              onClick: () => setUninstalling(true),
            },
          ]}
          meta={[
            { label: t("detail.fields.namespace"), value: namespace },
            { label: t("detail.fields.model"), value: <span title={model}>{model || "-"}</span> },
            { label: t("detail.fields.chart"), value: plan.data ? `${plan.data.chart.name}-${plan.data.chart.version}` : "-" },
            { label: t("detail.fields.instances"), value: `${s.ready}/${s.total}` },
          ]}
          metaColumns={4}
        />
        <ResourceExtensionSurface
          resourceType="inference-service"
          resourceKey={resourceKey}
          resource={s}
          placement="resource.header"
          fallback={<ServiceRelationshipBadge service={s} />}
        />
        <PanelTabs items={visible.map((key) => ({ value: key, label: t(`tabs.${key}`), count: counts[key] }))} />

        <TabsContent value="overview">
          <Overview namespace={namespace} release={release} status={s} plan={plan.data} objects={objects.data?.objects} objectsUnreadable={objects.isError} onAllRuns={() => setTab("runs")} onAllEvents={() => setTab("events")} onViewInstances={() => setTab("instances")} />
        </TabsContent>
        <TabsContent value="instances">
          <Instances status={s} onLogs={(pod) => setTab("logs", pod)} />
        </TabsContent>
        <TabsContent value="logs">
          <Logs key={search.get("pod") ?? ""} namespace={namespace} release={release} statusPods={pods} initialPod={search.get("pod") ?? undefined} />
        </TabsContent>
        <TabsContent value="events">
          <Events namespace={namespace} release={release} pods={pods} />
        </TabsContent>
        <TabsContent value="resources">
          <ReleaseObjects namespace={namespace} release={release} />
        </TabsContent>
        <TabsContent value="check">
          <Endpoint namespace={namespace} release={release} status={s} access={false} />
        </TabsContent>
        <TabsContent value="versions">
          <Versions
            namespace={namespace}
            release={release}
            rollbackBlocked={
              actionBlocked("rollback") ||
              (referenced ? t("disabled.serviceAssigned") : baseWriteBlocked) ||
              (!plan.data ? t("disabled.untracked") : false)
            }
          />
        </TabsContent>
        <TabsContent value="runs">
          <Runs namespace={namespace} release={release} />
        </TabsContent>
        {plan.data && (
          <TabsContent value="plan">
            <SectionCard title={t("plan.title")} summary={t("plan.description")}>
              <Provenance plan={plan.data} />
            </SectionCard>
          </TabsContent>
        )}
      </Tabs>

      <SLOSheet
        target={sloOpen ? { namespace, release } : null}
        canEdit={!sloWriteBlocked && !external && policy?.slo?.canEdit !== false && !policy?.slo?.inherited}
        sloPolicy={policy?.slo}
        setup={sloSetup}
        waiting={blocked === "pending"}
        onClose={closeSLO}
      />
      <DeploySheet target={upgrading && !upgradeBlocked && !removing ? { kind: "upgrade", namespace, release } : null} onClose={() => setUpgrading(false)} />
      <UninstallDialog
        target={uninstalling && !blockedWrite && !removing ? { namespace, release } : null}
        onClose={() => setUninstalling(false)}
        onDone={() => navigate(p(""))}
      />
    </Page>
  );
}

function Page({ children }: { children: React.ReactNode }) {
  return (
    <div className="h-full overflow-auto bg-surface-page">
      <div className="flex min-h-full flex-col gap-4 p-4">{children}</div>
    </div>
  );
}
