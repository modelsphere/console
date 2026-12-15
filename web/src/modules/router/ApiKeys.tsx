import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  ConfirmDialog,
  DataSelect,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  LoadingBlock,
  LoadingOverlay,
  PageBanner,
  ResourceTable,
  Textarea,
  type ResourceColumn,
  type ResourceRowAction,
} from "@modelsphere/ui";
import { KeyRound, LoaderCircle, TriangleAlert } from "lucide-react";
import { ApiError, CopyButton, formatDateTime, tNodes, useAuth } from "@/shell";
import { api, type ApiKey, type FleetOption } from "@/modules/router/api";
import { useT } from "@/modules/router/i18n";

const EXPIRY_OPTIONS = [
  { days: 7, labelKey: "apiKeys.form.expiryOptions.days7" },
  { days: 30, labelKey: "apiKeys.form.expiryOptions.month1" },
  { days: 180, labelKey: "apiKeys.form.expiryOptions.months6" },
  { days: 0, labelKey: "apiKeys.form.expiryOptions.never" },
];

export function ApiKeys() {
  const { me } = useAuth();
  const self = me?.selfAPIKeys === true;
  const t = useT();
  if (self && !me?.uid) {
    return <p className="p-4">{t("apiKeys.signInAgain")}</p>;
  }
  const account = self ? me?.uid : me?.name;
  return <KeyManagement key={`${account}/${self}`} self={self} account={account} />;
}

function KeyManagement({ self, account }: { self: boolean; account?: string }) {
  const t = useT();
  const qc = useQueryClient();
  const keysQuery = ["router", "apikeys", self, account] as const;
  const { data, isFetching, error, refetch } = useQuery({
    queryKey: keysQuery, queryFn: () => api.listKeys(self),
    refetchInterval: (query) => self && query.state.data?.items.some((k) => k.state === "creating") ? 5000 : false,
  });
  const [editor, setEditor] = useState<ApiKey | "create" | null>(null);
  const [viewingScope, setViewingScope] = useState<ApiKey | null>(null);
  const [search, setSearch] = useState("");
  const [deleting, setDeleting] = useState<ApiKey | null>(null);

  async function refreshKeys(updated?: ApiKey) {
    if (updated) {
      await qc.cancelQueries({ queryKey: keysQuery, exact: true });
      qc.setQueryData<{ items: ApiKey[] }>(keysQuery, (current) => current && {
        ...current,
        items: current.items.map((key) => key.id !== updated.id || (key.revision ?? 0) > (updated.revision ?? 0) ? key : updated),
      });
    }
    void qc.invalidateQueries({ queryKey: keysQuery, exact: true });
  }

  const del = useMutation({
    mutationFn: (id: string) => api.deleteKey(id, self),
    onSettled: () => qc.invalidateQueries({ queryKey: keysQuery }),
  });

  const query = search.trim().toLowerCase();
  const rows = (data?.items ?? []).filter((k) => !query || k.name.toLowerCase().includes(query));

  const columns: ResourceColumn<ApiKey>[] = [
    {
      key: "name",
      title: t("apiKeys.table.name"),
      hideable: false,
      render: (k) => (
        <div className="min-w-0">
          <div className="truncate font-medium">{k.name}</div>
          {k.state === "creating" && <Badge variant="outline">{t("apiKeys.provisioning")}</Badge>}
          {k.description && <div className="truncate text-xs text-muted-foreground" title={k.description}>{k.description}</div>}
        </div>
      ),
    },
    { key: "maskedValue", title: t("apiKeys.table.key"), width: 240, render: (k) => <span className="font-mono text-sm">{k.maskedValue}</span> },
    {
      key: "expiresAt",
      title: t("apiKeys.table.expiresAt"),
      width: 236,
      render: (k) => (
        <div className="flex items-center gap-2 whitespace-nowrap">
          <span>{k.expiresAt ? formatDateTime(k.expiresAt) : t("apiKeys.neverExpires")}</span>
          {k.expired && <Badge variant="destructive">{t("apiKeys.expired")}</Badge>}
        </div>
      ),
    },
    { key: "createdAt", title: t("apiKeys.table.createdAt"), width: 170, render: (k) => formatDateTime(k.createdAt) },
  ];
  if (!self) columns.splice(columns.length - 1, 0, { key: "createdBy", title: t("apiKeys.table.createdBy"), width: 108 });

  const rowActions: ResourceRowAction<ApiKey>[] = [
    { key: "view-scope", label: t("apiKeys.viewScope"), onClick: setViewingScope },
    { key: "delete", label: t("common:actions.delete"), danger: true, onClick: setDeleting },
  ];
  if (self) rowActions.splice(1, 0, { key: "edit", label: t("apiKeys.edit"), onClick: setEditor });
  const createButton = <Button onClick={() => setEditor("create")}>{t("apiKeys.create")}</Button>;

  return (
    <div className="flex h-full flex-col">
      <PageBanner title={t(self ? "apiKeys.selfTitle" : "apiKeys.title")} icon={<KeyRound className="size-5" />} />
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-4">
        <ResourceTable<ApiKey>
          height="fill"
          toolbarLayout="inline"
          data={rows}
          loading={!data && isFetching}
          error={error}
          onRetry={() => void refetch()}
          rowKey="id"
          columns={columns}
          showRefresh
          onRefresh={() => qc.invalidateQueries({ queryKey: keysQuery })}
          rowActions={(k) => self && (k.expired || !k.revision) ? rowActions.filter((a) => a.key !== "edit") : rowActions}
          toolbarLeft={createButton}
          filters={
            <div className="w-52 shrink-0">
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("apiKeys.search")} className="w-full" />
            </div>
          }
          activeFilters={query ? [{ key: "search", label: t("apiKeys.table.name"), display: search.trim() }] : []}
          onRemoveFilter={() => setSearch("")}
          emptyTitle={t("apiKeys.empty")}
          emptyAction={createButton}
        />
      </div>
      {viewingScope && <ScopeDialog apiKey={viewingScope} self={self} account={account} onClose={() => setViewingScope(null)} />}
      {editor && (
        <KeyDialog
          self={self}
          account={account}
          editing={editor === "create" ? undefined : editor}
          onChanged={refreshKeys}
          onClose={() => setEditor(null)}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => {
          if (o) return;
          setDeleting(null);
          del.reset();
        }}
        title={t("apiKeys.delete.title")}
        description={deleting ? t("apiKeys.delete.confirm", { name: deleting.name }) : undefined}
        action={t("common:actions.delete")}
        tone="destructive"
        items={deleting ? [deleting.name] : []}
        error={del.error?.message}
        loading={del.isPending}
        onConfirm={async () => {
          if (deleting) await del.mutateAsync(deleting.id);
        }}
      />
    </div>
  );
}

function ScopeDialog({ apiKey, self, account, onClose }: { apiKey: ApiKey; self: boolean; account?: string; onClose: () => void }) {
  const t = useT();
  const scope = useQuery({
    queryKey: ["router", "apikey-scope", account, apiKey.id],
    queryFn: () => api.getKey(apiKey.id),
    enabled: self,
    refetchOnMount: "always",
    retry: false,
  });
  const current = self ? scope.data : apiKey;
  return <Dialog open onOpenChange={(open) => !open && onClose()}>
    <DialogContent className="sm:max-w-xl [&>*]:min-w-0">
      <DialogHeader>
        <DialogTitle>{t("apiKeys.viewScope")}</DialogTitle>
        <DialogDescription>{apiKey.name} · {apiKey.maskedValue}</DialogDescription>
      </DialogHeader>
      <div className="h-72 max-h-[calc(100dvh-12rem)] overflow-y-auto" aria-busy={self && scope.isFetching}>
        {self && scope.isFetching ? <LoadingBlock className="bg-transparent" /> : self && scope.isError ? (
          <div className="space-y-3">
            <Alert variant="destructive"><AlertDescription>{scope.error.message}</AlertDescription></Alert>
            <Button variant="outline" onClick={() => void scope.refetch()}>{t("common:actions.refresh")}</Button>
          </div>
        ) : current ? <div className="space-y-3">
          {current.expired && <Alert variant="warning"><AlertDescription>{t("apiKeys.scopeExpired")}</AlertDescription></Alert>}
          {self ? current.state === "creating" ? <p className="text-sm text-muted-foreground">{t("apiKeys.provisioning")}</p> : current.fleets?.length ? (
            <ul className="space-y-2">
              {current.fleets.map((fleet) => <li key={fleet.fleetUID} className="rounded-md border p-3">
                <div className="min-w-0">
                  <p className="break-all font-mono text-sm">{fleet.defaultName}</p>
                  <p className="break-all text-xs text-muted-foreground">{fleet.namespace}/{fleet.fleetName}</p>
                </div>
              </li>)}
            </ul>
          ) : <p className="text-sm text-muted-foreground">{t("apiKeys.emptyScope")}</p> : current.models?.length ? (
            <ul className="space-y-2">
              {current.models.map((model) => <li key={model} className="break-all rounded-md border p-3 font-mono text-sm">{model}</li>)}
            </ul>
          ) : <p className="text-sm">{t("apiKeys.allModels")}</p>}
        </div> : null}
      </div>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>{t("common:actions.close")}</DialogClose>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

type Created = ApiKey & { value?: string };

type KeyDialogProps = { self: boolean; account?: string; editing?: ApiKey; onChanged: (updated?: ApiKey) => void | Promise<void>; onClose: () => void };

function KeyDialog({ onClose, onChanged, ...form }: KeyDialogProps) {
  const [created, setCreated] = useState<Created | null>(null);
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()} disablePointerDismissal={saving || created !== null}>
      <DialogContent className="sm:max-w-xl [&>*]:min-w-0">
        {created ? (
          <CreatedKey apiKey={created} onDone={onClose} showUsage={!form.self} />
        ) : (
          <KeyForm {...form} onClose={onClose} onChanged={onChanged} onCreated={setCreated} onSaving={setSaving} />
        )}
      </DialogContent>
    </Dialog>
  );
}

type KeyFormProps = KeyDialogProps & { onCreated: (k: Created) => void; onSaving: (saving: boolean) => void };

function KeyForm({ self, account, editing: initial, onCreated, onChanged, onClose, onSaving }: KeyFormProps) {
  const t = useT();
  const [editing, setEditing] = useState(initial);
  const [conflict, setConflict] = useState(false);
  const options = useQuery({
    queryKey: ["router", self ? "fleet-options" : "models", account],
    queryFn: async (): Promise<FleetOption[]> => self ? api.scopeOptions() : (await api.models()).map(({ id }) =>
      ({ fleetUID: id, defaultName: id, namespace: "", fleetName: "" })),
    refetchOnMount: self ? "always" : true,
    retry: false,
  });
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [expiresInDays, setExpiresInDays] = useState(30);
  const [legacySelected, setLegacySelected] = useState(false);
  const [picked, setPicked] = useState(new Set(editing?.fleetUIDs));
  const issue = useRef<{ input: string; id: string } | null>(null);
  const [err, setErr] = useState("");
  const modelList = options.data ?? [];
  const available = new Set(modelList.map(({ fleetUID }) => fleetUID));
  const unavailable = options.isSuccess ? [...picked].filter((uid) => !available.has(uid)) : [];
  const selectedCount = picked.size - unavailable.length;
  const save = useMutation({
    mutationFn: async () => {
      const fleetUIDs = [...picked].sort();
      if (editing) {
        if (editing.revision === undefined) return;
        const updated = await api.updateKey(editing.id, editing.revision, fleetUIDs);
        await onChanged(updated);
        onClose();
        return;
      } else {
        const input = { name: name.trim(), description: description.trim() || undefined, expiresInDays };
        if (self) {
          const body = { ...input, fleetUIDs };
          const fingerprint = JSON.stringify(body);
          if (issue.current?.input !== fingerprint) {
            // Works on HTTP development sites where crypto.randomUUID is unavailable.
            const bytes = crypto.getRandomValues(new Uint8Array(16));
            issue.current = { input: fingerprint, id: Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("") };
          }
          onCreated(await api.createKey(body, issue.current.id));
        } else {
          onCreated(await api.createLegacyKey({ ...input, models: legacySelected ? fleetUIDs : undefined }));
        }
      }
      onChanged();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 412) { setConflict(true); onChanged(); }
      setErr(e.message);
    },
    onSettled: () => onSaving(false),
  });

  const reload = useMutation({
    mutationFn: async () => {
      if (!editing) return;
      const latest = await api.getKey(editing.id);
      setEditing(latest);
      setPicked(new Set(latest.fleetUIDs));
      setConflict(false);
      setErr("");
      await options.refetch();
    },
    onError: (e) => setErr(e.message),
  });

  const loadingScope = !!editing && (options.isLoading || reload.isPending);
  const savingScope = !!editing && save.isPending;
  const cannotSubmit = save.isPending || conflict || reload.isPending ||
    (!!editing && (editing.revision === undefined || !options.isSuccess));

  const toggle = (id: string, checked: boolean) =>
    setPicked((s) => {
      const next = new Set(s);
      checked ? next.add(id) : next.delete(id);
      return next;
    });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (cannotSubmit) return;
    setErr("");
    if (((self || legacySelected) && picked.size && (!options.isSuccess || unavailable.length)) || (!self && legacySelected && !picked.size)) {
      setErr(t(unavailable.length ? "apiKeys.form.removeUnavailable" : "apiKeys.form.pickModel"));
      return;
    }
    onSaving(true);
    save.mutate();
  };

  return (
    <form onSubmit={submit} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{t(editing ? "apiKeys.edit" : "apiKeys.form.title")}</DialogTitle>
        <DialogDescription>{editing?.name ?? t("apiKeys.form.description")}</DialogDescription>
      </DialogHeader>
      <div className={editing ? "relative h-72 max-h-[calc(100dvh-12rem)]" : "contents"} aria-busy={loadingScope || savingScope}>
        {loadingScope ? <LoadingBlock className="bg-transparent" /> : (
          <div inert={savingScope} className={editing ? "flex h-full min-h-0 flex-col gap-3 overflow-y-auto" : "space-y-4"}>
            {!editing && (
              <div className="space-y-2">
                <Label htmlFor="apikey-name">{t("apiKeys.form.name")}</Label>
                <Input id="apikey-name" value={name} onChange={(e) => setName(e.target.value)} required />
              </div>
            )}
            {!editing && <div className="space-y-2">
              <Label htmlFor="apikey-description">{t("apiKeys.form.descriptionLabel")}</Label>
              <Textarea id="apikey-description" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t("apiKeys.form.optional")} />
            </div>}
            {!editing && (
              <div className="space-y-2">
                <Label htmlFor="apikey-expiry">{t("apiKeys.form.expiry")}</Label>
                <DataSelect
                  id="apikey-expiry"
                  value={String(expiresInDays)}
                  onValueChange={(v) => setExpiresInDays(Number(v))}
                  options={EXPIRY_OPTIONS.map((o) => ({ value: String(o.days), label: t(o.labelKey) }))}
                />
              </div>
            )}
            <div className={editing ? "flex min-h-0 flex-1 flex-col gap-2" : "space-y-2"}>
              <div className="flex items-center justify-between">
                <Label htmlFor="apikey-scope">{t(self ? "apiKeys.form.fleets" : "apiKeys.form.scope")}</Label>
                {self && options.isSuccess && available.size > 0 && (
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={selectedCount === available.size}
                      indeterminate={selectedCount > 0 && selectedCount < available.size}
                      onCheckedChange={(checked) => setPicked(new Set(checked ? [...available, ...unavailable] : unavailable))}
                    />
                    {t("apiKeys.form.selectAll")}
                  </label>
                )}
              </div>
              {!self && <DataSelect
                id="apikey-scope"
                value={legacySelected ? "selected" : "all"}
                onValueChange={(v) => setLegacySelected(v === "selected")}
                options={[
                  { value: "all", label: t("apiKeys.form.scopeAll") },
                  { value: "selected", label: t("apiKeys.form.scopeSome"), disabled: !modelList.length },
                ]}
              />}
              {options.isLoading && <p className="text-xs text-muted-foreground">{t("apiKeys.form.loadingModels")}</p>}
              {options.isError && <Button type="button" variant="outline" onClick={() => void options.refetch()}>{t("apiKeys.form.modelsFailed")} {t("common:actions.refresh")}</Button>}
              {options.isSuccess && !modelList.length && <p className="text-xs text-muted-foreground">{t("apiKeys.form.noModels")}</p>}
              {(self || legacySelected) && options.isSuccess && (modelList.length > 0 || unavailable.length > 0) && (
                <div className={`space-y-1 overflow-y-auto rounded-md border p-1 ${editing ? "min-h-0 flex-1" : "max-h-48"}`} id={self ? "apikey-scope" : undefined}>
                  {modelList.map((f) => (
                    <label key={f.fleetUID} className="flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-accent">
                      <Checkbox checked={picked.has(f.fleetUID)} onCheckedChange={(checked) => toggle(f.fleetUID, checked)} />
                      <span className="font-mono text-sm">{f.defaultName}</span>
                      {self && <span className="text-xs text-muted-foreground">{f.namespace}/{f.fleetName}</span>}
                    </label>
                  ))}
                  {unavailable.map((id) => (
                    <label key={id} className="flex items-center gap-3 rounded-md px-2 py-1.5">
                      <Checkbox checked onCheckedChange={() => toggle(id, false)} />
                      <span className="font-mono text-sm">{editing?.fleets?.find((f) => f.fleetUID === id)?.defaultName || id}</span>
                      <Badge variant="outline">{t("apiKeys.form.unavailable")}</Badge>
                    </label>
                  ))}
                </div>
              )}
              {self && !picked.size && <p className="text-xs text-muted-foreground">{t("apiKeys.emptyScope")}</p>}
            </div>
            {err && <p role="alert" className="text-sm text-destructive">{err}</p>}
            {conflict && <Button type="button" variant="outline" onClick={() => reload.mutate()} disabled={reload.isPending}>
              {t("apiKeys.form.reloadScope")}
            </Button>}
          </div>
        )}
        <LoadingOverlay loading={savingScope} className="pointer-events-auto top-0 rounded-md bg-background/60" />
      </div>
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" disabled={save.isPending} />}>{t("common:actions.cancel")}</DialogClose>
        <Button type="submit" disabled={cannotSubmit} aria-busy={savingScope}>
          {savingScope && <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />}
          {t(editing ? (savingScope ? "common:status.saving" : "common:actions.save") : save.isPending ? "apiKeys.form.submitting" : "apiKeys.form.submit")}
        </Button>
      </DialogFooter>
    </form>
  );
}

function CreatedKey({ apiKey, onDone, showUsage }: { apiKey: Created; onDone: () => void; showUsage: boolean }) {
  const t = useT();
  const baseURL = `${window.location.origin}/v1`;
  const value = apiKey.value;
  const example = `curl ${baseURL}/models \\\n  -H "Authorization: Bearer ${value}"`;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("apiKeys.created.title")}</DialogTitle>
        <DialogDescription>{apiKey.name}</DialogDescription>
      </DialogHeader>
      <div className="space-y-4">
        <Alert variant="warning">
          <TriangleAlert />
          <AlertDescription>{t(value ? "apiKeys.created.warning" : "apiKeys.created.replayed")}</AlertDescription>
        </Alert>
        {value && <div className="flex items-center gap-2 rounded-md border bg-muted/40 p-2">
          <code className="flex-1 break-all font-mono text-sm select-all">{value}</code>
          <CopyButton text={value} label={t("common:actions.copy")} />
        </div>}
        {showUsage && value && <div className="space-y-2 text-sm">
          <div className="text-muted-foreground">
            {tNodes(t, "apiKeys.created.usage", {
              baseURL: <code className="font-mono text-foreground">{baseURL}</code>,
              header: <code className="font-mono text-foreground">Authorization: Bearer &lt;{t("apiKeys.created.keyPlaceholder")}&gt;</code>,
            })}
          </div>
          <div className="relative">
            <pre className="overflow-x-auto rounded-md border bg-muted/40 p-3 pr-10 font-mono text-xs">{example}</pre>
            <CopyButton text={example} className="absolute right-1 top-1" />
          </div>
        </div>}
      </div>
      <DialogFooter>
        <Button type="button" onClick={onDone}>
          {t(value ? "apiKeys.created.done" : "common:actions.close")}
        </Button>
      </DialogFooter>
    </>
  );
}
