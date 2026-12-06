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
}: {
  id?: string;
  onChange: (apiKey: string) => void;
}) {
  const t = useT();
  const [saved, setSaved] = useState<SavedApiKey[]>(() => loadSavedApiKeys());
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
      onChange("");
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
      onChange("");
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
        </div>
      ) : null}

      <p className="text-xs text-muted-foreground">
        {mode === SESSION_MODE ? t("auth.sessionHint") : t("auth.customHint")}
      </p>
    </div>
  );
}
