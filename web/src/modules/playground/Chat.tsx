import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { Button, Card, CardContent, CardHeader, CardTitle, Label, PageBanner } from "@modelsphere/ui";
import { Eraser, FlaskConical } from "lucide-react";
import { useManagedAccess } from "./managedAccess";
import { buildPayload, type InferenceCredential } from "@/modules/playground/api";
import { AuthKeySelect, ManagedKeySelect } from "@/modules/playground/components/AuthKeySelect";
import { Composer } from "@/modules/playground/components/Composer";
import { ModelSelect, NoModels, useModels } from "@/modules/playground/components/ModelSelect";
import { ParamsPanel } from "@/modules/playground/components/ParamsPanel";
import { Transcript } from "@/modules/playground/components/Transcript";
import { ViewCode } from "@/modules/playground/components/ViewCode";
import { tNodes, useAuth } from "@/shell";
import { useT } from "@/modules/playground/i18n";
import { DEFAULT_FORM, toChatParams, type ParamsForm } from "@/modules/playground/params";
import { findPreferredTarget, targetLabel } from "@/modules/playground/targets";
import { historyOf, modelsHint, useChat } from "@/modules/playground/useChat";

export function Chat() {
  const { me } = useAuth();
  return <ChatPage key={JSON.stringify([me?.uid ?? me?.name, me?.managedInference])} managed={Boolean(me?.managedInference)} />;
}

function ChatPage({ managed }: { managed: boolean }) {
  const t = useT();
  const [searchParams] = useSearchParams();
  const requestedModel = searchParams.get("model")?.trim() ?? "";
  const requestedRoute = managed ? "" : searchParams.get("route")?.trim() ?? "";
  const [model, setModel] = useState("");
  const [credential, setCredential] = useState<{ key?: InferenceCredential; revision: number }>({ revision: 0 });
  const { me } = useAuth();
  const models = useModels(managed ? "fleets" : false, credential.key, credential.revision);
  const visibleModels = models.isSuccess ? models.data : undefined;
  const [form, setForm] = useState<ParamsForm>(DEFAULT_FORM);
  const appliedQueryRef = useRef<string | null>(null);
  // model is the selected target id; target is that service/deployment while it
  // is still listed and ready.
  const target = credential.key === "" ? undefined : visibleModels?.find((m) => m.id === model && m.ready);
  const access = useManagedAccess(managed ? me?.uid : undefined, managed ? target : undefined);
  const activeKey = managed ? access.credential : credential.key;
  const callable = target && (!managed || activeKey) ? target : undefined;
  const route = managed ? undefined : target?.route;
  const params = useMemo(
    () => toChatParams(callable?.model ?? "", form, route),
    [callable?.model, form, route],
  );
  const chat = useChat(params, activeKey);
  const changeCredential = (key: InferenceCredential | undefined) => {
    if (key === credential.key) return;
    setCredential((previous) => ({ key, revision: previous.revision + 1 }));
    setModel("");
    appliedQueryRef.current = null;
    chat.stop();
  };

  useEffect(() => {
    if (!visibleModels?.length) return;
    const queryKey = `${requestedModel}|${requestedRoute}`;
    const hasQuery = Boolean(requestedModel || requestedRoute);

    if (!hasQuery) {
      appliedQueryRef.current = null;
    } else if (appliedQueryRef.current !== queryKey) {
      appliedQueryRef.current = queryKey;
      const preferred = findPreferredTarget(visibleModels, requestedModel, requestedRoute);
      if (preferred) {
        setModel(preferred.id);
        return;
      }
    }

    if (!model || !visibleModels.some((m) => m.id === model && m.ready)) {
      const first = visibleModels.find((m) => m.ready)?.id;
      if (first) setModel(first);
    }
  }, [visibleModels, managed, model, requestedModel, requestedRoute]);

  const requestedMissing =
    Boolean(requestedModel || requestedRoute) &&
    visibleModels &&
    visibleModels.some((m) => m.ready) &&
    !findPreferredTarget(visibleModels, requestedModel, requestedRoute);

  const payload = () => buildPayload(historyOf(chat.turns), params);

  return (
    <div className="flex h-full flex-col">
      <PageBanner
        title={t("chat.title")}
        icon={<FlaskConical className="size-5" />}
        actions={
          <div className="flex items-center gap-2">
            <ViewCode payload={payload} disabled={!callable} />
            <Button variant="outline" onClick={chat.clear} disabled={!chat.turns.length}>
              <Eraser data-icon="inline-start" />
              {t("chat.newChat")}
            </Button>
          </div>
        }
      />

      <div className="min-h-0 flex-1 overflow-auto bg-surface-page p-4">
        <div className="grid h-full min-h-[540px] gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
          <Card className="flex min-h-0 flex-col gap-0 overflow-hidden py-0">
            <CardHeader className="shrink-0 border-b border-border py-3.5">
              <CardTitle className="text-base">{t("chat.params")}</CardTitle>
            </CardHeader>
            <CardContent className="min-h-0 flex-1 space-y-4 overflow-y-auto py-4">
              {!managed && <div className="space-y-2">
                <Label htmlFor="pg-auth-key">{t("auth.label")}</Label>
                <AuthKeySelect id="pg-auth-key" onChange={changeCredential} />
              </div>}
              <div className="space-y-2">
                <Label htmlFor="pg-model">{t("chat.model")}</Label>
                <ModelSelect id="pg-model" value={target?.id ?? ""} onChange={(next) => { if (managed && next !== model) chat.clear(); setModel(next); }} list={visibleModels ?? []} loading={models.isLoading} />
                {models.error ? (
                  <p className="text-xs text-destructive">{modelsHint(t, models.error)}</p>
                ) : visibleModels && !visibleModels.some((m) => m.ready) ? (
                  managed ? (
                    <p className="text-xs text-muted-foreground">{t(visibleModels.length ? "modelSelect.noneReady" : "modelSelect.none")}</p>
                  ) : credential.key !== undefined ? (
                    <p className="text-xs text-muted-foreground">{t("modelSelect.noneForCredential")}</p>
                  ) : (
                    <NoModels list={visibleModels} />
                  )
                ) : (
                  <>
                    {requestedMissing ? (
                      <p className="text-xs text-amber-600 dark:text-amber-400">
                        {t("modelSelect.requestedNotReady", { model: requestedModel || requestedRoute })}
                      </p>
                    ) : null}
                    {!managed && credential.key === undefined ? <p className="text-xs text-muted-foreground">{t("chat.modelsSource")}</p> : null}
                  </>
                )}
              </div>
              {managed && <div className="space-y-2">
                <Label htmlFor="pg-auth-key">{t("auth.label")}</Label>
                <ManagedKeySelect id="pg-auth-key" state={access} disabled={!target} onChange={chat.clear} />
              </div>}
              <ParamsPanel form={form} onChange={setForm} idPrefix="pg" />
              <p className="text-xs text-muted-foreground">{t("chat.sessionHint")}</p>
            </CardContent>
          </Card>

          <Card className="flex min-h-0 flex-col gap-0 overflow-hidden py-0">
            <CardHeader className="shrink-0 border-b border-border py-3.5">
              <CardTitle className="text-base">
                {t("chat.transcript")}
                <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">{chat.sessionId.slice(0, 8)}</span>
              </CardTitle>
            </CardHeader>
            <Transcript
              chat={chat}
              className="flex-1"
              empty={
                <div className="flex h-full flex-col items-center justify-center gap-2 py-16 text-center">
                  <FlaskConical className="h-8 w-8 text-muted-foreground" />
                  <p className="text-sm text-muted-foreground">
                    {managed && target && !callable ? t("auth.choose") : target ? tNodes(t, "chat.emptyWithModel", { model: <span className="font-mono text-foreground">{targetLabel(target)}</span> }) : t("chat.emptyTitle")}
                  </p>
                  <p className="max-w-md text-xs text-muted-foreground">{t(managed ? "chat.managedHint" : "chat.emptyHint")}</p>
                </div>
              }
            />
            <Composer
              disabled={!callable}
              streaming={chat.streaming}
              pendingUser={chat.turns.at(-1)?.role === "user"}
              onSend={chat.send}
              onAdd={chat.add}
              onStop={chat.stop}
              status={chat.streaming ? t("chat.generating") : t("chat.messages", { n: chat.turns.length })}
            />
          </Card>
        </div>
      </div>
    </div>
  );
}
