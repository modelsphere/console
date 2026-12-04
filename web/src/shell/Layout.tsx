import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router";
import {
  PanelTabsVariantContext,
  Avatar,
  AvatarFallback,
  Badge,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuLinkItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuGroup,
} from "@modelsphere/ui";
import { LogOut, Boxes, KeyRound, ChevronLeft, ChevronRight, PanelLeft, Palette, Languages, Check, SunMoon } from "lucide-react";
import { useAuth } from "@/shell/auth";
import { usePermissions } from "@/shell/permissions";
import { ChangePasswordDialog } from "@/shell/ChangePasswordDialog";
import { PreferencesPanel } from "@/shell/PreferencesPanel";
import { hasSidebarSub, usePreferences, updatePreferences, useShellTheme, getIsDark } from "./theme";
import { PageWatermark } from "./PageWatermark";
import { useLayout } from "@/shell/preferences";
import { resolveUserMenuItems, userMenuIdentity, userMenuState, type UserMenuLink } from "@/shell/user-menu";
import { activeGroupKey, flattenNavItems, topbarItems, type ConsoleModule, type NavItem } from "@/shell/module";
import { Sidebar } from "./Sidebar";
import { ApplicationLauncher } from "./ApplicationLauncher";
import type { ApplicationItem } from "./applications";
import { applicationNavigation } from "./application-navigation";
import { LOCALES, navLabel, useLocale, useT } from "@/shell/i18n";

// The console shell in Rise Global's layouts, picked in the preferences panel.
// Sizes, colours and classes follow rise-global console/src/components/layout
// (app-shell, scoped-sidebar-layout, collapsible-sidebar, top-nav) and were
// checked against a live Global console:
//
//   minimal    gradient canvas; transparent sidebar; header + page on one white rounded board
//   mixed-nav  full-width dark header; sidebar attached with a border; grey page
//   classic    as mixed-nav, but the sidebar is a floating card
//
// Collapse state and the preferences panel live here, outside the per-layout
// tree, so switching layout keeps both.
export function Layout({ modules, children }: { modules: ConsoleModule[]; children: ReactNode }) {
  const { has } = usePermissions();
  const t = useT("shell");
  const layout = useLayout();
  const { pathname } = useLocation();
  const { theme, sidebar, general } = usePreferences();
  const { me } = useAuth();
  const sideTone = useShellTheme("sidebar");
  const subTone = useShellTheme("sidebar-sub");

  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.innerWidth < 768);
  const [mobileCollapsed, setMobileCollapsed] = useState(true);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 767px)");
    const sync = () => { setNarrow(media.matches); setMobileCollapsed(true); };
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);
  const collapsed = narrow ? mobileCollapsed : sidebar.collapsed;
  const [prefsOpen, setPrefsOpen] = useState(false);
  const { groups, applications, activeID } = applicationNavigation(modules, has, pathname);
  const links = topbarItems(modules, has);
  const userMenuLinks = resolveUserMenuItems(modules, applications, has);
  const setCollapsed = (value: boolean) => narrow ? setMobileCollapsed(value) : updatePreferences({ sidebar: { collapsed: value } });
  const toggle = () => setCollapsed(!collapsed);
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const syncTitle = () => {
      const heading = main.querySelector("h1")?.textContent?.trim();
      document.title = general.dynamicTitle && heading ? `${heading} · ModelSphere Console` : "ModelSphere Console";
    };
    syncTitle();
    const observer = new MutationObserver(syncTitle);
    observer.observe(main, { childList: true, characterData: true, subtree: true });
    return () => { observer.disconnect(); document.title = "ModelSphere Console"; };
  }, [general.dynamicTitle, pathname, layout]);

  const page = <main ref={mainRef} className="relative min-h-0 min-w-0 flex-1 overflow-auto bg-surface-page">{children}</main>;
  const board = layout === "minimal";
  const twoColumns = hasSidebarSub(layout);
  const groupRail = layout === "header-mixed-nav" || layout === "sidebar-header-mixed-nav";
  const outerRail = layout === "sidebar-mixed-nav" || layout === "sidebar-header-mixed-nav";
  const activeGroup = activeGroupKey(groups, pathname);
  const selectedGroup = groups.find(group => (group.id ?? group.title) === activeGroup) ?? groups[0];
  const sideGroups = groupRail && selectedGroup ? [{ ...selectedGroup, title: undefined }] : groups;
  const secondary = twoColumns ? subTone : sideTone;
  const railItems = groupRail
    ? groups.flatMap(group => {
        const item = flattenNavItems(group.items).find(item => !/[:*]/.test(item.to));
        return item ? [{ to: item.to, icon: item.icon, active: group === selectedGroup,
          label: group.title ? navLabel(t, group.ns, "group", group.title, group.title) : navLabel(t, item.ns, "menu", item.key, item.label) }] : [];
      })
    : applications.length ? applications.map(app => ({ ...app, active: app.id === activeID, label: t(`${app.ns}:scope.${app.scope}`, { defaultValue: app.label }) }))
    : [{ to: "/", icon: Boxes, active: true, label: "ModelSphere" }];
  const rail = twoColumns && (
    <nav data-slot="navigation-rail" aria-label={t("applications.title")} style={sideTone.style}
      className={`${sideTone.className} flex w-14 shrink-0 flex-col items-center gap-1 overflow-auto border-r border-sidebar-border bg-sidebar py-2 text-sidebar-foreground`}>
      {railItems.map(({ to, label, active, icon: Icon }) => (
        <Link key={to} to={to} title={label} aria-label={label} className={`flex size-10 items-center justify-center rounded-md hover:bg-sidebar-accent ${active ? "bg-primary/10 text-primary" : ""}`}><Icon className="size-5" /></Link>
      ))}
    </nav>
  );
  const top = <TopBar
    links={links} applications={twoColumns && !groupRail ? [] : applications} userMenuLinks={userMenuLinks}
    collapse={board ? { collapsed, toggle } : undefined} onPreferences={() => setPrefsOpen(true)} />;
  const side = (
    <aside data-slot="shell-sidebar" style={{ ...secondary.style, width: collapsed ? sidebar.collapsedWidth : sidebar.width }}
      className={`${secondary.className} flex shrink-0 flex-col overflow-hidden transition-[width] duration-200 ${board ? "" : "bg-sidebar text-sidebar-foreground"} ${layout === "classic" ? "my-3 ml-3 rounded-lg" : board ? "" : "border-r border-sidebar-border"}`}>
      <nav className={`flex-1 overflow-y-auto ${collapsed ? "px-1 pb-1 pt-4" : "p-4"}`}>
        <Sidebar key={activeID} groups={sideGroups} collapsed={collapsed} board={board} accordion={sidebar.accordion} collapsedShowTitle={sidebar.collapsedShowTitle} />
      </nav>
      {!board && <div className="border-t border-border p-2">
        <button type="button" onClick={toggle} aria-label={t(collapsed ? "layout.expandSidebar" : "layout.collapseSidebar")}
          className="flex h-8 w-full items-center justify-center rounded-md text-muted-foreground hover:bg-accent">
          {collapsed ? <ChevronRight className="size-4" /> : <ChevronLeft className="size-4" />}
        </button>
      </div>}
    </aside>
  );
  const shell = board ? (
    <div className="flex h-screen bg-[var(--shell-canvas)] [background-image:var(--shell-canvas-image)]">
      {side}
      <div className="m-2 ml-0 flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl bg-card shadow-sm">{top}{page}</div>
    </div>
  ) : (
    <div className={`flex h-screen ${layout === "classic" ? "bg-[var(--shell-classic-canvas)]" : "bg-background"}`}>
      {outerRail && <>{rail}{side}</>}
      <div className="flex min-w-0 flex-1 flex-col">
        {top}
        <div className="flex min-h-0 flex-1">{!outerRail && <>{rail}{side}</>}{page}</div>
      </div>
    </div>
  );

  return (
    <>
      <PanelTabsVariantContext.Provider value={theme.pageTabsForm === "line" ? "underline" : "pill"}>{shell}</PanelTabsVariantContext.Provider>
      {general.watermark && <PageWatermark text={general.watermarkText} username={me?.name ?? "ModelSphere"} opacity={general.watermarkOpacity} dark={getIsDark()} />}
      <PreferencesPanel open={prefsOpen} onOpenChange={setPrefsOpen} collapsed={collapsed} onCollapsedChange={setCollapsed} />
    </>
  );
}

// Global's default chrome is a dark header except in minimal, where it is fixed
// to white on the board. Dark values are Global's measured .dark header.
//
// chipWarn is the auth-disabled state on the user button itself: no extra element
// in the bar, the state rides on the identity. chipDot colours the dot's ring to
// whatever is behind the avatar, so it reads as a badge on both tones.
const TONE = {
  light: {
    bar: "border-b bg-card text-[var(--shell-foreground)]",
    icon: "text-muted-foreground hover:bg-accent hover:text-foreground",
    logo: "text-primary",
    hover: "hover:bg-accent",
    avatar: "bg-primary/10 text-primary",
    chipWarn: "bg-warning/10 text-warning shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-warning)_45%,transparent)]",
    chipDot: "ring-card",
  },
  dark: {
    bar: "border-b border-sidebar-border bg-sidebar text-sidebar-foreground",
    icon: "text-white/55 hover:bg-white/8 hover:text-white",
    logo: "text-primary",
    hover: "hover:bg-white/8",
    avatar: "bg-white/10 text-white",
    chipWarn: "bg-warning/10 text-warning shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-warning)_45%,transparent)]",
    chipDot: "ring-sidebar",
  },
};

function TopBar({
  links,
  applications,
  userMenuLinks,
  collapse,
  onPreferences,
}: {
  links: NavItem[];
  applications: ApplicationItem[];
  userMenuLinks: UserMenuLink[];
  collapse?: { collapsed: boolean; toggle: () => void };
  onPreferences: () => void;
}) {
  const { me, logout } = useAuth();
  const tr = useT("shell");
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const initial = me?.name?.[0]?.toUpperCase() ?? "?";
  const menu = userMenuState(me);
  const identity = userMenuIdentity(me);
  const chrome = useShellTheme("header");
  const t = chrome.className ? TONE.dark : TONE.light;
  const { widget } = usePreferences();
  const { locale, setLocale } = useLocale();
  const toggleTheme = () => updatePreferences({ theme: { mode: getIsDark() ? "light" : "dark" } });

  return (
    <header style={chrome.style} className={`${chrome.className} flex h-14 shrink-0 items-center gap-2 px-2 sm:gap-3 sm:px-4 ${t.bar}`}>
      {collapse && (
        <button
          type="button"
          onClick={collapse.toggle}
          aria-label={tr(collapse.collapsed ? "layout.expandSidebar" : "layout.collapseSidebar")}
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors ${t.icon}`}
        >
          <PanelLeft className="h-4 w-4" />
        </button>
      )}
      <NavLink to="/" aria-label="ModelSphere" className="flex shrink-0 items-center gap-2.5">
        <Boxes className={`h-[26px] w-[26px] shrink-0 ${t.logo}`} />
        <span className="hidden text-sm font-semibold sm:inline">ModelSphere</span>
      </NavLink>
      <ApplicationLauncher items={applications} className={t.icon} />

      <div className="ml-auto flex items-center gap-1">
        {links.map((item) => {
          const Icon = item.icon;
          const label = navLabel(tr, item.ns, "menu", item.key, item.label);
          return (
            <NavLink key={item.to} to={item.to} aria-label={label} title={label} className={`flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-[13px] transition-colors ${t.icon}`}>
              <Icon className="h-4 w-4 shrink-0" />
              <span className="hidden sm:inline">{label}</span>
            </NavLink>
          );
        })}
        {widget.language === "header" && <LocaleMenu iconClass={t.icon} />}
        {widget.themeToggle === "header" && <button type="button" onClick={toggleTheme} title={tr("preferences.widgetThemeToggle")}
          aria-label={tr("preferences.widgetThemeToggle")} className={`flex size-8 items-center justify-center rounded-md ${t.icon}`}><SunMoon className="size-4" /></button>}
        {widget.themeSettings === "header" &&
        <button
          type="button"
          onClick={onPreferences}
          aria-label={tr("layout.preferences")}
          title={tr("layout.preferences")}
          className={`flex h-8 w-8 items-center justify-center rounded-md transition-colors ${t.icon}`}
        >
          <Palette className="h-4 w-4" />
        </button>}
        {/* The state belongs in the bar, not only behind the avatar: with no
            login every request is the administrator, and that is worth knowing
            before opening anything. It rides on the user button itself, so the
            bar gains no element. */}
        <DropdownMenu>
          <DropdownMenuTrigger
            title={menu.noLogin ? tr("layout.noLogin") : undefined}
            className={`flex items-center gap-2 rounded-md px-2 py-1 transition-colors ${menu.noLogin ? t.chipWarn : t.hover}`}
          >
            <span className="relative flex shrink-0">
              <Avatar className="h-7 w-7">
                <AvatarFallback className={`text-[13px] font-semibold ${menu.noLogin ? "bg-warning/20 text-warning" : t.avatar}`}>{initial}</AvatarFallback>
              </Avatar>
              {menu.noLogin && <span aria-hidden className={`absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-warning ring-2 ${t.chipDot}`} />}
            </span>
            <span className="hidden text-[13px] font-medium sm:inline">{me?.name}</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuGroup>
              <DropdownMenuLabel className="flex items-center gap-2.5 px-1.5 py-2 font-normal">
                <Avatar className="h-8 w-8 shrink-0">
                  <AvatarFallback className="bg-primary/10 text-[13px] font-semibold text-primary">{initial}</AvatarFallback>
                </Avatar>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-foreground">{identity.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{tr(`layout.${identity.role}`)}</span>
                  {identity.email && <span className="block truncate text-xs text-muted-foreground">{identity.email}</span>}
                </span>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            {menu.noLogin && (
              <>
                <DropdownMenuSeparator />
                <Badge variant="warning" className="h-auto w-full justify-start px-2 py-1 text-left leading-snug whitespace-normal">
                  {tr("layout.noLogin")}
                </Badge>
              </>
            )}
            {userMenuLinks.length > 0 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  {userMenuLinks.map(({ key, id, namespace, title, to }) => (
                    <DropdownMenuLinkItem key={key} render={<Link to={to} />} closeOnClick>
                      {tr(`${namespace}:userMenu.${id}`, { defaultValue: title })}
                    </DropdownMenuLinkItem>
                  ))}
                </DropdownMenuGroup>
              </>
            )}
            {widget.themeSettings === "user-menu" && <DropdownMenuItem onClick={onPreferences}><Palette className="size-4" />{tr("preferences.title")}</DropdownMenuItem>}
            {widget.themeToggle === "user-menu" && <DropdownMenuItem onClick={toggleTheme}><SunMoon className="size-4" />{tr("preferences.widgetThemeToggle")}</DropdownMenuItem>}
            {widget.language === "user-menu" && LOCALES.map(l => <DropdownMenuItem key={l.value} onClick={() => setLocale(l.value)}>
              <Check className={`size-4 ${l.value === locale ? "" : "invisible"}`} />{l.label}
            </DropdownMenuItem>)}
            {menu.entries.map((entry) => {
              const Icon = entry === "changePassword" ? KeyRound : LogOut;
              return (
                <Fragment key={entry}>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={entry === "changePassword" ? () => setChangePasswordOpen(true) : logout}>
                    <Icon className="mr-2 h-4 w-4" />
                    {tr(entry === "changePassword" ? "layout.changePassword" : "layout.logout")}
                  </DropdownMenuItem>
                </Fragment>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <ChangePasswordDialog open={changePasswordOpen} onOpenChange={setChangePasswordOpen} />
    </header>
  );
}

// Global's top-bar language widget: same locale state as the preferences
// panel's switch, drawn as an icon so it fits both header tones.
function LocaleMenu({ iconClass }: { iconClass: string }) {
  const t = useT("shell");
  const { locale, setLocale } = useLocale();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t("layout.language")}
        title={t("layout.language")}
        className={`flex h-8 w-8 items-center justify-center rounded-md transition-colors ${iconClass}`}
      >
        <Languages className="h-4 w-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {LOCALES.map((l) => (
          <DropdownMenuItem key={l.value} onClick={() => setLocale(l.value)}>
            <Check className={`mr-2 h-4 w-4 ${l.value === locale ? "" : "invisible"}`} />
            {l.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
