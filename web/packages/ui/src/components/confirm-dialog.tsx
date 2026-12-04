"use client"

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

export type ConfirmItem = string | { name: string; id?: string }

export type ConfirmTone = "default" | "destructive"

export interface ConfirmOption {
  label: string
  description?: string
  checked?: boolean
  defaultChecked?: boolean
  onChange?: (checked: boolean) => void
}

export interface ConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  action?: string
  tone?: ConfirmTone
  items?: ConfirmItem[]
  itemsLabel?: React.ReactNode
  /** A string sets the exact confirmation text. Destructive actions default to the item ID or batch token. */
  confirm?: boolean | string
  option?: ConfirmOption
  error?: string | null
  loading?: boolean
  confirmLabel?: string
  cancelLabel?: string
  loadingLabel?: string
  onConfirm: () => void | Promise<void>
  onCancel?: () => void
}

const DESTRUCTIVE_ACTIONS = ["删除", "停用", "禁用", "释放", "卸载", "移除", "回收", "清空", "重置", "撤销"]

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

  React.useEffect(() => {
    if (open) {
      setTyped("")
      setOptionChecked(!!option?.defaultChecked)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, token])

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
