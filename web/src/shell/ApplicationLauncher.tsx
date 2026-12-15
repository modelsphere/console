import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "react-router";
import { Check, LayoutGrid, Search, X } from "lucide-react";
import {
  Button,
  cn,
  EmptyState,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@modelsphere/ui";
import { useT } from "./i18n";
import { activeApplication, type ApplicationItem } from "./applications";
import "./application-launcher.css";

const TRIGGER_ID = "application-launcher-trigger";
const PANEL_ID = "application-launcher-panel";
const TITLE_ID = "application-launcher-title";

export function isLauncherShortcut(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing" | "repeat">,
): boolean {
  return !event.isComposing && !event.repeat && !event.altKey && !event.shiftKey
    && (event.metaKey || event.ctrlKey) && event.key === "/";
}

export function filterApplications(
  items: ApplicationItem[],
  query: string,
  labelFor: (item: ApplicationItem) => string,
): ApplicationItem[] {
  const search = query.trim().toLocaleLowerCase();
  if (!search) return items;
  return items.filter(item =>
    `${labelFor(item)} ${item.label} ${item.id}`.toLocaleLowerCase().includes(search),
  );
}

export function ApplicationLauncher({ items, className }: { items: ApplicationItem[]; className?: string }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [modifier, setModifier] = useState("Ctrl");
  const [panelTop, setPanelTop] = useState<number | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const { pathname } = useLocation();
  const t = useT("shell");

  const available = items.filter(item => item.launcher !== false);
  const enabled = available.some(item => item.id !== "console");

  const syncHeaderBottom = useCallback(() => {
    const header = triggerRef.current?.closest("header");
    setPanelTop(header ? Math.round(header.getBoundingClientRect().bottom) : null);
  }, []);

  const close = useCallback((restoreFocus = false) => {
    setOpen(false);
    setQuery("");
    if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus());
  }, []);

  const toggle = useCallback(() => {
    setOpen(prev => {
      if (prev) {
        setQuery("");
        return false;
      }
      syncHeaderBottom();
      return true;
    });
  }, [syncHeaderBottom]);

  useEffect(() => {
    setModifier(/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl");
  }, []);

  useEffect(() => {
    setOpen(false);
    setQuery("");
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    syncHeaderBottom();
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    const onResize = () => syncHeaderBottom();
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      close(true);
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("keydown", onEscape);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", onEscape);
    };
  }, [open, syncHeaderBottom, close]);

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isLauncherShortcut(event)) return;
      const target = event.target;
      // Preserve comment/editing shortcuts inside code editors, terminals, and textareas.
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest(".monaco-editor, .cm-editor, .xterm, textarea"))) {
        return;
      }
      event.preventDefault();
      if (open) close(true);
      else toggle();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, open, close, toggle]);

  if (!enabled) return null;

  const activeID = activeApplication(items, pathname);
  const labelFor = (item: ApplicationItem) => t(`${item.ns}:scope.${item.scope}`, { defaultValue: item.label });
  const current = items.find(item => item.id === activeID);
  const currentLabel = current ? labelFor(current) : undefined;
  const triggerLabel = currentLabel ? `${t("applications.title")}: ${currentLabel}` : t("applications.title");
  const buttonLabel = open ? t("preferences.close") : triggerLabel;
  const visible = filterApplications(available, query, labelFor);
  const panelStyle = panelTop !== null ? ({ "--launcher-top": `${panelTop}px` } as CSSProperties) : undefined;

  return (
    <>
      <button
        ref={triggerRef}
        id={TRIGGER_ID}
        type="button"
        onClick={toggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? PANEL_ID : undefined}
        aria-label={buttonLabel}
        title={buttonLabel}
        aria-keyshortcuts="Meta+/ Control+/"
        data-open={open ? "true" : "false"}
        className={cn("ms-app-launcher-trigger", className)}
      >
        <LayoutGrid aria-hidden data-visible={open ? "false" : "true"} className="ms-app-launcher-trigger-icon size-4" />
        <X aria-hidden data-visible={open ? "true" : "false"} className="ms-app-launcher-trigger-icon size-4" />
      </button>

      {open && typeof document !== "undefined" && createPortal(
        <div
          id={PANEL_ID}
          role="dialog"
          aria-modal="false"
          aria-labelledby={TITLE_ID}
          style={panelStyle}
          className="ms-app-launcher-panel"
        >
          <div className="ms-app-launcher-header">
            <div className="ms-app-launcher-inner flex flex-col gap-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <h2 id={TITLE_ID} className="text-base font-medium leading-none">{t("applications.title")}</h2>
                  {currentLabel && <span className="truncate border-l pl-3 text-muted-foreground">{currentLabel}</span>}
                </div>
                <Button type="button" variant="ghost" size="icon-sm" aria-label={t("preferences.close")} onClick={() => close(true)}>
                  <X className="size-4" />
                </Button>
              </div>
              <InputGroup className="h-10 border-transparent bg-muted/50 shadow-none">
                <InputGroupAddon className="pl-3">
                  <Search className="size-4" />
                </InputGroupAddon>
                <InputGroupInput
                  ref={inputRef}
                  value={query}
                  onChange={event => setQuery(event.target.value)}
                  aria-label={t("applications.searchPlaceholder")}
                  placeholder={t("applications.searchPlaceholder")}
                />
                {query && (
                  <InputGroupAddon align="inline-end">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("applications.clearSearch")}
                      onClick={() => { setQuery(""); inputRef.current?.focus(); }}
                    >
                      <X className="size-4" />
                    </Button>
                  </InputGroupAddon>
                )}
              </InputGroup>
            </div>
          </div>

          <div className="ms-app-launcher-body">
            <div className="ms-app-launcher-inner">
              {visible.length === 0 ? (
                <EmptyState
                  situation="noMatch"
                  title={t("applications.noMatches")}
                  onClearFilters={() => { setQuery(""); inputRef.current?.focus(); }}
                />
              ) : (
                <nav aria-label={t("applications.title")} className="ms-app-launcher-grid">
                  {visible.map(item => {
                    const Icon = item.icon;
                    const active = item.id === activeID;
                    const label = labelFor(item);
                    return (
                      <Link
                        key={item.id}
                        to={item.to}
                        onClick={() => close(false)}
                        aria-current={active ? "true" : undefined}
                        data-active={active ? "true" : undefined}
                        className="ms-app-launcher-tile"
                      >
                        <span className="ms-app-launcher-icon-box">
                          <Icon className="ms-app-launcher-glyph size-7 stroke-[1.5]" aria-hidden />
                        </span>
                        <span className="line-clamp-2 text-center font-medium leading-5">{label}</span>
                        {active && <Check aria-hidden className="ms-app-launcher-check size-3.5" />}
                      </Link>
                    );
                  })}
                </nav>
              )}
            </div>
          </div>

          <div data-slot="launcher-shortcuts" className="ms-app-launcher-footer">
            <div className="ms-app-launcher-inner ms-app-launcher-footer-inner">
              <span className="inline-flex items-center gap-1.5">
                <kbd className="ms-app-launcher-kbd">Esc</kbd>
                {t("preferences.close")}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-flex items-center gap-1">
                  <kbd className="ms-app-launcher-kbd">{modifier}</kbd>
                  <kbd className="ms-app-launcher-kbd">/</kbd>
                </span>
                {t("applications.toggleShortcut")}
              </span>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
