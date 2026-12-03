/**
 * 核对一页（可选）：左边原图、右边认出来的字。读错了点「这页有错，重新识别」；
 * 想自己改字在「更多 → 改文字」里（改的是带公式写法的原文）。
 */
import { Ellipsis, Xmark } from '@gravity-ui/icons'
import { Fragment, useState } from 'react'
import { reviewVision, type SourcePageView, visionImageUrl, visionOriginalUrl } from '../../api'
import { useAction } from '../../api/hooks'
import { Rich } from '../../lib/rich'
import type { VisionDifference } from '../../../../packages/core/src/types.ts'
import { Button } from '../ui/button'
import { Dialog, DialogClose, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog'
import { DropdownMenu, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu'
import { Textarea } from '../ui/textarea'
import { Spinner } from '../ui/spinner'
import { TextWithTables } from './MdTable'

type Choice = 'first' | 'second'
interface Part {
  before: string
  first: string
  diff: VisionDifference
}

function splitDifferences(text: string, differences: VisionDifference[]) {
  let cursor = 0
  const parts = differences.map((diff): Part => {
    const part = { before: text.slice(cursor, diff.start), first: text.slice(diff.start, diff.end), diff }
    cursor = diff.end
    return part
  })
  return { parts, tail: text.slice(cursor) }
}

function PageImage({ src, page }: { src: string; page: number }) {
  const [zoom, setZoom] = useState(100)
  return (
    <section className="flex min-h-0 min-w-0 flex-col gap-2">
      <header className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">原图</h3>
        <div className="flex items-center gap-1">
          <Button size="icon-sm" variant="ghost" aria-label="缩小页面图" isDisabled={zoom <= 75} onPress={() => setZoom(zoom - 25)}>−</Button>
          <span className="min-w-11 text-center text-xs text-muted-foreground tabular-nums">{zoom}%</span>
          <Button size="icon-sm" variant="ghost" aria-label="放大页面图" isDisabled={zoom >= 250} onPress={() => setZoom(zoom + 25)}>+</Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-muted">
        <img alt={`第 ${page} 页页面图`} src={src} style={{ width: `${zoom}%` }} className="block max-w-none" />
      </div>
    </section>
  )
}

function VersionChoice({ part, onChoose, onEdit }: { part: Part; onChoose: (choice: Choice) => void; onEdit: () => void }) {
  const { diff, first } = part
  return (
    <div className="max-h-[32vh] shrink-0 overflow-auto rounded-lg border border-border p-3 text-sm" aria-label="核对这一处">
      {diff.cells?.length ? (
        <ul className="mb-2 space-y-1 text-xs text-muted-foreground">
          {diff.cells.map((cell) => (
            <li key={`${cell.matrix}:${cell.row}:${cell.column}`} className="flex flex-wrap items-baseline gap-x-2">
              <span>矩阵 {cell.matrix} · 第 {cell.row} 行第 {cell.column} 列</span>
              <Rich>{cell.first === null ? '空白' : `$${cell.first}$`}</Rich>
              <span>／</span>
              <Rich>{cell.second === null ? '空白' : `$${cell.second}$`}</Rich>
            </li>
          ))}
        </ul>
      ) : null}
      {diff.alternative !== undefined && (
        <div className="grid gap-2 sm:grid-cols-2">
          <button className="min-w-0 overflow-x-auto rounded-lg border border-border p-2 text-left hover:bg-muted focus-visible:outline-2" type="button" onClick={() => onChoose('first')}>
            <span className="mb-1 block text-xs text-muted-foreground">采用第一次</span><Rich className="whitespace-pre-wrap">{first || '空白'}</Rich>
          </button>
          <button className="min-w-0 overflow-x-auto rounded-lg border border-border p-2 text-left hover:bg-muted focus-visible:outline-2" type="button" onClick={() => onChoose('second')}>
            <span className="mb-1 block text-xs text-muted-foreground">采用第二次</span><Rich className="whitespace-pre-wrap">{diff.alternative || '空白'}</Rich>
          </button>
        </div>
      )}
      <Button size="sm" variant="ghost" onPress={onEdit}>自己改</Button>
    </div>
  )
}

export default function VisionReview({
  courseId, sourceId, fileName, page, busy, onClose, onSaved, onRecognizeAgain,
}: {
  courseId: string
  sourceId: string
  fileName: string
  page: SourcePageView
  busy: boolean
  onClose: () => void
  onSaved: (p: SourcePageView) => void
  /** 「这页有错，重新识别」：关掉核对，页面弹这一页的报价 */
  onRecognizeAgain?: () => void
}) {
  const info = page.vision!
  const [draft, setDraft] = useState(page.text)
  const [editing, setEditing] = useState(false)
  const [choices, setChoices] = useState<Record<number, Choice>>({})
  const [selected, setSelected] = useState<number>()
  const [manual, setManual] = useState(false)
  const annotate = !info.confirmed && !manual
  const { parts, tail } = splitDifferences(page.text, annotate ? info.differences : [])
  const change = draft !== page.text
  const save = useAction((confirmed: boolean) => reviewVision(courseId, sourceId, page.page, {
    revision: info.revision, confirmed, ...(change ? { text: draft } : {}),
  }), { onSuccess: onSaved, silent: true })

  function choose(index: number, choice: Choice) {
    const next = { ...choices, [index]: choice }
    setChoices(next)
    setDraft(parts.map(({ before, first, diff }, i) => before + (next[i] === 'second' ? diff.alternative ?? first : first)).join('') + tail)
    setSelected(undefined)
  }

  return (
    <Dialog isOpen onOpenChange={(open) => !open && !save.pending && onClose()} showCloseButton={false} className="h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] sm:max-w-[1260px] [&>[role=dialog]]:min-h-0 [&>[role=dialog]]:grid-rows-[auto_minmax(0,1fr)_auto]">
      <DialogClose variant="ghost" size="icon-sm" className="absolute top-4 right-4" aria-label="关闭"><Xmark /></DialogClose>
      <DialogHeader>
        <DialogTitle className="min-w-0 truncate pr-8" title={fileName}>{fileName} · 第 {page.page} 页</DialogTitle>
        <p className="text-sm text-muted-foreground">对照原图看看有没有读错。不核对也能用。</p>
      </DialogHeader>
      <div className="grid min-h-0 flex-1 grid-rows-2 gap-4 md:grid-cols-2 md:grid-rows-1">
        <PageImage page={page.page} src={visionImageUrl(courseId, sourceId, page.page)} />
        <section className="flex min-h-0 min-w-0 flex-col gap-2">
          <header className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{editing ? '改文字（公式按 $…$ 写）' : '认出来的字'}</h3>
            {editing ? (
              <Button size="sm" variant="secondary" onPress={() => setEditing(false)}>看排版</Button>
            ) : (
              <DropdownMenuTrigger>
                <Button size="sm" variant="ghost" aria-label="更多">
                  更多
                  <Ellipsis className="size-4" />
                </Button>
                <DropdownMenu
                  placement="bottom end"
                  className="min-w-[180px]"
                  aria-label="更多"
                  onAction={(key) => {
                    if (key === 'edit') setEditing(true)
                    if (key === 'original') window.open(visionOriginalUrl(courseId, sourceId, page.page), '_blank', 'noopener')
                  }}
                >
                  <DropdownMenuItem id="edit">改文字</DropdownMenuItem>
                  <DropdownMenuItem id="original">下载原件</DropdownMenuItem>
                </DropdownMenu>
              </DropdownMenuTrigger>
            )}
          </header>
          {editing ? (
            <Textarea
              aria-label="改文字"
              className="min-h-0 flex-1 resize-none rounded-lg border border-border bg-muted p-3 font-mono text-sm leading-relaxed text-foreground outline-none focus:border-foreground"
              value={draft}
              maxLength={24_000}
              onChange={(e) => {
                setDraft(e.currentTarget.value)
                setManual(true)
                setSelected(undefined)
              }}
            />
          ) : (
            <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-card p-4 font-serif text-sm leading-[1.9] break-words whitespace-pre-wrap text-foreground">
              {parts.map(({ before, first, diff }, i) => (
                <Fragment key={i}>
                  <TextWithTables text={before} />
                  <button
                    type="button" aria-label={`核对第 ${i + 1} 处`}
                    aria-pressed={selected === i}
                    className="inline rounded-sm bg-muted px-0.5 text-left text-foreground underline decoration-muted-foreground decoration-dotted underline-offset-4 hover:decoration-foreground focus-visible:outline-2"
                    onClick={() => setSelected(selected === i ? undefined : i)}
                  >
                    <Rich>{(choices[i] === 'second' ? diff.alternative : first) || '〔空白〕'}</Rich>
                  </button>
                </Fragment>
              ))}
              <TextWithTables text={manual ? draft : tail || (parts.length === 0 ? '空白页' : '')} />
            </div>
          )}
          {!editing && selected !== undefined && parts[selected] && (
            <VersionChoice part={parts[selected]} onChoose={(choice) => choose(selected, choice)} onEdit={() => setEditing(true)} />
          )}
        </section>
      </div>
      <DialogFooter className="items-center">
        {save.error && <p role="alert" className="mr-auto text-sm text-destructive">{save.error.message}</p>}
        {onRecognizeAgain && !change && (
          <Button variant="ghost" className={save.error ? '' : 'mr-auto'} isDisabled={busy || save.pending} onPress={onRecognizeAgain}>
            这页有错，重新识别
          </Button>
        )}
        {change && <Button variant="secondary" isDisabled={busy || save.pending} onPress={() => void save.run(false)}>保存修改</Button>}
        <Button isDisabled={busy || (!change && info.confirmed)} isPending={save.pending} onPress={() => void save.run(true)}>
          {save.pending && <Spinner />}
          {!change && info.confirmed ? '已确认' : '这一页没问题'}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}
