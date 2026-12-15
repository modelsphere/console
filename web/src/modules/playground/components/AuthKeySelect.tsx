import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { useAuth } from "@/shell";
import { api as keys } from "@/modules/router/api";
import type { InferenceCredential } from "@/modules/playground/api";
import { useEffect, useState } from "react";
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

export function ManagedKeySelect({ id, onChange }: {
  id?: string; onChange: (credential: InferenceCredential | undefined) => void;
}) {
  const t = useT();
  const { me } = useAuth();
  const options = useQuery({ queryKey: ["router", "apikeys", true, me?.uid], queryFn: () => keys.listKeys(true),
    enabled: !!me?.uid, retry: false });
  const [mode, setMode] = useState("");
  const [value, setValue] = useState("");
  const owned = (options.data?.items ?? []).filter((k) => !k.expired && k.state === "active");
  const missing = mode !== "" && mode !== PASTE_MODE && options.isSuccess && !owned.some((k) => k.id === mode);
  useEffect(() => {
    if (missing) { setMode(""); onChange(undefined); }
  }, [missing, onChange]);

  const items = [
    ...owned.map(({ id, name, maskedValue }) => ({ value: id, label: `${name} (${maskedValue})` })),
    { value: PASTE_MODE, label: t("auth.paste") },
  ];
  return <div className="space-y-2">
    <Select<string> items={items} value={mode || null} onValueChange={(next) => {
      setMode(next ?? "");
      onChange(next === PASTE_MODE ? value.trim() : next ? { keyID: next } : undefined);
    }}>
      <SelectTrigger id={id} className="w-full"><SelectValue placeholder={t("auth.choose")} /></SelectTrigger>
      <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
    </Select>
    {mode === PASTE_MODE && <Input type="password" autoComplete="off" value={value} placeholder={t("auth.keyPlaceholder")}
      onChange={(event) => { setValue(event.target.value); onChange(event.target.value.trim()); }} />}
    {options.error && <Button variant="outline" size="sm" onClick={() => void options.refetch()}>{t("auth.retryKeys")}</Button>}
    <p className="text-xs text-muted-foreground">{mode === PASTE_MODE ? t("auth.managedKeyHint") :
      options.isSuccess && !owned.length ? t("auth.noKeys") : t("auth.chooseHint")}{" "}
      <Link to="/router/api-keys" className="text-primary underline">{t("auth.manage")}</Link>
    </p>
  </div>;
}
