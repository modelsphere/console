import { Fragment, useEffect, useId, useRef, useState } from "react";
import { Link, NavLink, useLocation } from "react-router";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuLinkItem, DropdownMenuTrigger } from "@modelsphere/ui";
import { hasSidebarSub, usePreferences, useShellTheme } from "./theme";
import { ChevronRight } from "lucide-react";
import { activeGroupKey, activeNavItem, flattenNavItems, type NavGroup, type NavItem } from "./module";
import { navLabel, useT } from "./i18n";

const ITEM_BASE = "flex items-center gap-3 rounded-lg px-3 text-sm transition-colors";
const itemSize = (board: boolean) => (board ? "py-2.5 font-medium" : "py-2");
const ITEM_IDLE = "text-sidebar-foreground/85 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground";
const ITEM_ACTIVE = "bg-primary/10 text-primary";

// Accordion mode initially opens the group containing the current route.
export function Sidebar({ groups, collapsed, board = false, accordion = true, collapsedShowTitle = false, flattenOnCollapse = false }: { groups: NavGroup[]; collapsed: boolean; board?: boolean; accordion?: boolean; collapsedShowTitle?: boolean; flattenOnCollapse?: boolean }) {
  const { pathname } = useLocation();
  const activeGroup = activeGroupKey(groups, pathname);
  const activeItem = activeNavItem(groups.flatMap(group => group.items), pathname);
  const firstGroup = groups.find(group => group.title);
  const firstGroupKey = firstGroup ? (firstGroup.id ?? firstGroup.title) : undefined;
  const userToggled = useRef(false);
  const [open, setOpen] = useState<string | undefined>(activeGroup ?? firstGroupKey);
  const shown = open ?? activeGroup;
  const [openGroups, setOpenGroups] = useState(() => new Set(shown ? [shown] : []));
  useEffect(() => { if (activeGroup) setOpenGroups(prev => new Set(prev).add(activeGroup)); }, [activeGroup]);
  // On routes outside any group (e.g. "/"), follow the first titled group as async
  // plugins register earlier sections until the user toggles a group manually.
  useEffect(() => {
    if (activeGroup || userToggled.current || !firstGroupKey) return;
    setOpen(firstGroupKey);
    setOpenGroups(new Set([firstGroupKey]));
  }, [activeGroup, firstGroupKey]);
  const toggleGroup = (key: string) => {
    userToggled.current = true;
    if (accordion) setOpen(shown === key ? "" : key);
    else setOpenGroups(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  // Navigating into another module (a link, the back button) opens its group.
  useEffect(() => {
    if (activeGroup) setOpen(activeGroup);
  }, [activeGroup]);

  if (collapsed) {
    return (
      <div className="space-y-1">
        {groups.map((group, index) => flattenOnCollapse ? (
          <div key={group.id ?? index} className="mb-1 space-y-0.5">
            {flattenNavItems(group.items).map(item => (
              <MenuLink key={item.to} item={item} active={item === activeItem} showTitle={collapsedShowTitle} iconOnly />
            ))}
          </div>
        ) : (
          <CollapsedGroup key={group.id ?? index} group={group} activeItem={activeItem} showTitle={collapsedShowTitle} />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-1">
      {groups.map((group, index) =>
        !group.title ? (
          <div key={index} className="mb-1 space-y-0.5">
            <SidebarItems items={group.items} activeItem={activeItem} board={board} />
          </div>
        ) : (
          <SidebarGroup key={group.id ?? group.title} group={group} board={board}
            expanded={accordion ? shown === (group.id ?? group.title) : openGroups.has(group.id ?? group.title)} activeItem={activeItem} onToggle={() => toggleGroup(group.id ?? group.title!)} />
        ),
      )}
    </div>
  );
}

function CollapsedGroup({ group, activeItem, showTitle }: { group: NavGroup; activeItem?: NavItem; showTitle: boolean }) {
  const t = useT("shell");
  const { theme } = usePreferences();
  const tone = useShellTheme(hasSidebarSub(theme.layout) ? "sidebar-sub" : "sidebar");
  const items = flattenNavItems(group.items);
  const first = items[0];
  if (!first) return null;
  const Icon = group.icon ?? first.icon;
  const label = group.title ? navLabel(t, group.ns, "group", group.title, group.title) : navLabel(t, first.ns, "menu", first.key, first.label, first.i18nKey);
  const active = activeItem && items.includes(activeItem);
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger openOnHover delay={0} closeDelay={100} title={label} aria-label={label}
        className={`flex w-full flex-col items-center justify-center rounded-lg transition-colors ${showTitle ? "gap-1 py-1.5" : "py-2.5"} ${active ? ITEM_ACTIVE : "text-muted-foreground/50 hover:bg-accent hover:text-muted-foreground"}`}>
        <Icon className="size-4 shrink-0" />
        {showTitle && <span className="w-full truncate px-0.5 text-center text-xs leading-tight">{label}</span>}
      </DropdownMenuTrigger>
      <DropdownMenuContent side="right" align="start" sideOffset={4} style={tone.style}
        className={`${tone.className} min-w-[160px] rounded-lg border border-border px-0 py-1 shadow-lg ring-0`}>
        <DropdownMenuGroup>
          {group.title && <DropdownMenuLabel className="px-3 py-1.5 text-xs font-medium text-muted-foreground/50">{label}</DropdownMenuLabel>}
          {items.map(item => {
            const ItemIcon = item.icon;
            const selected = item === activeItem;
            return (
              <DropdownMenuLinkItem key={item.to} render={<Link to={item.to} aria-current={selected ? "page" : false} />} closeOnClick
                className={`gap-2 whitespace-nowrap rounded-none px-3 py-2 text-sm ${selected ? "bg-primary/10 font-medium text-primary focus:bg-primary/10 focus:text-primary" : "text-muted-foreground"}`}>
                <ItemIcon className={`size-4 ${selected ? "text-primary" : "text-muted-foreground/50"}`} />
                {navLabel(t, item.ns, "menu", item.key, item.label, item.i18nKey)}
              </DropdownMenuLinkItem>
            );
          })}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SidebarGroup({ group, board, expanded, activeItem, onToggle }: { group: NavGroup; board: boolean; expanded: boolean; activeItem?: NavItem; onToggle: () => void }) {
  const t = useT("shell");
  const Icon = group.icon ?? flattenNavItems(group.items)[0]?.icon;
  return (
    <div className="mb-1">
      <button type="button" onClick={onToggle} aria-expanded={expanded}
        className={`flex w-full items-center justify-between rounded-lg px-3 text-sm transition-colors ${itemSize(board)} ${ITEM_IDLE}`}>
        <span className="flex min-w-0 items-center gap-3">
          {Icon && <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />}
          <span className="truncate">{navLabel(t, group.ns, "group", group.title!, group.title!)}</span>
        </span>
        <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-muted-foreground/70 transition-transform duration-200 ${expanded ? "rotate-90" : ""}`} />
      </button>
      <div className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`} inert={!expanded}>
        <div className="overflow-hidden">
          <div className="mt-0.5 space-y-0.5 pl-4"><SidebarItems items={group.items} activeItem={activeItem} board={board} /></div>
        </div>
      </div>
    </div>
  );
}

function SidebarItems({ items, activeItem, board }: { items: NavItem[]; activeItem?: NavItem; board: boolean }) {
  const t = useT("shell");
  return items.map((item, index) => (
    <Fragment key={item.to}>
      {item.group && item.group !== items[index - 1]?.group && (
        <div className="px-3 pt-3 pb-1 text-xs font-medium text-muted-foreground">
          {navLabel(t, item.ns, "group", item.group, item.group)}
        </div>
      )}
      <MenuBranch item={item} activeItem={activeItem} board={board} />
    </Fragment>
  ));
}

function MenuBranch({ item, activeItem, board }: { item: NavItem; activeItem?: NavItem; board: boolean }) {
  const t = useT("shell");
  const id = useId();
  const descendantActive = flattenNavItems(item.children ?? []).some(child => child === activeItem);
  const [open, setOpen] = useState(descendantActive);
  useEffect(() => { if (descendantActive) setOpen(true); }, [descendantActive, activeItem?.to]);
  if (!item.children?.length) return <MenuLink item={item} active={item === activeItem} board={board} />;
  const label = navLabel(t, item.ns, "menu", item.key, item.label, item.i18nKey);
  return (
    <div>
      <div className="flex items-center gap-1 [&>a]:min-w-0 [&>a]:flex-1">
        <MenuLink item={item} active={item === activeItem} board={board} />
        <button type="button" aria-label={label} aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}
          className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent">
          <ChevronRight className={`size-4 transition-transform ${open ? "rotate-90" : ""}`} />
        </button>
      </div>
      <div id={id} hidden={!open} className="ml-4 space-y-0.5 border-l border-border pl-2">
        <SidebarItems items={item.children} activeItem={activeItem} board={board} />
      </div>
    </div>
  );
}

function MenuLink({ item, active, iconOnly = false, board = false, showTitle = false }: { item: NavItem; active: boolean; iconOnly?: boolean; board?: boolean; showTitle?: boolean }) {
  const t = useT("shell");
  const { to, icon: Icon } = item;
  const label = navLabel(t, item.ns, "menu", item.key, item.label, item.i18nKey);
  return (
    <NavLink
      to={to}
      end={to === "/"}
      aria-current={active ? "page" : false}
      title={iconOnly ? label : undefined}
      aria-label={iconOnly ? label : undefined}
      className={
        iconOnly
          ? `flex w-full flex-col items-center justify-center rounded-lg transition-colors ${showTitle ? "gap-1 py-1.5" : "py-2.5"} ${active ? ITEM_ACTIVE : "text-muted-foreground hover:bg-accent hover:text-foreground"}`
          : `${ITEM_BASE} ${itemSize(board)} ${active ? `${ITEM_ACTIVE} font-medium` : ITEM_IDLE}`
      }
    >
      <Icon className={`h-4 w-4 shrink-0 ${active ? "text-primary" : "text-muted-foreground"}`} />
      {iconOnly && showTitle && <span className="w-full truncate px-0.5 text-center text-xs leading-tight">{label}</span>}
      {!iconOnly && <span className="truncate">{label}</span>}
    </NavLink>
  );
}
