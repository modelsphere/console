"use client"

// ConfirmDialog —— 平台唯一的确认弹窗（freeland#337，LF 2026-09-11 定）。
//
// ── 为什么只有一个 ──────────────────────────────────────────────────────────
// 此前是三个：ConfirmDialog（普通二次确认）、ConfirmDeleteDialog（批量 + 清单 + 抄 delete）、
// NameConfirmDeleteDialog（单删 + 抄标识 + 级联勾选）。三者都是 AlertDialog + TypeToConfirm，
// 各写了一遍标题、描述、footer、loading、关闭拦截；差别只是「有没有清单」「抄什么」
// 「有没有勾选项」—— 都是 props 层面的开关，而且默认值能从**动作词**和 **items 数量**机械推出。
// 三个名字等于让页面自己判断「我是哪种」，而那正是规范替它做过的判断。
//
// The action verb supplies default labels and tone. Recognized destructive verbs also enable typed
// confirmation when items are present. Override individual props as needed, or omit action for a simple
// confirmation.
//
// For a single item pass { name, id } to display its name and verify its ID. Multiple items use the
// batch token unless confirm supplies another string. If the displayed name already matches the token,
// the copy control appears on the item itself.
//
// The dialog closes when onConfirm resolves. Reject or rethrow on failure and pass the error via the
// error prop so it stays visible.
//
// ── 宽度 ────────────────────────────────────────────────────────────────────
// AlertDialog 基类是 24rem（384px）。本弹窗最多有五块（标题 / 描述 / 清单 / 勾选 / 闸门），
// 闸门里还有一条 36 字符的 uuid，384 装不下 —— 默认宽度 = 基类 + 100px（LF 2026-09-11）。
//
// 底座是 AlertDialog：模态强制，点遮罩 / Esc 不关 —— 确认类弹窗不该被误触关闭（4.7）。

import * as React from "react"
import { AlertTriangle } from "lucide-react"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./ui/alert-dialog"
import { Alert, AlertDescription } from "./ui/alert"
import { Checkbox } from "./ui/checkbox"
import { CopyButton } from "./copy-button"
import { Label } from "./ui/label"
import { BATCH_CONFIRM_TOKEN, TypeToConfirm } from "./type-to-confirm"
import { confirmItemId as itemId, confirmItemName as itemName, isTokenShownInList } from "./confirm-dialog-model"
import { useUiT } from "../i18n/index"

/** A display name or a name paired with a separate confirmation ID. */
export type ConfirmItem = string | { name: string; id?: string }

export type ConfirmTone = "default" | "destructive"

export interface ConfirmOption {
  label: string
  description?: string
  /** Controlled checkbox value. */
  checked?: boolean
  /** Initial value for an uncontrolled checkbox. Use either this or checked. */
  defaultChecked?: boolean
  onChange?: (checked: boolean) => void
}

export interface ConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  /** Action verb used to derive localized labels, the default tone and the confirmation requirement. */
  action?: string
  /** Defaults to destructive for recognized destructive actions, otherwise default. */
  tone?: ConfirmTone
  /** Items affected by the action. Pass a one-element list for a single item. Omit to hide the list. */
  items?: ConfirmItem[]
  /** Override the heading derived from the action verb. */
  itemsLabel?: React.ReactNode
  /**
   * Use true for the default token, a string for an exact token, or false to disable typing. Destructive
   * actions with items default to the item ID (or name) for one item and "delete" for a batch.
   */
  confirm?: boolean | string
  /** Optional checkbox, for example to include related resources. */
  option?: ConfirmOption
  /** Error to display after onConfirm rejects. Set by the caller. */
  error?: string | null
  loading?: boolean
  /** Defaults to a localized confirmation label including the action when supplied. */
  confirmLabel?: string
  /** Defaults to the localized Cancel label. */
  cancelLabel?: string
  /** Defaults to a localized progress label for the action or a generic processing label. */
  loadingLabel?: string
  /** Resolving closes the dialog. Rejecting keeps it open. */
  onConfirm: () => void | Promise<void>
  onCancel?: () => void
}

/** These action verbs default to the destructive tone. */
// These Chinese verbs are identifiers. Callers supplying a translated action should set tone explicitly.
const DESTRUCTIVE_ACTIONS = ["删除", "停用", "禁用", "释放", "卸载", "移除", "回收", "清空", "重置", "撤销"]

/** Resolve the exact text to type. An empty token disables typed confirmation. */
export function resolveConfirmToken(props: Pick<ConfirmDialogProps, "confirm" | "tone" | "action" | "items">): string {
  const { confirm, items } = props
  if (confirm === false) return ""
  if (typeof confirm === "string") return confirm
  const tone = props.tone ?? (props.action && DESTRUCTIVE_ACTIONS.includes(props.action) ? "destructive" : "default")
  if (confirm !== true && (tone !== "destructive" || !items || items.length === 0)) return ""
  if (!items || items.length === 0) return ""
  return items.length === 1 ? itemId(items[0]!) : BATCH_CONFIRM_TOKEN
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  action,
  tone: toneProp,
  items,
  itemsLabel,
  confirm,
  option,
  error,
  loading = false,
  confirmLabel,
  cancelLabel,
  loadingLabel,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const t = useUiT()
  const tone: ConfirmTone = toneProp ?? (action && DESTRUCTIVE_ACTIONS.includes(action) ? "destructive" : "default")
  const destructive = tone === "destructive"
  const token = resolveConfirmToken({ confirm, tone, action, items })
  const tokenInList = isTokenShownInList(items, token)

  const [typed, setTyped] = React.useState("")
  const [optionChecked, setOptionChecked] = React.useState(!!option?.defaultChecked)
  const optionId = React.useId()

  // Reset the confirmation text and uncontrolled checkbox each time the dialog opens.
  React.useEffect(() => {
    if (open) {
      setTyped("")
      setOptionChecked(!!option?.defaultChecked)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, token])

  // Confirmation is case-sensitive and includes leading and trailing whitespace.
  const gated = !!token && typed !== token
  const checked = option?.checked ?? optionChecked

  const handleOptionChange = (next: boolean) => {
    if (option?.checked === undefined) setOptionChecked(next)
    option?.onChange?.(next)
  }

  const close = () => {
    setTyped("")
    onOpenChange(false)
  }

  const handleConfirm = async () => {
    if (gated || loading) return
    try {
      await onConfirm()
    } catch {
      // Keep the dialog open on failure so the caller can display the error.
      return
    }
    close()
  }

  const handleCancel = () => {
    if (loading) return
    onCancel?.()
    close()
  }

  const okLabel = confirmLabel ?? (action ? t("confirmDialog.confirmWithAction", { action }) : t("shared.confirm"))
  const busyLabel = loadingLabel ?? (action ? t("confirmDialog.busyWithAction", { action }) : t("confirmDialog.busy"))
  const listLabel = itemsLabel ?? (action != null ? t("confirmDialog.itemsWithAction", { action }) : t("confirmDialog.items"))
  const cancelText = cancelLabel === undefined ? t("shared.cancel") : cancelLabel

  return (
    <AlertDialog open={open} onOpenChange={(next) => { if (!next) handleCancel() }}>
      {/* Override both width selectors because the base width is scoped to the size variant. */}
      <AlertDialogContent className="w-[calc(100%-2rem)] p-6 sm:max-w-[484px] data-[size=default]:sm:max-w-[484px]">
        <AlertDialogHeader className="place-items-start gap-2 text-left">
          <AlertDialogTitle className="flex items-start gap-3 text-lg font-medium leading-6 text-foreground">
            {destructive && <AlertTriangle className="mt-0.5 size-5 shrink-0 text-destructive" aria-hidden />}
            <span className="min-w-0 break-words">{title}</span>
          </AlertDialogTitle>
          {description && <AlertDialogDescription className="text-left text-sm font-normal leading-relaxed break-words">{description}</AlertDialogDescription>}
        </AlertDialogHeader>

        {items && items.length > 0 && (
          <div>
            <p className="mb-2 text-sm font-medium text-foreground">{listLabel}</p>
            <ul className="max-h-32 overflow-y-auto rounded-lg border border-border bg-muted p-2">
              {items.map((it, i) => (
                <li key={`${itemId(it)}-${i}`} className="flex items-center gap-2 py-1 text-sm break-all text-foreground">
                  <span className="min-w-0 flex-1">• {itemName(it)}</span>
                  {tokenInList && <CopyButton text={token} aria-label={t("shared.copyToken", { token })} />}
                </li>
              ))}
            </ul>
          </div>
        )}

        {option && (
          <div className="flex items-start gap-2 rounded-lg border border-border bg-muted p-3">
            <Checkbox
              id={optionId}
              checked={checked}
              onCheckedChange={(c) => handleOptionChange(!!c)}
              disabled={loading}
            />
            <div className="min-w-0 flex-1">
              <Label htmlFor={optionId} className="text-sm font-medium text-foreground">
                {option.label}
              </Label>
              {option.description && (
                <p className="mt-1 text-xs text-muted-foreground">{option.description}</p>
              )}
            </div>
          </div>
        )}

        {token && (
          <TypeToConfirm
            className={gated ? "[&_input]:border-input [&_.text-success]:invisible" : undefined}
            token={token}
            showToken={!tokenInList}
            label={tokenInList ? t("confirmDialog.typeToConfirm") : undefined}
            value={typed}
            onValueChange={setTyped}
            onSubmit={handleConfirm}
            disabled={loading}
          />
        )}

        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <AlertDialogFooter className="m-0 gap-3 rounded-none border-0 bg-transparent p-0 pt-4">
          <AlertDialogCancel size="lg" className="px-4" onClick={handleCancel} disabled={loading}>
            {cancelText}
          </AlertDialogCancel>
          <AlertDialogAction
            size="lg"
            onClick={(e) => {
              e.preventDefault()
              void handleConfirm()
            }}
            disabled={loading || gated}
            className={destructive ? "px-4 bg-destructive text-destructive-foreground enabled:hover:bg-destructive/90" : "px-4"}
          >
            {loading ? busyLabel : okLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
