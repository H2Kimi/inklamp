import { Ellipsis } from '@gravity-ui/icons'
import type { LessonView } from '../../api/lesson'
import type { RouteLesson } from '../../api/plan'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { DropdownMenu, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu'
import { Tooltip, TooltipTrigger } from '../ui/tooltip'
import { StatusDot } from '../ui/widgets'
import { plain } from './labels'

export function RouteLessonRow({ lesson, route, all, active, chapter, hasScores, dateLabel, action, minutes, problem, busy, onOpen, onSkip, onWant }: {
  lesson: LessonView
  route: RouteLesson
  all: Map<string, LessonView>
  active: boolean
  chapter: boolean
  hasScores: boolean
  dateLabel: string
  action?: string
  minutes?: number
  problem?: string
  busy: boolean
  onOpen: () => void
  onSkip: (skip: boolean) => void
  onWant: (wanted: boolean) => void
}) {
  const held = route.placement === 'held'
  const partial = route.placement === 'partial'
  const skipped = route.status === 'skip'
  const doing = route.status === 'doing'
  const required = route.dependents.flatMap(id => all.get(id) ?? [])
  const direct = route.directDependents.flatMap(id => all.get(id)?.no ?? [])
  const status = route.placement === 'done' ? 'done' : doing ? 'doing' : 'todo'
  const next = action === 'pretest' ? '先试一题' : action === 'practice' || action === 'review' ? '复测' : doing && !held ? '接着上' : null
  const meta = [route.gate === 'deferred' ? '暂缓' : route.gate === 'unpassed' ? '没过关' : null,
    route.wanted ? (held ? '要学，时间不足' : '要学') : null, next,
    partial ? (hasScores ? `余 ${route.heldScore} 分先放` : '部分考点先放') : null,
    chapter && hasScores ? `${route.score} 分` : (minutes ?? route.minutes) > 0 ? `约 ${minutes ?? route.minutes} 分钟` : null,
  ].filter(Boolean).join(' · ')
  return (
    <div className={`group/row relative rounded-md border-l-2 py-1.5 pr-1.5 pl-1.5 hover:bg-muted/70 ${active ? 'border-brand bg-brand/[0.065]' : 'border-transparent'}`} data-lesson={lesson.id} data-flip={lesson.id}>
      <div className="flex items-start gap-1.5">
        <button type="button" data-route-control="open" aria-current={active || undefined} onClick={onOpen}
          className={`flex min-w-0 flex-1 items-start gap-1.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring ${held || skipped ? 'text-muted-foreground' : ''}`}>
          <span className="mt-px w-4 shrink-0 text-right text-xs leading-5 text-muted-foreground tabular-nums">{lesson.no}</span>
          <span className="mt-1.5 flex w-2 shrink-0 items-center [&_.st]:size-2 [&_.st--doing]:border-s-4"><StatusDot s={status} /></span>
          <span className={`min-w-0 text-[13px] leading-5 break-words ${active ? 'font-medium' : ''} ${skipped ? 'line-through' : ''}`}>{plain(lesson.title)}</span>
          {problem && <i className="mt-2 size-1 shrink-0 rounded-full bg-muted-foreground" title={plain(problem)} aria-label="上次卡住过" />}
        </button>
        <span className="relative flex min-w-5 shrink-0 items-center gap-1 self-start">
          <span className={`text-[11px] leading-5 whitespace-nowrap text-muted-foreground tabular-nums group-hover/row:invisible group-focus-within/row:invisible ${chapter ? 'rounded bg-muted px-1' : ''}`}>
            {chapter ? dateLabel : hasScores ? `${route.score} 分` : ''}
          </span>
          <DropdownMenuTrigger>
            <Button data-route-control="menu" size="icon-xs" variant="ghost" isDisabled={busy} aria-label={`第 ${lesson.no} 课的操作`}
              className="absolute top-0 left-0 h-5 w-6 opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 aria-expanded:opacity-100"><Ellipsis /></Button>
            <DropdownMenu aria-label="这节课" placement="bottom end" onAction={k => k === 'wanted' ? onWant(!route.wanted) : onSkip(!skipped)}>
              <DropdownMenuGroup>
                {(held || partial || route.wanted) && <DropdownMenuItem id="wanted">{route.wanted ? '取消要学' : '要学'}</DropdownMenuItem>}
                <DropdownMenuItem id="skip">{skipped ? '取消跳过' : lesson.skippable ? '跳过（考点已进入复习）' : '跳过这节课'}</DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenu>
          </DropdownMenuTrigger>
          {held && !chapter && !route.wanted && <Button data-route-control="want" size="xs" variant="ghost" className="h-5 px-1 text-[11px] underline underline-offset-2" isDisabled={busy} onPress={() => onWant(true)} aria-label={`第 ${lesson.no} 课要学`}>要学</Button>}
        </span>
      </div>
      <div className="ml-9 flex flex-wrap items-baseline gap-x-1 gap-y-0.5 text-[11px] leading-4 text-muted-foreground">
        {required.length > 0 && <>
          <TooltipTrigger>
            <span tabIndex={0} data-route-control="tip" className="cursor-help rounded-sm">
              <Badge variant="outline" className="h-auto rounded px-1 py-0 text-[10px] leading-[14px] font-normal text-muted-foreground">打基础</Badge>
            </span>
            <Tooltip placement="right" className="block max-w-64 leading-5">{required.map(l => <div key={l.id}>第 {l.no} 课 · {plain(l.title)}</div>)}</Tooltip>
          </TooltipTrigger>
          <span>第 {direct.join('、')} 课要用</span>
        </>}
        {meta && <span>{meta}</span>}
      </div>
      {lesson.progress?.unpassed?.map(s => <div key={s.key} className="ml-9 text-xs leading-5 text-muted-foreground">没过关 · {plain(s.title)}</div>)}
    </div>
  )
}
