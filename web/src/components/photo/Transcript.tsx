/**
 * 识别出的解答：按公式渲染给学生对照照片看；识别错了可以改，改完再判（不再识别照片）。
 */
import { Button } from '../ui/button'
import { Field, FieldLabel } from '../ui/field'
import { Spinner } from '../ui/spinner'
import { Textarea } from '../ui/textarea'
import { useId, useState } from 'react'
import { TutorText } from '../tutor/TutorText'
import { yuanText } from './labels'

const TEXT_MAX = 6000

export function Transcript({
  text,
  edited,
  regradeYuan,
  canEdit,
  pending,
  onRegrade,
}: {
  text: string
  edited: boolean
  regradeYuan: number | null
  /** 还能改字再判（分没确认） */
  canEdit: boolean
  pending: boolean
  onRegrade: (text: string) => void
}) {
  const inputId = useId()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(text)
  const changed = draft.trim() !== text.trim() && draft.trim() !== ''

  return (
    <div className="rounded-2xl bg-muted px-4 py-3">
      <div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground">
        <span>识别出的解答{edited ? '（改过）' : ''}</span>
        {canEdit && !editing && (
          <Button
            size="sm"
            variant="ghost"
            className="-my-1 ml-auto text-muted-foreground"
            onPress={() => {
              setDraft(text)
              setEditing(true)
            }}
          >
            识别错了，改一下
          </Button>
        )}
      </div>
      {editing ? (
        <div className="flex flex-col gap-2">
          <Field className="gap-1">
            <FieldLabel htmlFor={inputId} className="sr-only">识别出的解答</FieldLabel>
            <Textarea id={inputId} value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={TEXT_MAX} disabled={pending}
              rows={Math.min(14, Math.max(5, draft.split('\n').length + 1))} className="font-mono text-[13px] leading-relaxed" />
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" isDisabled={!changed} isPending={pending} onPress={() => onRegrade(draft)}>
              {pending && <Spinner />}
              改完再判{regradeYuan !== null ? `（${yuanText(regradeYuan)}）` : ''}
            </Button>
            <Button size="sm" variant="ghost" isDisabled={pending} onPress={() => setEditing(false)}>
              不改了
            </Button>
          </div>
        </div>
      ) : (
        <TutorText text={text} className="text-[14.5px] leading-[1.85]" />
      )}
    </div>
  )
}
