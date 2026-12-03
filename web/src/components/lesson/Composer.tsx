/**
 * 底部：段落进度（第 2 / 4 段 · 标题）、这节课花费（小字）、更多（重新上这节课）、下课；
 * 动作栏（没听懂，换个讲法 / 看视频讲这段 / 提示一下 / 右边按这一段的检查变化）；输入框（回车发送，Shift+回车换行，发送中可停止）。
 *
 * 题卡随段出现。首次错继续答原题，随后在同一位置做小题或换数整题。过关后可以进下一段。
 * shadcn 试点：输入框是 InputGroup + InputGroupTextarea，发送 / 停止放在右下角的 InputGroupAddon 里。
 */
import { Check, Ellipsis, PaperPlane, Play, StopFill } from '@gravity-ui/icons'
import { type RefObject } from 'react'
import type { LessonGate } from '../../api/lesson'
import { imeComposing } from '../../lib/ime'
import { Rich } from '../../lib/rich'
import { Button } from '../ui/button'
import { DropdownMenu, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from '../ui/input-group'
import { Spinner } from '../ui/spinner'
import { yuan } from './labels'

export function Composer({
  segIndex,
  segCount,
  segTitle,
  segReviewed,
  resumed,
  costYuan,
  ended,
  gate,
  streaming,
  disabled,
  value,
  onChange,
  onSend,
  onStop,
  onAction,
  onPractice,
  onVideo,
  onFinish,
  onRestart,
  finishing,
  inputRef,
}: {
  segIndex: number
  segCount: number
  segTitle: string
  /** 这一段的讲解有审定稿（事先核对过） */
  segReviewed?: boolean
  /** 接着上次没上完的课（段数是这次要讲的） */
  resumed?: boolean
  costYuan: number
  /** 最后一段已过关或主动暂缓：突出「下课」 */
  ended: boolean
  gate: LessonGate | null | undefined
  streaming: boolean
  /** 一轮都还没上完（开场还没回来）或没配 Key */
  disabled: boolean
  value: string
  onChange: (v: string) => void
  onSend: () => void
  onStop: () => void
  onAction: (a: 'rephrase' | 'hint' | 'next' | 'skip') => void
  onPractice: () => void
  onVideo: () => void
  onFinish: () => void
  onRestart: () => void
  finishing: boolean
  inputRef: RefObject<HTMLTextAreaElement | null>
}) {
  const busy = streaming || disabled
  const last = segCount > 0 && segIndex >= segCount - 1
  const open = gate?.status === 'open'
  const passed = gate?.status === 'answered' || gate?.status === 'skipped'
  // 最后一段已经检查完毕：突出「下课」；中间段老师提前说下课不算（还有段没讲）
  const finishNow = last && (passed || ended)

  let right
  if (finishNow)
    right = (
      <Button size="sm" className="ml-auto" isDisabled={streaming} isPending={finishing} onPress={onFinish}>
        {finishing && <Spinner data-icon="inline-start" />}
        下课
      </Button>
    )
  else if (open)
    right = (
      <div className="ml-auto flex items-center gap-1.5">
        <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => onAction('skip')}>
          先往下（记成没掌握）
        </Button>
        <Button size="sm" isDisabled={busy} onPress={onPractice}>
          {gate?.retry ? '再答原题' : gate?.phase === 'remedy' ? '再来一道' : '做检查题'}
        </Button>
      </div>
    )
  else if (passed)
    right = (
      <Button size="sm" className="ml-auto" isDisabled={busy} onPress={() => onAction('next')}>
        下一段
      </Button>
    )
  else
    right = (
      <Button size="sm" variant="secondary" className="ml-auto" isDisabled={busy} onPress={() => onAction('next')}>
        {gate?.phase === 'teaching' || last && gate ? '我会了' : '我会了，下一段'}
      </Button>
    )

  return (
    <div className="flex flex-none flex-col gap-2 border-t p-3">
      <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
        {segCount > 0 && (
          <span className="flex min-w-0 items-center gap-1">
            <span className="flex-none tabular-nums">
              {resumed ? '接着上次 · ' : ''}第 {Math.min(segIndex + 1, segCount)} / {segCount} 段
            </span>
            <span className="flex-none">·</span>
            <Rich className="min-w-0 truncate">{segTitle}</Rich>
            {segReviewed && (
              <span className="flex flex-none items-center gap-1" title="这一段的讲解稿事先核对过">
                <span className="flex-none">·</span>
                <Check className="size-3 text-brand" aria-hidden />
                讲解审过
              </span>
            )}
          </span>
        )}
        <span className="ml-auto flex-none tabular-nums" title="这节课用 AI 花的钱（估算）">
          {yuan(costYuan)}
        </span>
        <DropdownMenuTrigger>
          <Button size="icon-sm" variant="ghost" aria-label="更多" isDisabled={streaming}>
            <Ellipsis />
          </Button>
          <DropdownMenu aria-label="更多" placement="top end" className="min-w-[160px]" onAction={(k) => k === 'restart' && onRestart()}>
            <DropdownMenuGroup>
              <DropdownMenuItem id="restart">重新上这节课</DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenu>
        </DropdownMenuTrigger>
        {!finishNow && (
          <Button size="sm" variant="ghost" isDisabled={streaming || finishing} onPress={onFinish}>
            下课
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => onAction('rephrase')}>
          没听懂，换个讲法
        </Button>
        <Button size="sm" variant="secondary" onPress={onVideo}>
          <Play data-icon="inline-start" />
          看视频讲这段
        </Button>
        <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => onAction('hint')}>
          提示一下
        </Button>
        {right}
      </div>
      {open && (
        <p id="gate-hint" className="px-1 text-xs text-muted-foreground">
          {gate?.step ? `单步题 ${gate.step.index} / ${gate.step.total} · 做完再换数字练整题。` :
            gate?.retry ? '先按提示再算一次，仍然答原题。' :
            gate?.phase === 'remedy' ? `独立答对 ${gate.streak ?? 0} / ${gate.required ?? 2} 道同类题。` : '独立答对这道题，就能过关。'}
          {gate?.stubborn && ' 这个考点已标为顽固点。'}
        </p>
      )}
      <InputGroup className="items-end" isDisabled={disabled}>
        <InputGroupTextarea
          ref={inputRef}
          aria-label={open && gate?.kind === 'chat' ? '回答检查题' : '回答老师'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          maxLength={2000}
          disabled={disabled}
          rows={1}
          placeholder={open && gate?.kind === 'chat' ? '写下你的答案，不会也可以写「不会」' : '回答老师，或者问任何问题'}
          className="max-h-40 min-h-0 py-2.5 text-[15px] md:text-[15px]"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !imeComposing(e)) {
              e.preventDefault()
              if (!streaming) onSend()
            }
          }}
        />
        <InputGroupAddon align="inline-end" className="pb-1.5">
          {streaming ? (
            <InputGroupButton size="icon-xs" aria-label="停止" onPress={onStop}>
              <StopFill />
            </InputGroupButton>
          ) : (
            <InputGroupButton size="icon-xs" variant="ghost" aria-label="发送" isDisabled={disabled || !value.trim()} onPress={onSend}>
              <PaperPlane />
            </InputGroupButton>
          )}
        </InputGroupAddon>
      </InputGroup>
    </div>
  )
}
