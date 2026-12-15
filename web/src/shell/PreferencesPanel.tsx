"use client"

import React from 'react'
import { Sun, Moon, Monitor, X, Info, Pipette, RotateCcw, Copy } from 'lucide-react'
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog'
import {
  Button,

  NumberField,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Tabs,
  Textarea,
  TabsContent,
  TabsList,
  TabsTrigger,
  SegmentedControl,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@modelsphere/ui'
import { buildPrimaryTheme } from '@modelsphere/ui'

import { cn } from '@modelsphere/ui'
import { useT } from './i18n'

import { LocaleSwitch } from './LocaleSwitch'
import { copyPreferencesDiff } from './theme/copy'
import {
  BUILT_IN_THEMES,

  RADIUS_STEPS,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_STEP,
  WATERMARK_OPACITY_STEPS,
  WIDGET_ITEMS,
  hasSidebarSub,
  resetPreferences,
  updatePreferences,
  usePreferences,
  type LayoutType,
  type ThemeMode,
  type WidgetPlacement,
} from './theme'
import { effectivePalette, hasFixedChrome, hasShellBoard } from './theme/layout-traits'

const NavBar = ({ w = 'w-full' }: { w?: string }) => (
  <div className={cn('h-[3px] rounded-[1px] bg-primary-foreground/70', w)} />
)

const MenuBar = ({ w = 'w-full' }: { w?: string }) => (
  <div className={cn('h-[3px] rounded-[1px] bg-muted-foreground/40', w)} />
)

const Card = ({ className }: { className?: string }) => (
  <div className={cn('rounded-[1px] bg-muted-foreground/15', className)} />
)

const Logo = ({ onPrimary }: { onPrimary?: boolean }) => (
  <div
    className={cn(
      'h-[7px] w-[7px] shrink-0 rounded-[2px]',
      onPrimary ? 'bg-primary-foreground' : 'bg-primary'
    )}
  />
)

const ContentCol = ({ withHeader }: { withHeader?: boolean }) => (
  <div className="flex flex-1 flex-col gap-[4px] bg-muted/40 p-[4px]">
    {withHeader && (
      <div className="flex h-[9px] items-center gap-[3px] rounded-[2px] bg-background px-[3px]">
        <MenuBar w="w-[9px]" />
        <MenuBar w="w-[7px]" />
      </div>
    )}
    <div className="flex flex-1 gap-[4px]">
      <Card className="flex-1" />
      <Card className="flex-1" />
    </div>
    <Card className="h-[11px] w-full" />
  </div>
)

const SecondaryCol = ({ withTitle }: { withTitle?: boolean }) => (
  <div className="flex w-[22px] flex-col gap-[4px] bg-muted/70 p-[4px]">
    {withTitle && <MenuBar w="w-[13px]" />}
    <MenuBar />
    <MenuBar w="w-[10px]" />
    <MenuBar w="w-[11px]" />
  </div>
)

function LayoutThumb({ variant }: { variant: LayoutType }) {

  const rail = (withLogo?: boolean) => (
    <div className="flex w-[13px] flex-col items-center gap-[4px] bg-primary py-[4px]">
      {withLogo && <Logo onPrimary />}
      <div className="h-[6px] w-[6px] rounded-[2px] bg-primary-foreground/80" />
      <div className="h-[6px] w-[6px] rounded-[2px] bg-primary-foreground/40" />
      <div className="h-[6px] w-[6px] rounded-[2px] bg-primary-foreground/40" />
    </div>
  )

  const frame = 'flex h-[64px] w-[100px] overflow-hidden rounded-[4px] ring-1 ring-border'

  if (variant === 'mixed-nav') {

    return (
      <div className={cn(frame, 'flex-col')}>
        <div className="flex h-[13px] shrink-0 items-center gap-[4px] bg-primary px-[4px]">
          <Logo onPrimary />
          <NavBar w="w-[12px]" />
          <NavBar w="w-[9px]" />
          <NavBar w="w-[10px]" />
        </div>
        <div className="flex flex-1">
          <SecondaryCol />
          <ContentCol />
        </div>
      </div>
    )
  }

  if (variant === 'minimal') {

    return (
      <div className={cn(frame, 'flex bg-surface-page')}>
        <SecondaryCol />
        <div className="m-[3px] ml-0 flex flex-1 flex-col overflow-hidden rounded-[3px] bg-card">
          <div className="flex h-[11px] shrink-0 items-center gap-[3px] border-b border-border px-[3px]">
            <div className="size-[5px] shrink-0 rounded-[1px] border border-muted-foreground/40" />
            <NavBar w="w-[10px]" />
            <NavBar w="w-[8px]" />
          </div>
          <div className="flex-1 p-[3px]">
            <div className="h-[3px] w-[70%] rounded-full bg-muted-foreground/20" />
          </div>
        </div>
      </div>
    )
  }

  if (variant === 'sidebar-header-mixed-nav') {

    return (
      <div className={cn(frame, 'flex')}>
        <div className="flex w-[11px] flex-col items-center gap-[4px] bg-muted py-[4px]">
          <div className="h-[5px] w-[5px] rounded-[1px] bg-primary" />
          <div className="h-[5px] w-[5px] rounded-[1px] bg-primary/70" />
          <div className="h-[5px] w-[5px] rounded-[1px] bg-muted-foreground/30" />
        </div>
        <SecondaryCol withTitle />
        <div className="flex flex-1 flex-col">
          <div className="flex h-[13px] shrink-0 items-center gap-[4px] bg-primary px-[4px]">
            <NavBar w="w-[12px]" />
            <NavBar w="w-[9px]" />
            <NavBar w="w-[10px]" />
          </div>
          <ContentCol />
        </div>
      </div>
    )
  }

  if (variant === 'header-mixed-nav') {

    return (
      <div className={cn(frame, 'flex-col')}>
        <div className="flex h-[13px] shrink-0 items-center gap-[4px] bg-primary px-[4px]">
          <Logo onPrimary />
          <NavBar w="w-[12px]" />
          <NavBar w="w-[9px]" />
          <NavBar w="w-[10px]" />
        </div>
        <div className="flex flex-1">
          <div className="flex w-[11px] flex-col items-center gap-[4px] bg-muted py-[4px]">
            <div className="h-[5px] w-[5px] rounded-[1px] bg-primary/70" />
            <div className="h-[5px] w-[5px] rounded-[1px] bg-muted-foreground/30" />
            <div className="h-[5px] w-[5px] rounded-[1px] bg-muted-foreground/30" />
          </div>
          <SecondaryCol />
          <ContentCol />
        </div>
      </div>
    )
  }

  if (variant === 'classic') {

    return (
      <div className={cn(frame, 'flex-col')}>
        <div className="flex h-[13px] shrink-0 items-center gap-[4px] bg-primary px-[4px]">
          <Logo onPrimary />
          <NavBar w="w-[12px]" />
          <NavBar w="w-[9px]" />
          <NavBar w="w-[10px]" />
        </div>
        <div className="flex flex-1 gap-[4px] bg-muted/40 p-[4px]">
          <div className="flex w-[20px] flex-col gap-[4px] rounded-[2px] border border-border bg-background p-[3px]">
            <MenuBar />
            <MenuBar w="w-[9px]" />
            <MenuBar w="w-[10px]" />
          </div>
          <div className="flex flex-1 flex-col gap-[4px]">
            <div className="flex flex-1 gap-[4px]">
              <Card className="flex-1" />
              <Card className="flex-1" />
            </div>
            <Card className="h-[11px] w-full" />
          </div>
        </div>
      </div>
    )
  }

  if (variant === 'vertical-two-column-nav') {

    return (
      <div className={cn(frame, 'flex-col')}>
        <div className="flex h-[13px] shrink-0 items-center gap-[4px] bg-background px-[4px] ring-1 ring-inset ring-border">
          <Logo />
          <div className="flex-1" />
          <MenuBar w="w-[9px]" />
        </div>
        <div className="flex flex-1">
          {rail()}
          <SecondaryCol />
          <ContentCol />
        </div>
      </div>
    )
  }

  return (
    <div className={frame}>
      {rail(true)}
      <SecondaryCol withTitle />
      <ContentCol withHeader />
    </div>
  )
}

// Layout switching is locked to mixed-nav for now; keep the switcher code gated so it can be restored cleanly later.
const SHOW_LAYOUT_SWITCHER = false

const LAYOUTS: { value: LayoutType; labelKey: string; hintKey: string }[] = [
  { value: 'mixed-nav', labelKey: 'preferences.layoutMixedNav', hintKey: 'preferences.layoutMixedNavTip' },
  { value: 'classic', labelKey: 'preferences.layoutClassic', hintKey: 'preferences.layoutClassicTip' },
  { value: 'vertical-two-column-nav', labelKey: 'preferences.layoutTwoColumn', hintKey: 'preferences.layoutTwoColumnTip' },
  { value: 'sidebar-mixed-nav', labelKey: 'preferences.layoutSidebarTwoColumn', hintKey: 'preferences.layoutSidebarTwoColumnTip' },
  { value: 'header-mixed-nav', labelKey: 'preferences.layoutMixedTwoColumn', hintKey: 'preferences.layoutMixedTwoColumnTip' },
  { value: 'sidebar-header-mixed-nav', labelKey: 'preferences.layoutSidebarMixedTwoColumn', hintKey: 'preferences.layoutSidebarMixedTwoColumnTip' },
  { value: 'minimal', labelKey: 'preferences.layoutMinimal', hintKey: 'preferences.layoutMinimalTip' },
]

/** Non-modal so appearance changes can be previewed on the current page while the panel is open. */
export function PreferencesPanel({
  open,
  onOpenChange,
  collapsed,
  onCollapsedChange,
}: {
  collapsed: boolean
  onCollapsedChange: (value: boolean) => void
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const t = useT('shell')
  const [copyStatus, setCopyStatus] = React.useState('')
  const prefs = usePreferences()
  React.useEffect(() => { setCopyStatus('') }, [prefs, open])
  const { theme, sidebar, general, widget } = prefs

  const chromeFixed = hasFixedChrome(theme.layout)

  const boardLayout = hasShellBoard(theme.layout)

  const MODES: { value: ThemeMode; icon: typeof Sun; label: string }[] = [
    { value: 'light', icon: Sun, label: t('preferences.modeLight') },
    { value: 'dark', icon: Moon, label: t('preferences.modeDark') },
    { value: 'auto', icon: Monitor, label: t('preferences.modeAuto') },
  ]

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange} modal={false}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Popup
          className={cn(
            'fixed inset-y-0 right-0 z-50 flex w-[400px] max-w-full flex-col',
            'border-l bg-background shadow-lg',
            'data-open:animate-in data-closed:animate-out',
            'data-open:slide-in-from-right data-closed:slide-out-to-right',
            'data-closed:duration-200 data-open:duration-300'
          )}

        >
          <div className="flex items-start justify-between border-b px-4 py-4">
            <div className="space-y-1">
              <DialogPrimitive.Title className="text-lg font-medium text-foreground">
                {t('preferences.title')}
              </DialogPrimitive.Title>
              <DialogPrimitive.Description className="text-xs text-muted-foreground">
                {t('preferences.subtitle')}
              </DialogPrimitive.Description>
            </div>
            <DialogPrimitive.Close
              className="rounded-sm text-muted-foreground opacity-70 transition-opacity hover:opacity-100 focus:outline-hidden focus:ring-2 focus:ring-ring focus:ring-offset-2"
              aria-label={t('preferences.close')}
            >
              <X className="h-4 w-4" />
            </DialogPrimitive.Close>
          </div>
          <Tabs defaultValue="appearance" className="flex min-h-0 flex-1 flex-col">
            <TabsList className="mx-4 mt-3 grid w-auto grid-cols-3">
              <TabsTrigger className="data-active:text-primary" value="appearance">{t('preferences.tabAppearance')}</TabsTrigger>
              <TabsTrigger className="data-active:text-primary" value="layout">{t('preferences.tabLayout')}</TabsTrigger>
              <TabsTrigger className="data-active:text-primary" value="general">{t('preferences.tabGeneral')}</TabsTrigger>
            </TabsList>
            <TabsContent value="appearance" className="mt-0 flex-1 overflow-auto px-4 py-1">
            <Block title={t('preferences.themeMode')}>
              <div className="flex flex-wrap justify-between gap-y-3">
                {MODES.map(({ value, icon, label }) => (
                  <OutlineBox
                    key={value}
                    active={theme.mode === value}
                    label={label}
                    onClick={() => updatePreferences({ theme: { mode: value } })}
                  >
                    {React.createElement(icon, { className: "size-5" })}
                  </OutlineBox>
                ))}
              </div>
              <TooltipProvider delay={200}>
              <div className="mt-6 space-y-1">
                <SwitchRow
                  label={t('preferences.semiDarkHeader')}
                  hint={chromeFixed ? t('preferences.chromeFixedInMinimal') : undefined}
                  checked={theme.semiDarkHeader}
                  disabled={theme.mode === 'dark' || chromeFixed}
                  onChange={(v) => updatePreferences({ theme: { semiDarkHeader: v } })}
                />
                <SwitchRow
                  label={t('preferences.semiDarkSidebar')}
                  hint={chromeFixed ? t('preferences.chromeFixedInMinimal') : undefined}
                  checked={theme.semiDarkSidebar}
                  disabled={theme.mode === 'dark' || chromeFixed}
                  onChange={(v) => updatePreferences({ theme: { semiDarkSidebar: v } })}
                />
                <SwitchRow
                  label={t('preferences.semiDarkSidebarSub')}
                  hint={t('preferences.semiDarkSidebarSubTip')}
                  checked={theme.semiDarkSidebarSub}
                  disabled={
                    theme.mode === 'dark' ||
                    chromeFixed ||
                    !theme.semiDarkSidebar ||
                    !hasSidebarSub(theme.layout)
                  }
                  onChange={(v) => updatePreferences({ theme: { semiDarkSidebarSub: v } })}
                />
              </div>
              </TooltipProvider>
            </Block>
            <Block title={t('preferences.builtinTheme')}>
              <div className="flex flex-wrap justify-between gap-y-3">
                {BUILT_IN_THEMES.map((bt) => (
                  <OutlineBox
                    key={bt.key}
                    active={theme.primary === bt.key}
                    label={t(`preferences.colors.${bt.key}`)}
                    onClick={() => updatePreferences({ theme: { primary: bt.key } })}
                  >
                    <span
                      className="size-5 rounded-md"
                      style={{ backgroundColor: bt.swatch }}
                    />
                  </OutlineBox>
                ))}
                <CustomColorBox
                  active={theme.primary === 'custom'}
                  label={t('preferences.customColor')}
                  value={theme.primaryCustomHex}
                />
              </div>
            </Block>
            <Block title={t('preferences.radius')}>
              <SegmentedControl
                options={RADIUS_STEPS.map((r) => ({ value: String(r), label: String(r) }))}
                value={String(theme.radius)}
                onValueChange={(v) =>
                  v != null && updatePreferences({ theme: { radius: Number(v) } })
                }
              />
            </Block>
            <Block title={t('preferences.density')}>
              <div className="flex flex-col gap-3">
                <SegmentedControl
                  value={theme.density ?? 'default'}
                  onValueChange={(v) =>
                    updatePreferences({ theme: { density: v as typeof theme.density } })
                  }
                  options={[
                    { value: 'compact', label: t('preferences.densityCompact') },
                    { value: 'default', label: t('preferences.densityDefault') },
                    { value: 'comfortable', label: t('preferences.densityComfortable') },
                    { value: 'loose', label: t('preferences.densityLoose') },
                  ]}
                />
                <div className="text-xs text-muted-foreground">{t('preferences.densityTip')}</div>
              </div>
            </Block>
            <Block title={t('preferences.accessibility')}>
              <TooltipProvider delay={200}>
              <div className="space-y-1">
                <SwitchRow
                  label={t('preferences.colorWeak')}
                  hint={t('preferences.colorWeakTip')}
                  checked={theme.colorWeak}
                  onChange={(v) => updatePreferences({ theme: { colorWeak: v } })}
                />
                <SwitchRow
                  label={t('preferences.grayscale')}
                  hint={t('preferences.grayscaleTip')}
                  checked={theme.grayscale}
                  onChange={(v) => updatePreferences({ theme: { grayscale: v } })}
                />
              </div>
              </TooltipProvider>
            </Block>
            </TabsContent>
            <TabsContent value="layout" className="mt-0 flex-1 overflow-auto px-4 py-1">
            {SHOW_LAYOUT_SWITCHER && (
            <Block title={t('preferences.layout')}>
              <TooltipProvider delay={200}>
              <div className="grid grid-cols-3 justify-items-center gap-x-2 gap-y-3">
                {LAYOUTS.map(({ value, labelKey, hintKey }) => (
                  <OutlineBox
                    key={value}
                    active={theme.layout === value}
                    label={t(labelKey)}
                    hint={t(hintKey)}
                    onClick={() =>
                      updatePreferences({

                        theme: { layout: value },
                      })
                    }
                    fit
                  >
                    <LayoutThumb variant={value} />
                  </OutlineBox>
                ))}
              </div>
              </TooltipProvider>
            </Block>
            )}
            {SHOW_LAYOUT_SWITCHER && boardLayout && (
            <Block title={t('preferences.palette')}>
              <TooltipProvider delay={200}>
                <div className="grid grid-cols-3 justify-items-center gap-x-2 gap-y-3">
                  <OutlineBox
                    active={effectivePalette(theme.palette, theme.layout) === 'minimal'}
                    label={t('preferences.paletteMinimal')}
                    hint={t('preferences.paletteMinimalTip')}
                    onClick={() => updatePreferences({ theme: { palette: 'minimal' } })}
                    fit
                  >
                    <PaletteThumb variant="minimal" />
                  </OutlineBox>
                  <OutlineBox
                    active={effectivePalette(theme.palette, theme.layout) === 'minimal-white'}
                    label={t('preferences.paletteMinimalWhite')}
                    hint={t('preferences.paletteMinimalWhiteTip')}
                    onClick={() => updatePreferences({ theme: { palette: 'minimal-white' } })}
                    fit
                  >
                    <PaletteThumb variant="minimal-white" />
                  </OutlineBox>
                  <OutlineBox
                    active={effectivePalette(theme.palette, theme.layout) === 'minimal-gradient'}
                    label={t('preferences.paletteMinimalGradient')}
                    hint={t('preferences.paletteMinimalGradientTip')}
                    onClick={() => updatePreferences({ theme: { palette: 'minimal-gradient' } })}
                    fit
                  >
                    <PaletteThumb variant="minimal-gradient" />
                  </OutlineBox>
                  <OutlineBox
                    active={effectivePalette(theme.palette, theme.layout) === 'minimal-primary'}
                    label={t('preferences.paletteMinimalPrimary')}
                    hint={t('preferences.paletteMinimalPrimaryTip')}
                    onClick={() => updatePreferences({ theme: { palette: 'minimal-primary' } })}
                    fit
                  >
                    <PaletteThumb variant="minimal-primary" />
                  </OutlineBox>
                </div>
              </TooltipProvider>
            </Block>
            )}
            <Block title={t('preferences.pageBanner')}>
              <TooltipProvider delay={200}>
                <div className="space-y-1">
                  <SwitchRow
                    label={t('preferences.pageBannerEnabled')}
                    hint={t('preferences.pageBannerEnabledTip')}
                    checked={theme.pageBannerEnabled}
                    onChange={(v) => updatePreferences({ theme: { pageBannerEnabled: v } })}
                  />
                  <SwitchRow
                    label={t('preferences.pageBannerDescription')}
                    hint={t('preferences.pageBannerDescriptionTip')}
                    checked={theme.pageBannerDescription}
                    disabled={!theme.pageBannerEnabled}
                    onChange={(v) => updatePreferences({ theme: { pageBannerDescription: v } })}
                  />
                  <SwitchRow
                    label={t('preferences.pageBannerIcon')}
                    hint={t('preferences.pageBannerIconTip')}
                    checked={theme.pageBannerIcon}
                    disabled={!theme.pageBannerEnabled}
                    onChange={(v) => updatePreferences({ theme: { pageBannerIcon: v } })}
                  />
                </div>
              </TooltipProvider>
            </Block>
            <Block title={t('preferences.pageTabs')}>
              <TooltipProvider delay={200}>
                <div className="mb-2 px-2 text-sm text-muted-foreground">
                  {t('preferences.pageTabsForm')}
                </div>
                <div className="grid grid-cols-3 justify-items-center gap-x-2 gap-y-3 px-2">
                  <OutlineBox
                    active={(theme.pageTabsForm ?? 'line') === 'default'}
                    label={t('preferences.pageTabsFormDefault')}
                    hint={t('preferences.pageTabsFormTip')}
                    onClick={() => updatePreferences({ theme: { pageTabsForm: 'default' } })}
                    fit
                  >
                    <PageTabsThumb variant="default" />
                  </OutlineBox>
                  <OutlineBox
                    active={(theme.pageTabsForm ?? 'line') === 'line'}
                    label={t('preferences.pageTabsFormLine')}
                    onClick={() => updatePreferences({ theme: { pageTabsForm: 'line' } })}
                    fit
                  >
                    <PageTabsThumb variant="line" />
                  </OutlineBox>
                </div>
              </TooltipProvider>
            </Block>
            <Block title={t('preferences.sidebar')}>
              <TooltipProvider delay={200}>
              <div className="space-y-1">
                <SwitchRow
                  label={t('preferences.sidebarCollapsed')}
                  checked={collapsed}
                  onChange={onCollapsedChange}
                />
                <SwitchRow
                  label={t('preferences.sidebarCollapsedShowTitle')}
                  hint={t('preferences.sidebarCollapsedShowTitleTip')}
                  checked={sidebar.collapsedShowTitle}
                  disabled={!collapsed}
                  onChange={(v) => updatePreferences({ sidebar: { collapsedShowTitle: v } })}
                />
                <SwitchRow
                  label={t('preferences.sidebarAccordion')}
                  hint={t('preferences.sidebarAccordionTip')}
                  checked={sidebar.accordion}
                  onChange={(v) => updatePreferences({ sidebar: { accordion: v } })}
                />
              </div>
              </TooltipProvider>
              <div className="mt-3 flex items-center gap-2 px-2">
                <span
                  className={cn(
                    'shrink-0 text-sm',
                    collapsed ? 'text-muted-foreground/50' : 'text-foreground'
                  )}
                >
                  {t('preferences.sidebarWidth')}
                </span>
                <NumberField
                  value={sidebar.width}
                  onValueChange={(v) => updatePreferences({ sidebar: { width: v } })}
                  min={SIDEBAR_WIDTH_MIN}
                  max={SIDEBAR_WIDTH_MAX}
                  step={SIDEBAR_WIDTH_STEP}
                  disabled={collapsed}
                  className="w-full"
                  aria-label={t('preferences.sidebarWidth')}
                />
              </div>
            </Block>
            <Block title={t('preferences.widgets')}>
              <div className="space-y-2">
                {WIDGET_ITEMS.map((item) => (
                  <div key={item.key} className='flex items-center gap-2 px-2'>
                    <div className="flex flex-1 items-center gap-1">
                      <span className="text-sm text-foreground">{t(item.labelKey)}</span>
                    </div>
                    <Select
                      value={widget[item.key]}
                      items={[
                        { value: 'header', label: t('preferences.placementHeader') },
                        { value: 'user-menu', label: t('preferences.placementUserMenu') },
                        ...(item.key === 'themeSettings' ? [] : [{ value: 'hidden', label: t('preferences.placementHidden') }]),
                      ]}
                      onValueChange={(v) => { if (v == null) return; updatePreferences({ widget: { [item.key]: v as WidgetPlacement } }) }
                      }
                    >
                      <SelectTrigger aria-label={t(item.labelKey)} className="h-8 w-[128px] shrink-0 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="z-60">
                        <SelectItem value="header">{t('preferences.placementHeader')}</SelectItem>
                        <SelectItem value="user-menu">
                          {t('preferences.placementUserMenu')}
                        </SelectItem>
                        {item.key !== 'themeSettings' && <SelectItem value="hidden">{t('preferences.placementHidden')}</SelectItem>}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>
            </Block>
            </TabsContent>
            <TabsContent value="general" className="mt-0 flex-1 overflow-auto px-4 py-1">
            <Block title={t('preferences.language')}>
              <LocaleSwitch />
            </Block>
            <Block title={t('preferences.generalBehavior')}>
              <TooltipProvider delay={200}>
              <div className="space-y-1">
                <SwitchRow
                  label={t('preferences.dynamicTitle')}
                  hint={t('preferences.dynamicTitleTip')}
                  checked={general.dynamicTitle}
                  onChange={(v) => updatePreferences({ general: { dynamicTitle: v } })}
                />
                <SwitchRow
                  label={t('preferences.watermark')}
                  hint={t('preferences.watermarkTip')}
                  checked={general.watermark}
                  onChange={(v) => updatePreferences({ general: { watermark: v } })}
                />
              </div>
              </TooltipProvider>
              {general.watermark && (
                <div className="mt-3 space-y-3 pl-4 pr-2">
                  <div className="space-y-1.5">
                    <span className="text-sm text-foreground">
                      {t('preferences.watermarkText')}
                    </span>
                    <Textarea
                      value={general.watermarkText}
                      onChange={(e) =>
                        updatePreferences({ general: { watermarkText: e.target.value } })
                      }
                      placeholder={t('preferences.watermarkPlaceholder')}
                      rows={2}
                      className="resize-none text-sm"
                      aria-label={t('preferences.watermarkText')}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <span className="text-sm text-foreground">
                      {t('preferences.watermarkOpacity')}
                    </span>
                    <ToggleGroup
                      value={[String(general.watermarkOpacity)]}
                      onValueChange={(v) =>
                        v.length &&
                        updatePreferences({ general: { watermarkOpacity: Number(v[v.length - 1]) } })
                      }
                      className="grid grid-cols-3 gap-2"
                    >
                      {WATERMARK_OPACITY_STEPS.map((step) => (
                        <ToggleGroupItem
                          key={step.value}
                          value={String(step.value)}
                          className="h-9 rounded-sm border text-xs data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                        >
                          {t(step.labelKey)}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                  </div>
                </div>
              )}
            </Block>
            </TabsContent>
          </Tabs>
          <div className="flex gap-2 border-t px-4 py-3">
            <Button variant="outline" size="sm" className="h-8 flex-1" onClick={resetPreferences}>
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
              {t('preferences.reset')}
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-8 flex-1"
              aria-label={t("preferences.copy")}
              onClick={async () => setCopyStatus(t(await copyPreferencesDiff() ? "preferences.copied" : "preferences.copyFailed"))}
            >
              <Copy className="mr-1.5 h-3.5 w-3.5" />
              <span role='status'>{copyStatus || t('preferences.copy')}</span>
            </Button>
          </div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

function SwitchRow({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string

  hint?: string
  checked: boolean
  disabled?: boolean
  onChange: (v: boolean) => void
}) {
  return (
    <div
      className={cn(
        'flex items-center justify-between rounded-md px-2 py-1.5',
        disabled ? 'pointer-events-none opacity-50' : 'hover:bg-accent'
      )}
    >
      <span className="flex items-center gap-1 text-sm text-foreground">
        {label}
        {hint && (
          <Tooltip>
            <TooltipTrigger render={<Button
                variant="ghost"
                size="icon-xs"
                type="button"
                className="pointer-events-auto flex items-center text-muted-foreground/60 transition-colors hover:text-foreground"
                aria-label={`${label}：${hint}`}
              >
                <Info className="h-3.5 w-3.5" />
              </Button>} />
            <TooltipContent side="bottom" className="max-w-[240px]">
              {hint}
            </TooltipContent>
          </Tooltip>
        )}
      </span>
      <Switch aria-label={label} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </div>
  )
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col py-4">
      <h3 className="mb-3 text-sm font-medium leading-none tracking-tight">{title}</h3>
      {children}
    </div>
  )
}

function PaletteThumb({ variant }: { variant: 'minimal' | 'minimal-white' | 'minimal-gradient' | 'minimal-primary' }) {
  return (
    <div
      className={cn(
        'h-[42px] w-[72px] overflow-hidden rounded-[3px] p-[5px]',

        variant === 'minimal-white'
          ? 'bg-[oklch(1_0_0)]'
          : variant === 'minimal-primary'

            ? 'bg-[linear-gradient(180deg,oklch(0.932_calc(0.006*var(--canvas-c,1))_var(--canvas-h,202))_0%,oklch(0.906_calc(0.014*var(--canvas-c,1))_var(--canvas-h,202))_20%,oklch(0.929_calc(0.012*var(--canvas-c,1))_var(--canvas-h,202))_46%,oklch(0.952_calc(0.006*var(--canvas-c,1))_var(--canvas-h,202))_60%,oklch(0.964_calc(0.001*var(--canvas-c,1))_var(--canvas-h,202))_100%)]'
            : variant === 'minimal-gradient'

              ? 'bg-[linear-gradient(180deg,oklch(0.932_0.006_197)_0%,oklch(0.906_0.014_202.4)_20%,oklch(0.929_0.012_209.8)_46%,oklch(0.952_0.006_211)_60%,oklch(0.969_0.001_197.1)_82%,oklch(0.964_0.001_106.4)_100%)]'
              : 'bg-[oklch(0.968_0.007_247.9)]'
      )}
    >
      <div className="flex h-full flex-col rounded-[3px] bg-[oklch(1_0_0)] shadow-sm">
        <div className="h-[9px] shrink-0 border-b border-border/40" />
        <div className="flex-1 p-[3px]">
          <div className="h-[3px] w-[70%] rounded-full bg-foreground/25" />
        </div>
      </div>
    </div>
  )
}

function PageTabsThumb({ variant }: { variant: 'default' | 'classic' | 'line' }) {
  const pills = (
    <div className="flex h-full items-center bg-background px-[5px]">
      <div className="flex h-[13px] items-center gap-[2px] rounded-[3px] bg-muted p-[2px]">
        <div className="h-[9px] w-[15px] rounded-[2px] bg-primary" />
        <div className="h-[9px] w-[15px] rounded-[2px] bg-background" />
      </div>
      <div className="ml-auto h-[3px] w-[14px] rounded-full bg-foreground/15" />
    </div>
  )

  const lines = (
    <div className="relative flex h-full items-end gap-[7px] bg-background px-[5px] pb-0">
      <div className="mb-[5px] h-[3px] w-[15px] rounded-full bg-primary" />
      <div className="mb-[5px] h-[3px] w-[15px] rounded-full bg-foreground/25" />
      <div className="mb-[5px] ml-auto h-[3px] w-[10px] rounded-full bg-foreground/15" />
      <div className="absolute bottom-0 left-[5px] h-[2px] w-[15px] bg-primary" />
    </div>
  )
  return (
    <div className="flex h-[42px] w-[72px] flex-col justify-center rounded-[3px] bg-muted">
      {variant === 'line' ? (
        <div className="h-[21px] border-y border-border">{lines}</div>
      ) : variant === 'classic' ? (
        <div className="px-[5px]">
          <div className="h-[21px] overflow-hidden rounded-[3px] border border-border shadow-sm">
            {pills}
          </div>
        </div>
      ) : (
        <div className="h-[21px] border-y border-border">{pills}</div>
      )}
    </div>
  )
}

function OutlineBox({
  active,
  label,
  hint,
  onClick,
  children,

  fit,
  disabled,
}: {
  active: boolean
  label: string

  hint?: string
  onClick?: () => void
  children: React.ReactNode
  fit?: boolean

  disabled?: boolean
}) {
  return (
    <div className={cn('group relative isolate flex flex-col', disabled && 'cursor-not-allowed opacity-50', fit ? '' : 'w-[104px]')}>
      <Button
        variant="ghost"
        size="default"
        disabled={disabled}
        aria-pressed={active}
        aria-label={label}
        onClick={onClick}
        className="absolute inset-0 z-0 h-full w-full p-0 font-normal enabled:hover:bg-transparent dark:enabled:hover:bg-transparent"
      />
      <span
        className={cn(
          'pointer-events-none relative z-10 flex w-full items-center justify-center rounded-md ring-1 transition-shadow',
          fit ? 'p-[6px]' : 'p-1 py-4',
          active ? 'ring-2 ring-primary' : 'ring-border',
          !disabled && !active && 'group-hover:ring-primary/50'
        )}
      >
        {children}
      </span>
      <div className="pointer-events-none relative z-10 mt-2 flex items-center justify-center gap-1 text-xs text-muted-foreground">
        <span>{label}</span>
        {hint && (
          <Tooltip>
            <TooltipTrigger render={
              <Button
                variant="ghost"
                size="icon-xs"
                type="button"
                className="pointer-events-auto text-muted-foreground/60 hover:text-foreground"
                aria-label={`${label}：${hint}`}
              >
                <Info className="h-3.5 w-3.5" />
              </Button>
            } />
            <TooltipContent side="bottom" className="max-w-[200px]">{hint}</TooltipContent>
          </Tooltip>
        )}
      </div>
    </div>
  )
}

function CustomColorBox({
  active,
  label,
  value,
}: {
  active: boolean
  label: string
  value: string
}) {
  return (
    <div className="flex w-[104px] flex-col">
      <label
        className={cn(
          'relative flex cursor-pointer items-center justify-center rounded-md p-1 py-4 ring-1 transition-shadow',
          active ? 'ring-2 ring-primary' : 'ring-border hover:ring-primary/50'
        )}
      >
        <Pipette className="size-5 opacity-60" style={active ? { color: value } : undefined} />
        <input
          type="color"
          value={value}
          onChange={(e) =>
            updatePreferences({
              theme: {
                primary: 'custom',
                primaryCustomHex: e.target.value,
                primaryCustom: buildPrimaryTheme(e.target.value),
              },
            })
          }
          className="absolute inset-0 cursor-pointer opacity-0"
          aria-label={label}
        />
      </label>
      <div className="mt-2 text-center text-xs text-muted-foreground">{label}</div>
    </div>
  )
}
