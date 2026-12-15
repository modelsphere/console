import { useState } from "react";
import { Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Tabs, TabsContent, TabsList, TabsTrigger } from "@modelsphere/ui";
import { Code } from "lucide-react";
import { CopyButton, tNodes, useT as useShellT } from "@/shell";
import { API_KEY_ENV, fenced, LANGUAGES, normalizeSnippetPayload, snippet, type Language } from "@/modules/playground/code";
import { Markdown } from "@/modules/playground/components/Markdown";
import { useT } from "@/modules/playground/i18n";

const FENCE: Record<Language, string> = { curl: "bash", python: "python", node: "javascript" };

// payload is read when the dialog opens, so it always shows the conversation and
// parameters as they are at that moment.
export function ViewCode({ payload, disabled, compact }: { payload: () => Record<string, unknown>; disabled?: boolean; compact?: boolean }) {
  const t = useT();
  const tCommon = useShellT("common");
  const [open, setOpen] = useState(false);
  const [lang, setLang] = useState<Language>("curl");
  const [body, setBody] = useState<Record<string, unknown>>({});
  const baseURL = `${window.location.origin}/v1`;
  const effectiveBody = normalizeSnippetPayload(body, t("viewCode.samplePrompt"));
  const activeCode = snippet(lang, baseURL, effectiveBody);

  return (
    <>
      <Button
        variant={compact ? "ghost" : "outline"}
        size={compact ? "icon-sm" : "default"}
        disabled={disabled}
        title={t("viewCode.title")}
        onClick={() => {
          setBody(payload());
          setOpen(true);
        }}
      >
        <Code data-icon={compact ? undefined : "inline-start"} />
        {compact ? null : t("viewCode.title")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl [&>*]:min-w-0">
          <DialogHeader>
            <DialogTitle>{t("viewCode.title")}</DialogTitle>
            <DialogDescription>{tNodes(t, "viewCode.description", { env: <code>{API_KEY_ENV}</code> })}</DialogDescription>
          </DialogHeader>
          <Tabs value={lang} onValueChange={(value) => setLang(value as Language)}>
            <div className="flex items-center justify-between gap-2">
              <TabsList>
                {LANGUAGES.map((l) => (
                  <TabsTrigger key={l.id} value={l.id}>
                    {l.label}
                  </TabsTrigger>
                ))}
              </TabsList>
              <CopyButton
                text={activeCode}
                label={tCommon("actions.copy")}
                className="border border-border bg-background hover:bg-accent"
              />
            </div>
            {LANGUAGES.map((l) => (
              <TabsContent key={l.id} value={l.id}>
                <Markdown copyButton="none" text={fenced(FENCE[l.id], snippet(l.id, baseURL, effectiveBody))} />
              </TabsContent>
            ))}
          </Tabs>
        </DialogContent>
      </Dialog>
    </>
  );
}
