import { Component, type ReactNode } from "react";
import { PageBanner } from "@modelsphere/ui";
import { LayoutDashboard } from "lucide-react";
import { useAuth } from "@/shell/auth";
import { ModuleProvider, type ConsoleModule } from "@/shell/module";
import { useOptionalPermissions } from "@/shell/permissions";
import { useT } from "@/shell/i18n";

export function Home({ modules }: { modules: ConsoleModule[] }) {
  const { me } = useAuth();
  const t = useT("shell");
  const permissions = useOptionalPermissions();
  const seen = new Set(modules.filter(module => module.overview).map(module => module.id));
  const overviews = [
    ...modules.flatMap(module => module.overview ? [{ id: module.id, module, component: module.overview, order: 999, plugin: false }] : []),
    ...modules.flatMap(module => (module.overviewWidgets ?? []).filter(widget => {
      if ((widget.permission && !permissions?.has(widget.permission)) || seen.has(widget.id)) return false;
      seen.add(widget.id);
      return true;
    }).map(widget => ({ ...widget, module, order: widget.order ?? 999, plugin: true }))),
  ].sort((left, right) => left.order - right.order);
  const sessionOwner = modules.find(module => module.overview)?.id;
  const session = (
    <details className="rounded-lg border border-border bg-card p-4 text-sm">
      <summary className="cursor-pointer text-muted-foreground">{t("home.session")}</summary>
      <div className="space-y-1 pt-3 break-words">
        <div>
          <span className="text-muted-foreground">{t("home.user")}</span>
          {me?.name}
        </div>
        {me?.email && (
          <div>
            <span className="text-muted-foreground">{t("home.email")}</span>
            {me.email}
          </div>
        )}
        <div>
          <span className="text-muted-foreground">{t("home.groups")}</span>
          {me?.groups?.join(", ")}
        </div>
        <div>
          <span className="text-muted-foreground">{t("home.role")}</span>
          {t(me?.isAdmin ? "home.admin" : "home.member")}
        </div>
      </div>
    </details>
  );

  return (
    <div>
      <PageBanner title={t("home.title")} icon={<LayoutDashboard className="size-5" />} />
      <div className="w-full space-y-4 p-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
          {overviews.map(widget => {
            const Overview = widget.component;
            const content = <Overview session={!widget.plugin && widget.module.id === sessionOwner ? session : undefined} />;
            return (
              <ModuleProvider key={widget.id} module={widget.module}>
                {widget.plugin ? <OverviewBoundary fallback={<div role="alert">{t("home.widgetError")}</div>}>{content}</OverviewBoundary> : content}
              </ModuleProvider>
            );
          })}
        </div>
        {!sessionOwner && session}
      </div>
    </div>
  );
}

class OverviewBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
