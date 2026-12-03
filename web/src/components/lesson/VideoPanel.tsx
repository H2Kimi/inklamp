/**
 * 右栏「视频」：这节课每一段一个片段卡；正在找、没找到（给 B 站搜索链接）、出错几种状态。
 * 同一集整集视频不在几段里重复推荐：后面的段换下一个候选，都重复时写「和第 n 段是同一集」（pickSegmentClips）。
 */
import { ArrowUpRightFromSquare } from '@gravity-ui/icons'
import { useEffect, useRef, useState } from 'react'
import { isBiliWebUrl, type LessonSegment } from '../../api/lesson'
import { Rich } from '../../lib/rich'
import { VideoBiliLogin } from '../bili/VideoBiliLogin'
import { Empty, ErrorState, Loading } from '../ui/states'
import { Button, buttonVariants } from '../ui/button'
import { Skeleton } from '../ui/skeleton'
import { Spinner } from '../ui/spinner'
import { ClipCard } from './ClipCard'
import { pickSegmentClips } from './labels'
import type { LessonClipsState } from './useLessonClips'

function SearchLink({ href, children }: { href: string | undefined; children: string }) {
  if (!href || !isBiliWebUrl(href)) return null
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: 'ghost', size: 'sm', className: '-ml-2 w-fit' })}>
      {children}
      <ArrowUpRightFromSquare data-icon="inline-end" />
    </a>
  )
}

export function VideoPanel({
  clips,
  segments,
  currentKey,
  focus,
  onReturn,
}: {
  clips: LessonClipsState
  /** 分段计划（开课后才有；没有时按后端给的段 key 列） */
  segments: LessonSegment[] | null
  currentKey: string | null
  focus: { key: string; n: number } | null
  onReturn: () => void
}) {
  const { data, error, reload, research } = clips
  const box = useRef<HTMLDivElement>(null)
  const [faded, setFaded] = useState(0)
  const flash = focus && focus.n !== faded ? focus.key : null
  const ready = !!data

  // 「看视频讲这段」：滚到当前段，闪一下
  useEffect(() => {
    if (!focus || !ready) return
    const el = box.current?.querySelector(`[data-seg="${CSS.escape(focus.key)}"]`)
    el?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    const t = setTimeout(() => setFaded(focus.n), 1600)
    return () => clearTimeout(t)
  }, [focus, ready])

  if (error && !data) return <ErrorState error={error} onRetry={() => void reload()} className="py-10" />
  if (!data) return <Loading className="py-10" />

  const keys = segments?.map((s) => s.key) ?? Object.keys(data.segments)
  // 段名取不到（还没开课、这一段也没找到片段）时不写，别把内部编号「s4」露出来
  const titleOf = (k: string) => segments?.find((s) => s.key === k)?.title ?? data.segments[k]?.[0]?.segmentTitle ?? (k === 'lesson' ? '整节课' : '')
  const running = data.status === 'running'
  const picked = pickSegmentClips(keys, data.segments)

  if (keys.length === 0)
    return (
      <Empty title="还没有分段" className="py-10">
        <SearchLink href={data.searchUrl}>去 B 站搜</SearchLink>
      </Empty>
    )

  return (
    <div ref={box} className="flex flex-col gap-4">
      <VideoBiliLogin hasPageClips={keys.some((key) => data.segments[key]?.[0]?.precision === 'page')} reloadClips={reload} />
      {data.status === 'failed' && (
        <div className="flex flex-col gap-1.5 rounded-lg bg-muted px-3 py-2.5 text-sm">
          <span className="text-destructive">{data.error || '没找完'}</span>
          <div className="flex items-center gap-1">
            <Button size="sm" variant="secondary" onPress={() => void research()}>
              重新找
            </Button>
            <SearchLink href={data.searchUrl}>去 B 站搜</SearchLink>
          </div>
        </div>
      )}
      {(running || data.status === 'stale') && (
        <div className="flex items-center gap-2 px-1 text-sm text-muted-foreground">
          <Spinner aria-hidden />
          正在 B 站找片段
        </div>
      )}
      {keys.map((k, i) => {
        const { clip: top, sameAs } = picked[k] ?? { clip: null }
        const cur = k === currentKey
        return (
          <section key={k} data-seg={k} className="flex scroll-mt-2 flex-col gap-2">
            <div className="flex items-baseline gap-2 px-1">
              <span className="flex-none text-xs text-muted-foreground tabular-nums">第 {i + 1} 段</span>
              <Rich className={`min-w-0 flex-1 truncate text-sm ${cur ? 'font-semibold' : 'font-medium'}`}>{titleOf(k)}</Rich>
              {cur && <i className="size-1.5 flex-none self-center rounded-full bg-foreground" aria-label="正在讲" />}
            </div>
            {top ? (
              <ClipCard key={top.id} clip={top} highlight={flash === k} onHidden={() => void reload()} onReturn={onReturn} />
            ) : sameAs ? (
              <p className="rounded-lg bg-muted px-3 py-2.5 text-sm text-muted-foreground">和第 {sameAs} 段是同一集视频</p>
            ) : running ? (
              <Skeleton className="h-[88px] rounded-lg" aria-label="正在找" />
            ) : (
              <div className="flex flex-col gap-1 rounded-lg bg-muted px-3 py-2.5 text-sm">
                <span className="text-muted-foreground">没找到合适的片段</span>
                <SearchLink href={data.searchUrls[k] ?? data.searchUrl}>去 B 站搜</SearchLink>
              </div>
            )}
          </section>
        )
      })}
    </div>
  )
}
