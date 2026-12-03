/**
 * 一个 B 站片段（审查 5-10、5-11）：一行「宋浩 · 1.3 行列式的性质」，一行「整集 64 分钟」或「2:20–4:29 · 2 分钟」；
 * 视频的长标题放在悬停提示里；匹配用的关键词不显示，模型写的推荐理由收在「为什么推荐」里（代码拼的模板理由不显示）。
 * 播放（官方播放器，16:9）：右栏里点「播放」弹一个大窗口，不挤在窄栏里；开场回顾里的「回看片段」（embedded）就地播放。
 * 换一个 / 在 B 站打开。
 * 跨域拿不到播放进度：点进播放器（iframe 拿到焦点）时开始计时，到片段长度时提示「回到课堂」并记一次观看；
 * 中途收起、离开时看了 10 秒以上也记一次。
 */
import { Play } from '@gravity-ui/icons'
import { useEffect, useRef, useState } from 'react'
import { hideLessonClip, isBiliPlayerUrl, isBiliWebUrl, type LessonClip, recordClipView } from '../../api/lesson'
import { notifyError } from '../../lib/notify'
import { Button, buttonVariants } from '../ui/button'
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog'
import { Spinner } from '../ui/spinner'
import { clipHeadline, clipLength, clock, minutes } from './labels'

const MIN_VIEW_SEC = 10

function timeText(c: LessonClip): string {
  if (c.startSec !== null && c.endSec !== null) return `${clock(c.startSec)}–${clock(c.endSec)} · ${minutes(c.endSec - c.startSec)}`
  if (c.startSec !== null) return `从 ${clock(c.startSec)} 开始`
  return c.durationSec ? `整集 ${minutes(c.durationSec)}` : '整集'
}

export function ClipCard({
  clip,
  compact,
  autoOpen,
  embedded,
  highlight,
  onHidden,
  onReturn,
}: {
  clip: LessonClip
  compact?: boolean
  autoOpen?: boolean
  /** 嵌在别处（开场回顾的「回看片段」）：播放器的开关由外面管 */
  embedded?: boolean
  highlight?: boolean
  onHidden?: () => void
  /** 「回到课堂」 */
  onReturn?: () => void
}) {
  const [open, setOpen] = useState(!!autoOpen)
  const [hiding, setHiding] = useState(false)
  const [due, setDue] = useState(false)
  const frame = useRef<HTMLIFrameElement>(null)
  const started = useRef<number | null>(null)
  const recorded = useRef(false)
  const timers = useRef<ReturnType<typeof setTimeout>[]>([])
  const len = clipLength(clip)
  const player = isBiliPlayerUrl(clip.playerUrl) ? clip.playerUrl : null
  const web = isBiliWebUrl(clip.webUrl) ? clip.webUrl : null

  const record = (force = false) => {
    if (recorded.current || started.current === null) return
    const sec = (Date.now() - started.current) / 1000
    if (!force && sec < MIN_VIEW_SEC) return
    recorded.current = true
    void recordClipView(clip.id, sec).catch(() => {
      /* 记观看失败不打扰 */
    })
  }
  const recordRef = useRef(record)
  useEffect(() => {
    recordRef.current = record
  })

  // 点进播放器（iframe 拿到焦点）时开始计时
  useEffect(() => {
    if (!open) return
    const onBlur = () => {
      if (document.activeElement === frame.current && started.current === null) {
        started.current = Date.now()
        recorded.current = false
        if (len) {
          const t = setTimeout(() => {
            setDue(true)
            recordRef.current(true)
          }, len * 1000)
          timers.current.push(t)
        }
      }
    }
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [open, len])

  useEffect(
    () => () => {
      timers.current.forEach(clearTimeout)
      recordRef.current()
    },
    [],
  )

  const close = () => {
    record()
    timers.current.forEach(clearTimeout)
    timers.current = []
    started.current = null
    setOpen(false)
    setDue(false)
  }

  const hide = async () => {
    setHiding(true)
    try {
      close()
      await hideLessonClip(clip.id)
      onHidden?.()
    } catch (e) {
      notifyError(e)
    } finally {
      setHiding(false)
    }
  }

  const [why, setWhy] = useState(false)
  const head = clipHeadline(clip)
  const reason = clip.reasonBy === 'model' && clip.reason ? clip.reason : null
  const done = due && (
    <div className="flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm">
      <span className="min-w-0 flex-1">这一段看完了</span>
      <Button
        size="sm"
        onPress={() => {
          close()
          onReturn?.()
        }}
      >
        回到课堂
      </Button>
    </div>
  )
  const frameEl = player && (
    <iframe
      ref={frame}
      src={player}
      title={`B 站播放器：${clip.title}`}
      className="aspect-video w-full rounded-xl border-0 bg-black"
      allow="fullscreen; encrypted-media; picture-in-picture"
      sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation"
    />
  )
  return (
    <div
      className={`flex flex-col gap-2 rounded-xl border p-3 transition-colors duration-500 ${highlight ? 'bg-muted' : 'bg-card'}`}
      data-clip={clip.id}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="line-clamp-2 text-sm font-medium break-words" title={clip.title}>
          {head}
        </div>
        <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground tabular-nums">
          <span>{timeText(clip)}</span>
          {clip.views > 0 && <span>看过 {clip.views} 次</span>}
        </div>
      </div>
      {!compact && reason && why && <p className="text-xs leading-relaxed text-muted-foreground">{reason}</p>}
      {embedded && open && frameEl}
      {embedded && done}
      <div className="flex flex-wrap items-center gap-1">
        {player && !embedded && (
          <Button size="sm" variant="secondary" onPress={() => setOpen(true)}>
            <Play data-icon="inline-start" />
            播放
          </Button>
        )}
        {onHidden && (
          <Button size="sm" variant="ghost" isPending={hiding} onPress={() => void hide()}>
            {hiding && <Spinner data-icon="inline-start" />}
            换一个
          </Button>
        )}
        {!compact && reason && (
          <Button size="sm" variant="ghost" className="text-muted-foreground" aria-expanded={why} onPress={() => setWhy((w) => !w)}>
            {why ? '收起' : '为什么推荐'}
          </Button>
        )}
        {web && (
          <a
            href={web}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => {
              // 去 B 站看也算看过（时长不知道）
              if (!recorded.current) {
                recorded.current = true
                void recordClipView(clip.id).catch(() => {})
              }
            }}
            className={buttonVariants({ variant: 'ghost', size: 'sm', className: 'ml-auto' })}
          >
            在 B 站打开
          </a>
        )}
      </div>
      {!embedded && player && (
        <Dialog isOpen={open} onOpenChange={(o) => !o && close()} className="sm:max-w-[min(960px,calc(100vw-64px))]">
          <DialogHeader>
            <DialogTitle className="min-w-0 pr-8 leading-snug">{head}</DialogTitle>
            <DialogDescription className="tabular-nums">{timeText(clip)}</DialogDescription>
          </DialogHeader>
          {frameEl}
          {done}
        </Dialog>
      )}
    </div>
  )
}
