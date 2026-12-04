import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router";
import {
  PanelTabsVariantContext,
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
import { LogOut, Boxes, KeyRound, UserRound, ChevronDown, ExternalLink, Sun, Moon, ChevronLeft, ChevronRight, PanelLeft, Palette, Languages, Check, SunMoon } from "lucide-react";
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
      className={`${secondary.className} flex shrink-0 flex-col overflow-hidden transition-[width] duration-300 motion-reduce:transition-none ${board ? "" : "bg-sidebar text-sidebar-foreground"} ${layout === "classic" ? "my-3 ml-3 rounded-lg" : board ? "" : "border-r border-sidebar-border"}`}>
      <nav className={`flex-1 overflow-y-auto ${collapsed ? "px-1 pb-1 pt-4" : "px-3.5 py-4"}`}>
        <Sidebar key={activeID} groups={sideGroups} collapsed={collapsed} board={board} accordion={sidebar.accordion} collapsedShowTitle={sidebar.collapsedShowTitle} flattenOnCollapse={groupRail} />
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
    accountIcon: "bg-accent text-muted-foreground",
    accountOpen: "data-popup-open:bg-accent data-popup-open:border-border",
    chipWarn: "bg-warning/10 text-warning shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-warning)_45%,transparent)]",
    chipDot: "ring-card",
  },
  dark: {
    bar: "border-b border-sidebar-border bg-sidebar text-sidebar-foreground",
    icon: "text-white/55 hover:bg-white/8 hover:text-white",
    logo: "text-primary",
    accountIcon: "bg-sidebar-foreground/8 text-sidebar-foreground/75",
    accountOpen: "data-popup-open:bg-sidebar-foreground/8 data-popup-open:border-sidebar-foreground/12",
    chipWarn: "bg-warning/10 text-warning shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-warning)_45%,transparent)]",
    chipDot: "ring-sidebar",
  },
};

const accountRow = "w-full cursor-pointer gap-[10px] rounded-none px-[14px] py-[8px] text-[12.5px] font-normal text-muted-foreground hover:bg-accent data-highlighted:bg-accent";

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
            aria-label={tr("layout.userMenu")}
            title={menu.noLogin ? tr("layout.noLogin") : identity.name || tr("layout.userMenu")}
            className={`flex shrink-0 items-center gap-[8px] rounded-[8px] border border-transparent py-[4px] pr-[8px] pl-[4px] transition-colors data-popup-open:ring-[3px] data-popup-open:ring-primary/18 ${t.accountOpen} ${menu.noLogin ? t.chipWarn : ""}`}
          >
            <span className={`relative inline-flex size-7 items-center justify-center rounded-full ${menu.noLogin ? "bg-warning/20 text-warning" : t.accountIcon}`}>
              <UserRound className="size-4" />
              {menu.noLogin && <span aria-hidden className={`absolute -top-0.5 -right-0.5 size-2.5 rounded-full bg-warning ring-2 ${t.chipDot}`} />}
            </span>
            <ChevronDown className="size-[12px] opacity-55" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-[288px] max-w-[calc(100vw-16px)] rounded-[12px] p-0 shadow-[0_12px_32px_-4px_rgba(15,23,42,0.18),0_0_0_1px_rgba(15,23,42,0.06)] ring-0">
            <DropdownMenuGroup>
              <DropdownMenuLabel className="flex items-center gap-[10px] px-[14px] pt-[12px] pb-[10px] font-normal">
                <span className="flex size-[36px] shrink-0 items-center justify-center rounded-[10px] bg-primary text-[15px] font-semibold text-primary-foreground">{initial}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-popover-foreground">{identity.name}</span>
                  <span className="mt-[2px] block truncate text-[11.5px] leading-[1.3] text-muted-foreground/75">
                    {identity.email ? `${identity.email} · ` : ""}{tr(`layout.${identity.role}`)}
                  </span>
                </span>
              </DropdownMenuLabel>
              {menu.noLogin && <div className="px-[14px] pb-[6px]"><Badge variant="warning" className="h-auto text-left whitespace-normal">{tr("layout.noLogin")}</Badge></div>}
            </DropdownMenuGroup>
            <DropdownMenuGroup className="pb-[6px]">
              {userMenuLinks.map(({ key, id, namespace, title, to }) => (
                <DropdownMenuLinkItem key={key} className={accountRow} render={<Link to={to} />} closeOnClick>
                  <ExternalLink className="size-[14px]" />{tr(`${namespace}:userMenu.${id}`, { defaultValue: title })}
                </DropdownMenuLinkItem>
              ))}
              {menu.entries.includes("changePassword") && <DropdownMenuItem className={accountRow} onClick={() => setChangePasswordOpen(true)}>
                <KeyRound className="size-[14px]" />{tr("layout.changePassword")}
              </DropdownMenuItem>}
              {widget.themeSettings === "user-menu" && <DropdownMenuItem className={accountRow} onClick={onPreferences}>
                <Palette className="size-[14px]" />{tr("preferences.title")}
              </DropdownMenuItem>}
              {widget.themeToggle === "user-menu" && <DropdownMenuItem className={accountRow} onClick={toggleTheme}>
                {getIsDark() ? <Sun className="size-[14px]" /> : <Moon className="size-[14px]" />}{tr("preferences.widgetThemeToggle")}
                <span className="ml-auto text-[11px] text-muted-foreground/75">{tr(getIsDark() ? "preferences.modeDark" : "preferences.modeLight")}</span>
              </DropdownMenuItem>}
              {widget.language === "user-menu" && <DropdownMenuItem className={accountRow}
                onClick={() => setLocale(LOCALES[(LOCALES.findIndex(l => l.value === locale) + 1) % LOCALES.length].value)}>
                <Languages className="size-[14px]" />{LOCALES.find(l => l.value === locale)?.label}
              </DropdownMenuItem>}
            </DropdownMenuGroup>
            {menu.entries.includes("logout") && <>
              <DropdownMenuSeparator className="mx-[14px] my-0 bg-border/60" />
              <DropdownMenuGroup className="pt-[6px] pb-[8px]">
                <DropdownMenuItem variant="destructive" className={`${accountRow} data-[variant=destructive]:focus:bg-accent dark:data-[variant=destructive]:focus:bg-accent`} onClick={logout}>
                  <LogOut className="size-[14px]" />{tr("layout.logout")}
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </>}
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
