import { MANUAL, type useManagedAccess } from "../managedAccess";
import { useState } from "react";
import { Button, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@modelsphere/ui";
import { KeyRound, Plus, Trash2 } from "lucide-react";
import { loadSavedApiKeys, maskApiKey, removeSavedApiKey, saveApiKey, type SavedApiKey } from "@/modules/playground/apiKeys";
import { useT } from "@/modules/playground/i18n";

const SESSION_MODE = "__session__";
const PASTE_MODE = "__paste__";

export function AuthKeySelect({
  id,
  onChange,
  allowSaved = true,
}: {
  id?: string;
  onChange: (apiKey: string | undefined) => void;
  allowSaved?: boolean;
}) {
  const t = useT();
  const [saved, setSaved] = useState<SavedApiKey[]>(() => (allowSaved ? loadSavedApiKeys() : []));
  const [mode, setMode] = useState<string>(SESSION_MODE);
  const [pastedKey, setPastedKey] = useState("");
  const [pastedName, setPastedName] = useState("");

  const items = [
    { value: SESSION_MODE, label: t("auth.session") },
    ...saved.map((k) => ({ value: k.id, label: `${k.name} (${maskApiKey(k.value)})` })),
    { value: PASTE_MODE, label: t("auth.paste") },
  ];

  const handleModeChange = (next: string | null) => {
    const val = next ?? SESSION_MODE;
    setMode(val);
    if (val === SESSION_MODE) {
      onChange(undefined);
    } else if (val === PASTE_MODE) {
      onChange(pastedKey.trim());
    } else {
      const found = saved.find((k) => k.id === val);
      onChange(found?.value ?? "");
    }
  };

  const handlePasteChange = (next: string) => {
    setPastedKey(next);
    if (mode === PASTE_MODE) onChange(next.trim());
  };

  const handleSave = () => {
    const trimmed = pastedKey.trim();
    if (!trimmed) return;
    const next = saveApiKey(pastedName, trimmed);
    setSaved(next);
    const created = next[0];
    if (created) {
      setMode(created.id);
      onChange(created.value);
    }
    setPastedKey("");
    setPastedName("");
  };

  const handleRemove = (keyId: string) => {
    const next = removeSavedApiKey(keyId);
    setSaved(next);
    if (mode === keyId) {
      setMode(SESSION_MODE);
      onChange(undefined);
    }
  };

  const activeSaved = saved.find((k) => k.id === mode);

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5">
        <Select<string> items={items} value={mode} onValueChange={handleModeChange}>
          <SelectTrigger id={id} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={SESSION_MODE}>{t("auth.session")}</SelectItem>
            {saved.map((k) => (
              <SelectItem key={k.id} value={k.id}>
                <span className="flex items-center gap-1.5 truncate">
                  <KeyRound className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{k.name}</span>
                  <span className="font-mono text-xs text-muted-foreground">{maskApiKey(k.value)}</span>
                </span>
              </SelectItem>
            ))}
            <SelectItem value={PASTE_MODE}>{t("auth.paste")}</SelectItem>
          </SelectContent>
        </Select>
        {activeSaved ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title={t("auth.remove")}
            onClick={() => handleRemove(activeSaved.id)}
          >
            <Trash2 className="size-4 text-muted-foreground" />
          </Button>
        ) : null}
      </div>

      {mode === PASTE_MODE ? (
        <div className="space-y-2 rounded-md border border-border bg-muted/30 p-2.5">
          <Input
            type="password"
            autoComplete="off"
            value={pastedKey}
            onChange={(e) => handlePasteChange(e.target.value)}
            placeholder={t("auth.keyPlaceholder")}
            className="font-mono text-xs"
          />
          {allowSaved ? (
            <div className="flex items-center gap-1.5">
              <Input
                type="text"
                value={pastedName}
                onChange={(e) => setPastedName(e.target.value)}
                placeholder={t("auth.namePlaceholder")}
                className="text-xs"
              />
              <Button type="button" variant="outline" size="sm" disabled={!pastedKey.trim()} onClick={handleSave}>
                <Plus className="size-3.5" />
                {t("auth.save")}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      <p className="text-xs text-muted-foreground">
        {mode === SESSION_MODE ? t("auth.sessionHint") : t(allowSaved ? "auth.customHint" : "auth.managedKeyHint")}
      </p>
    </div>
  );
}

export function ManagedKeySelect({ id, state, disabled, onChange }: {
  id: string; state: ReturnType<typeof useManagedAccess>; disabled: boolean; onChange: () => void;
}) {
  const t = useT();
  const { keys, mode, manual, access, input, status } = state;
  const items = [
    ...keys.map(({ id, name, masked }) => ({ value: id, label: `${name} (${masked})` })),
    { value: MANUAL, label: t("auth.paste") },
  ];
  const checking = manual && !!input.trim() && !status;
  const hint = disabled ? t("auth.chooseModel") : manual
    ? checking ? t("auth.checking") : status === "denied" ? t("auth.denied") : status === "error" ? t("auth.invalid") : t("auth.managedKeyHint")
    : access.isFetching ? t("common:status.loading") : access.isError ? t("auth.loadFailed")
    : !keys.length ? t("auth.noKeys") : mode ? "" : t("auth.chooseHint");
  return <div className="space-y-2">
    <Select<string> items={items} disabled={disabled} value={mode || null} onValueChange={(next) => {
      if (!next || next === mode) return;
      onChange();
      state.choose(next);
      state.setInput("");
    }}>
      <SelectTrigger id={id} className="w-full"><SelectValue placeholder={disabled ? t("auth.chooseModel") : access.isLoading ? t("common:status.loading") : t("auth.choose")} /></SelectTrigger>
      <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
    </Select>
    {manual && <Input type="password" autoComplete="off" disabled={disabled} value={input} placeholder={t("auth.keyPlaceholder")}
      onChange={(event) => { onChange(); state.setInput(event.target.value); }} />}
    {hint && <p aria-live="polite" className={manual && (status === "denied" || status === "error") ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
      {hint}
    </p>}
    {!disabled && !manual && access.isError && <Button variant="outline" size="sm" onClick={() => void access.refetch()}>{t("auth.retryKeys")}</Button>}
  </div>;
}
