import { Badge } from "@modelsphere/ui";
import { formatUplift, workloadSummary, type Comparison } from "@swiss/lib/catalog";
import { useT } from "../i18n";

export function TuningBadge({ result }: { result: Comparison | null }) {
  const t = useT();
  const uplift = result?.uplift;
  const title = result && [result.version && `v${result.version}`, workloadSummary(result)].filter(Boolean).join(" · ");
  return <Badge variant={uplift != null && uplift < 0 ? "warning" : "success"} title={title || undefined}>
    {uplift == null ? t("model.optimized") : t("catalog.uplift", { pct: formatUplift(uplift) })}
  </Badge>;
}
