/**
 * 能改能删的一行记忆：平时显示文字（经 Rich），悬停出现「改」「删」（按钮在文字右边占位，不盖住文字）；改的时候就地变成输入框。
 */
import { Pencil, TrashBin } from '@gravity-ui/icons'
import { type ReactNode, useState } from 'react'
import { imeComposing } from '../../lib/ime'
import { notifyError } from '../../lib/notify'
import { Rich } from '../../lib/rich'
import { Button } from '../ui/button'
import { Spinner } from '../ui/spinner'
import { Textarea } from '../ui/textarea'

export function EditableItem({
  text,
  lead,
  maxLength = 500,
  onSave,
  onDelete,
  className = '',
  textClassName = '',
}: {
  text: string
  /** 文字前面的小标签（种类等） */
  lead?: ReactNode
  maxLength?: number
  onSave?: (text: string) => Promise<unknown>
  onDelete?: () => Promise<unknown>
  className?: string
  textClassName?: string
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(text)
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null)

  const save = async () => {
    const t = draft.trim()
    if (!onSave || !t) return
    if (t === text) return setEditing(false)
    setBusy('save')
    try {
      await onSave(t)
      setEditing(false)
    } catch (e) {
      notifyError(e)
    } finally {
      setBusy(null)
    }
  }

  const del = async () => {
    if (!onDelete) return
    setBusy('delete')
    try {
      await onDelete()
    } catch (e) {
      notifyError(e)
      setBusy(null)
    }
  }

  if (editing)
    return (
      <div className={`flex flex-col gap-2 ${className}`}>
        <Textarea
            aria-label="改这一条"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={maxLength}
            autoFocus
            rows={Math.min(6, Math.max(2, Math.ceil(draft.length / 28)))}
            className="field-sizing-fixed min-h-0"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !imeComposing(e)) {
                e.preventDefault()
                void save()
              }
              if (e.key === 'Escape') {
                setDraft(text)
                setEditing(false)
              }
            }}
          />
        <div className="flex items-center gap-1.5">
          <Button size="sm" isPending={busy === 'save'} isDisabled={!draft.trim()} onPress={() => void save()}>
            {busy === 'save' && <Spinner data-icon="inline-start" />}
            保存
          </Button>
          <Button
            size="sm"
            variant="ghost"
            isDisabled={busy === 'save'}
            onPress={() => {
              setDraft(text)
              setEditing(false)
            }}
          >
            取消
          </Button>
        </div>
      </div>
    )

  // 改 / 删两个按钮占着自己的位置（平时透明），悬停时出现也不会盖住文字末尾
  return (
    <div className={`group flex items-start gap-1.5 ${className}`}>
      {lead}
      <Rich as="div" className={`min-w-0 flex-1 break-words ${textClassName}`}>
        {text}
      </Rich>
      {(onSave || onDelete) && (
        <span className="-my-0.5 flex flex-none items-center opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          {onSave && (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="改"
              onPress={() => {
                setDraft(text)
                setEditing(true)
              }}
            >
              <Pencil />
            </Button>
          )}
          {onDelete && (
            <Button size="icon-sm" variant="ghost" aria-label="删" isPending={busy === 'delete'} onPress={() => void del()}>
              {busy === 'delete' ? <Spinner /> : <TrashBin />}
            </Button>
          )}
        </span>
      )}
    </div>
  )
}
