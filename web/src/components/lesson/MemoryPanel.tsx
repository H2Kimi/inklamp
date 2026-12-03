/**
 * 侧栏「老师记得你」：只读，最多 3 条（开课后是这节课用到的，没开课时是本课和前置课的），这节课刚记下的列在下面。
 * 改、删都放在「全部记忆」里；正文里点了某一条记忆，就把它也列出来并闪一下。
 */
import { useEffect, useRef, useState } from 'react'
import type { LessonMemoryRef } from '../../api/lesson'
import { Rich } from '../../lib/rich'
import { Button } from '../ui/button'
import { MEMORY_KIND_LABEL } from './labels'

export interface UpcomingItem {
  key: string
  /** 记忆 id；问题也有 id */
  id?: string
  label: string
  text: string
  undone?: boolean
}

/** 侧栏最多列几条 */
const SHOWN = 3

function Row({ label, text, flash, refKey }: { label: string; text: string; flash?: boolean; refKey?: string }) {
  return (
    <li
      data-ref={refKey}
      className={`-mx-2 flex flex-col gap-0.5 rounded-lg px-2 py-2 transition-colors duration-500 ${flash ? 'bg-muted' : ''}`}
    >
      <span className="text-xs text-muted-foreground">{label}</span>
      <Rich as="div" className="line-clamp-3 text-sm leading-relaxed break-words">
        {text}
      </Rich>
    </li>
  )
}

const labelOf = (m: LessonMemoryRef) => {
  const kind = MEMORY_KIND_LABEL[m.kind] ?? '记一笔'
  return m.lessonNo !== undefined ? `第 ${m.lessonNo} 课 · ${kind}` : kind
}

export function MemoryPanel({
  memories,
  live,
  focus,
  upcoming,
  total,
  onOpenAll,
}: {
  /** 开课后是这节课用到的几条；没开课时是本课和前置课的记忆 */
  memories: LessonMemoryRef[]
  /** 有进行中的会话：显示这节课刚记下的 */
  live: boolean
  focus: { ref: string; n: number } | null
  upcoming: UpcomingItem[]
  /** 「全部记忆」里一共几条（和抽屉里的一致）；还没取到为 undefined */
  total: number | undefined
  onOpenAll: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  // 点了正文里的「联系前面」：列出那一条、滚过去、闪一下（faded 记下已经闪完的那次）
  const [faded, setFaded] = useState(0)
  const flash = focus && focus.n !== faded ? focus.ref : null

  useEffect(() => {
    if (!focus) return
    box.current?.querySelector(`[data-ref="${CSS.escape(focus.ref)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    const t = setTimeout(() => setFaded(focus.n), 1800)
    return () => clearTimeout(t)
  }, [focus])

  const top = memories.slice(0, SHOWN)
  const focused = focus ? memories.find((m) => m.ref === focus.ref) : undefined
  const shown = focused && !top.includes(focused) ? [...top, focused] : top
  const fresh = upcoming.filter((u) => !u.undone)

  return (
    <div ref={box} className="flex flex-col gap-3">
      {shown.length === 0 && fresh.length === 0 ? (
        <p className="text-sm text-muted-foreground">{live ? '这节课还没用到以前的事' : '上过课以后，老师会记得你哪里卡住过、喜欢怎么讲'}</p>
      ) : (
        <ul className="flex flex-col">
          {shown.map((m) => (
            <Row key={m.ref} refKey={m.ref} label={labelOf(m)} text={m.text} flash={flash === m.ref} />
          ))}
        </ul>
      )}
      {live && fresh.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium">这节课记下的</span>
          <ul className="flex flex-col">
            {fresh.map((u) => (
              <Row key={u.key} label={u.label} text={u.text} />
            ))}
          </ul>
        </div>
      )}
      <Button size="sm" variant="ghost" className="-ml-2 w-fit text-muted-foreground" onPress={onOpenAll}>
        全部记忆{total ? ` · ${total} 条` : ''}
      </Button>
    </div>
  )
}
