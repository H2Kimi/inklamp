/**
 * 开场卡片（结构化回顾，代码拼的，不是模型写的）：这节课用到的前几课，每课一行（会了 / 上次卡住 + 原因 / 还没上），
 * 可以点回那节课；有问题的旧课有片段时给「回看片段」（开课后按后端挑的 clipId）；今天的目标；联系前面哪几课；
 * 还没开课时卡片底部是「开始上课」和大约多久（没上完的课是「接着上课」和剩下的段）。
 * 颜色：上次卡住的地方用正常字色，不用红色（红色只给出错）。
 */
import { CircleCheck, CircleDashed, CircleExclamation, ClockArrowRotateLeft, Play } from '@gravity-ui/icons'
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useApi } from '../../api/hooks'
import { getLessonClip, getLessonClips, type LessonMemoryRef, type LessonRecapItem, type LessonView } from '../../api/lesson'
import { Rich } from '../../lib/rich'
import { TierChip } from '../ui/widgets'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '../ui/card'
import { Separator } from '../ui/separator'
import { Spinner } from '../ui/spinner'
import { ClipCard } from './ClipCard'

/** 有问题的旧课：按后端挑的片段（讲到出问题考点的那一段优先）给「回看片段」，点了就地展开播放器 */
function ReviewClip({ clipId, onStale }: { clipId: string; onStale?: () => void }) {
  const q = useApi((s) => getLessonClip(clipId, s), [clipId])
  const [open, setOpen] = useState(false)
  const clip = q.data
  if (!clip || clip.hidden) return null
  return (
    <>
      <Button size="sm" variant="ghost" className="-mr-2 ml-auto flex-none" onPress={() => setOpen((o) => !o)}>
        <Play data-icon="inline-start" />
        {open ? '收起' : '回看片段'}
      </Button>
      {open && (
        <div className="basis-full pt-1">
          <ClipCard
            clip={clip}
            compact
            autoOpen
            embedded
            onHidden={() => {
              // 换一个：这个片段藏起来，会话重取一次拿后端换上的下一个
              setOpen(false)
              void q.reload()
              onStale?.()
            }}
          />
        </div>
      )}
    </>
  )
}

const WATCH_MS = 4000
const WATCH_TRIES = 45

/**
 * 有问题的旧课以前没找过片段时，后端开课后在后台补找（排在这节课自己的片段后面）。
 * 盯着那节课的片段状态，找完有片段了就让会话重取一次，recap 里才会带上 clipId；最多盯 3 分钟。
 */
function ClipWatcher({ courseId, lessonId, onFound }: { courseId: string; lessonId: string; onFound: () => void }) {
  const { data, reload } = useApi((s) => getLessonClips(courseId, lessonId, s), [courseId, lessonId])
  const tries = useRef(0)
  const fired = useRef(false)
  const found = useRef(onFound)
  useLayoutEffect(() => {
    found.current = onFound
  })
  useEffect(() => {
    if (!data || fired.current) return
    if (data.status === 'done') {
      if (Object.values(data.segments).some((l) => l.length > 0)) {
        fired.current = true
        found.current()
      }
      return
    }
    if ((data.status !== 'running' && data.status !== 'none') || tries.current >= WATCH_TRIES) return
    const t = setTimeout(() => {
      tries.current++
      void reload()
    }, WATCH_MS)
    return () => clearTimeout(t)
  }, [data, reload])
  return null
}

function RecapRow({
  item,
  courseId,
  live,
  onOpenLesson,
  onRecapStale,
}: {
  item: LessonRecapItem
  courseId: string
  live: boolean
  onOpenLesson: (id: string) => void
  onRecapStale?: () => void
}) {
  const icon =
    item.state === 'ok' ? (
      <CircleCheck className="size-4" />
    ) : item.state === 'problem' ? (
      <CircleExclamation className="size-4" />
    ) : (
      <CircleDashed className="size-4 text-muted-foreground" />
    )
  return (
    <li className="flex flex-col gap-0.5">
      <div className="flex items-center gap-2 text-[15px]">
        <span className="flex size-4 flex-none items-center">{icon}</span>
        <button
          type="button"
          onClick={() => onOpenLesson(item.lessonId)}
          className={`min-w-0 truncate text-left underline-offset-4 hover:underline ${item.state === 'todo' || item.state === 'skip' ? 'text-muted-foreground' : ''}`}
        >
          {item.title}
        </button>
        <Badge variant="outline" className="flex-none font-normal text-muted-foreground">
          第 {item.no} 课
        </Badge>
        {item.state === 'todo' && <span className="flex-none text-xs text-muted-foreground">{item.note || '还没上'}</span>}
        {item.state === 'skip' && <span className="flex-none text-xs text-muted-foreground">跳过了</span>}
      </div>
      {item.state === 'problem' && (
        <div className="flex flex-wrap items-center gap-x-2 pl-6">
          {item.note && (
            <span className="min-w-0 flex-1 text-xs leading-relaxed text-muted-foreground">
              上次卡在：<Rich className="text-foreground">{item.note}</Rich>
            </span>
          )}
          {item.clipId ? (
            <ReviewClip key={item.clipId} clipId={item.clipId} onStale={onRecapStale} />
          ) : (
            live && onRecapStale && <ClipWatcher courseId={courseId} lessonId={item.lessonId} onFound={onRecapStale} />
          )}
        </div>
      )}
    </li>
  )
}

/** 「联系前面：第 4、5 课」；只有这节课以前记下的是「接着上次这节课」；记忆都不带课号时为空串 */
function memoryLessons(memories: LessonMemoryRef[], current: number): string {
  const all = [...new Set(memories.map((m) => m.lessonNo).filter((n): n is number => typeof n === 'number'))].sort((a, b) => a - b)
  const nos = all.filter((n) => n !== current)
  if (nos.length) return `联系前面：第 ${nos.join('、')} 课`
  return all.length ? '接着上次这节课' : ''
}

/** 卡片底部的「开始上课」 */
export interface OpeningStart {
  label: string
  /** 「大约 35 分钟」「上次讲完 2 段，还剩 3 段 · 大约 21 分钟」 */
  note?: string | null
  busy: boolean
  disabled?: boolean
  error?: string | null
  /** 出错旁边的按钮（例如花费到上限时的「调高上限」） */
  errorAction?: ReactNode
  onStart: () => void
}

export function Opening({
  courseId,
  lesson,
  chapter,
  anchor,
  items,
  goal,
  memories,
  live = false,
  start,
  onOpenLesson,
  onShowMemory,
  onRecapStale,
}: {
  courseId: string
  lesson: LessonView
  chapter?: string
  anchor?: LessonView['anchor']
  items: LessonRecapItem[]
  goal: string
  memories?: LessonMemoryRef[]
  /** 已经开课（回顾是后端给的，有问题的课可能带 clipId） */
  live?: boolean
  /** 还没开课：卡片底部放「开始上课」 */
  start?: OpeningStart
  onOpenLesson: (lessonId: string) => void
  onShowMemory?: () => void
  /** 回顾里的片段要重取（换了一个、后台刚找完） */
  onRecapStale?: () => void
}) {
  return (
    <Card className="flex-none border bg-muted/40 shadow-none ring-0">
      <CardHeader>
        <CardTitle className="text-lg font-semibold">
          第 {lesson.no} 课：{lesson.title}
        </CardTitle>
        <CardDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {chapter && <span>{chapter}</span>}
          {lesson.kind === 'basic' ? (
            <>
              {chapter && <Separator orientation="vertical" className="h-3.5 self-center" />}
              <span>基础课</span>
            </>
          ) : (
            lesson.points.map((p) => (
              <span key={p.id} className="inline-flex items-center gap-1.5">
                {chapter && <Separator orientation="vertical" className="h-3.5 self-center" />}
                <span>{p.name}</span>
                <TierChip tier={p.tier} />
              </span>
            ))
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {anchor && (
          <div className="min-w-0 space-y-2 border-b pb-3">
            <p className="text-xs text-muted-foreground">{anchor.source}</p>
            <Rich as="div" className="overflow-x-auto font-serif text-[15px] leading-relaxed">{anchor.stem}</Rich>
            <p className="text-sm">先不用会，学完这节课就做它</p>
          </div>
        )}
        {items.length > 0 && (
          <div>
            <div className="mb-1.5 text-[15px]">这节课要用到：</div>
            <ul className="flex flex-col gap-1.5">
              {items.map((it) => (
                <RecapRow key={it.lessonId} item={it} courseId={courseId} live={live} onOpenLesson={onOpenLesson} onRecapStale={onRecapStale} />
              ))}
            </ul>
          </div>
        )}
        {goal && (
          <p className="text-[15px]">
            今天的目标：<Rich className="font-semibold">{goal}</Rich>
          </p>
        )}
        {memories && memories.length > 0 && (
          <Badge
            variant="secondary"
            className="font-normal text-muted-foreground hover:text-foreground"
            render={(props) => (
              <button {...props} type="button" onClick={onShowMemory}>
                <ClockArrowRotateLeft data-icon="inline-start" />
                {memoryLessons(memories, lesson.no) || '老师记得你上次的情况'}
              </button>
            )}
          />
        )}
      </CardContent>
      {start && (
        <CardFooter className="flex-wrap gap-x-3 gap-y-2">
          <Button variant="brand" isPending={start.busy} isDisabled={start.disabled} onPress={start.onStart}>
            {start.busy && <Spinner data-icon="inline-start" />}
            {start.label}
          </Button>
          {start.note && <span className="text-sm text-muted-foreground">{start.note}</span>}
          {start.error && (
            <div className="flex basis-full flex-wrap items-center gap-2">
              <span className="text-sm text-destructive">{start.error}</span>
              {start.errorAction}
            </div>
          )}
        </CardFooter>
      )}
    </Card>
  )
}
