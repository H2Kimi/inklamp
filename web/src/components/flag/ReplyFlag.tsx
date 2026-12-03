import { Flag } from '@gravity-ui/icons'
import { useState } from 'react'
import { changeReplyFlag, type ReplyFlag as FlagData } from '../../api/flags'
import { useAction } from '../../api/hooks'
import { Rich } from '../../lib/rich'
import { autoMath } from '../tutor/blocks'
import { imeComposing } from '../../lib/ime'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Popover, PopoverTrigger } from '../ui/popover'
import './flag.css'

export function ReplyFlag({ flag, seq }: { flag?: FlagData; seq: number }) {
  return flag && <FlagEditor key={JSON.stringify([flag.courseId, flag.kind, flag.conversationId, seq, flag.note, flag.audit?.checkedAt])} flag={flag} seq={seq} />
}

function FlagEditor({ flag, seq }: { flag: FlagData; seq: number }) {
  const [note, setNote] = useState(flag.note)
  const [audit, setAudit] = useState(flag.audit)
  const [draft, setDraft] = useState('')
  const [open, setOpen] = useState(false)
  const marked = note !== null
  const action = useAction((value: string | null) => changeReplyFlag(flag, seq, value), {
    onSuccess(saved) {
      if (note !== saved) setAudit(undefined)
      setNote(saved)
      setOpen(false)
    },
  })
  const label = marked ? '修改讲解问题' : '这里讲得不对'

  return (
    <div className="reply-flag flex flex-wrap items-baseline gap-x-1 text-xs font-normal text-muted-foreground"
      data-marked={marked || undefined} data-open={open || undefined}>
      <PopoverTrigger isOpen={open} onOpenChange={next => {
        if (next) setDraft(note ?? '')
        setOpen(next)
      }}>
        <Button variant="ghost" size="xs" aria-label={label} isDisabled={action.pending}
          className="reply-flag-trigger gap-1 px-1.5 text-xs font-normal">
          <Flag aria-hidden className="size-3" />
          <span className={marked ? undefined : 'reply-flag-label'}>{marked ? '已标记' : label}</span>
        </Button>
        <Popover aria-label={label} placement="bottom start" className="w-64 max-w-[calc(100vw-1.5rem)] p-3">
          <form className="flex flex-col gap-2" onSubmit={e => {
            e.preventDefault()
            if (!action.pending) void action.run(draft)
          }}>
            <Input aria-label="哪里不对（可不填）" placeholder="哪里不对（可不填）" autoFocus maxLength={300}
              value={draft} onChange={e => setDraft(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && imeComposing(e)) e.preventDefault() }} />
            <div className="flex justify-end gap-1.5">
              <Button size="xs" variant="ghost" onPress={() => setOpen(false)} isDisabled={action.pending}>算了</Button>
              <Button size="xs" variant="secondary" type="submit" isPending={action.pending}>记下</Button>
            </div>
          </form>
        </Popover>
      </PopoverTrigger>
      {marked && audit && (audit.status === 'error'
        ? <details className="reply-audit max-w-full">
          <summary className="cursor-pointer">核对过：这里有误</summary>
          {audit.errors.map((e, i) => <p key={i} className="mt-1.5 leading-relaxed text-foreground"><Rich>{autoMath(e.correction)}</Rich></p>)}
        </details>
        : <span>核对过：{audit.status === 'ok' ? '没有问题' : '拿不准'}</span>)}
      {marked && <Button size="xs" variant="ghost" aria-label="撤销讲解标记" isDisabled={action.pending}
        className="reply-flag-undo px-1.5 text-xs font-normal" onPress={() => void action.run(null)}>撤销</Button>}
    </div>
  )
}
