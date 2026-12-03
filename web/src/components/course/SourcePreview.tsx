/**
 * 资料预览：按页显示读出来的文字（公式用 Rich 渲染）。照片和 PDF 上面列每页的缩略图和识别情况；
 * 还没识别的照片页直接显示照片。父组件按资料 id 加 key，换资料时页码回到第 1 页。
 */
import { ChevronLeft, ChevronRight } from '@gravity-ui/icons'
import { Fragment, useEffect, useRef, useState } from 'react'
import { type Block, canRecognize, getSource, type Source, type SourcePageView, visionImageUrl } from '../../api'
import { useApi } from '../../api/hooks'
import { Rich } from '../../lib/rich'
import { parseTable } from '../../lib/md-table'
import { Button } from '../ui/button'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '../ui/card'
import { Badge } from '../ui/badge'
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs'
import { Empty, ErrorState, Loading } from '../ui/states'
import { MdTable, TextWithTables } from './MdTable'
import VisionActions, { type RecognizeRequest } from './VisionActions'

function BlockView({ b }: { b: Block }) {
  switch (b.kind) {
    case 'heading':
      return <Rich as="p" className="mt-3 mb-1 font-semibold first:mt-0">{b.text}</Rich>
    case 'formula':
      return <Rich as="div" className="my-2 overflow-x-auto overflow-y-hidden text-center">{b.latex ? `$${b.latex}$` : b.text}</Rich>
    case 'table':
      return <MdTable rows={parseTable(b.text)} />
    case 'image':
      return <p className="my-1 font-sans text-xs text-muted-foreground">[图片]</p>
    case 'notes':
      return <Rich as="p" className="mb-1.5 font-sans text-xs whitespace-pre-wrap text-muted-foreground">{b.text}</Rich>
    default:
      return <Rich as="p" className="mb-1.5 whitespace-pre-wrap">{b.text}</Rich>
  }
}

function PageBody({ page }: { page: SourcePageView }) {
  const blocks = page.blocks.filter((b) => b.text.trim() || b.latex)
  if (blocks.length === 0 && !page.text.trim()) return <Empty title="这一页没有文字" className="py-10 font-sans" />
  if (blocks.length === 0)
    return (
      <div className="whitespace-pre-wrap">
        <TextWithTables text={page.text} />
      </div>
    )
  return (
    <>
      {blocks.map((b) => (
        <Fragment key={b.id}>
          <BlockView b={b} />
        </Fragment>
      ))}
    </>
  )
}

function Pager({ total, page, onChange }: { total: number; page: number; onChange: (p: number) => void }) {
  if (total <= 1) return null
  if (total <= 6)
    return (
      <Tabs selectedKey={String(page)} onSelectionChange={(k) => onChange(Number(k))} className="w-fit flex-none">
        <TabsList aria-label="页码">
          {Array.from({ length: total }, (_, i) => String(i + 1)).map((p) => (
            <TabsTrigger key={p} id={p} className="min-h-8 px-3">{p}</TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    )
  return (
    <div className="flex flex-none items-center gap-1 text-sm text-muted-foreground tabular-nums">
      <Button size="icon-sm" variant="ghost" aria-label="上一页" isDisabled={page <= 1} onPress={() => onChange(page - 1)}>
        <ChevronLeft className="size-4" />
      </Button>
      <span className="min-w-[4.5em] text-center">
        {page} / {total}
      </span>
      <Button size="icon-sm" variant="ghost" aria-label="下一页" isDisabled={page >= total} onPress={() => onChange(page + 1)}>
        <ChevronRight className="size-4" />
      </Button>
    </div>
  )
}

export default function SourcePreview({
  courseId, source, className = '', busy, refresh, onRecognize, onSaved,
}: {
  courseId: string
  source: Source
  className?: string
  busy: boolean
  refresh: number
  /** 「识别这 N 页」「全部重新识别」「这页重新识别」：页面弹报价 */
  onRecognize: (source: Source, req: RecognizeRequest) => void
  onSaved: () => void
}) {
  const { data, error, reload, setData } = useApi((s) => getSource(courseId, source.id, s), [courseId, source.id])
  // refresh 变了（识别做完一页、整份做完）：保留手上的页列表重取，不闪加载
  const firstRefresh = useRef(refresh)
  useEffect(() => {
    if (refresh !== firstRefresh.current) void reload()
  }, [refresh, reload])
  const [pageNo, setPageNo] = useState(1)
  const pages = data?.pages ?? []
  const page = pages.find((p) => p.page === pageNo) ?? pages[0]
  const useVision = (!!source.visionRecognized || (canRecognize(source) && source.visionPages > 0)) && !!data && !error
  // 能识别的资料：认过的页显示认出来的字；没认、但有照片的页直接显示照片
  const showImage = useVision && !!page?.vision?.hasImage && !page.vision.recognized && !page.text.trim()
  const showText = !showImage && (!useVision || !!page?.text)

  return (
    <Card className={`min-h-[280px] ${className}`}>
      <CardHeader className="flex flex-none items-center gap-3">
        <CardTitle role="heading" aria-level={3} className="mr-auto min-w-0 truncate text-base" title={source.fileName}>
          {source.fileName}
        </CardTitle>
        {!useVision && <Pager total={pages.length} page={pages.indexOf(page) + 1} onChange={(i) => setPageNo(pages[i - 1].page)} />}
      </CardHeader>
      {useVision && (
        <VisionActions courseId={courseId} source={source} pages={pages} busy={busy} selected={page?.page}
          onRecognize={(req) => onRecognize(source, req)} onPreview={setPageNo}
          onSaved={(next) => {
            if (data) setData((prev) => {
              const detail = prev ?? data
              return { ...detail, pages: detail.pages.map((p) => p.page === next.page ? next : p) }
            })
            onSaved()
          }}
        />
      )}
      {showImage && page && (
        <CardContent className="mx-4 min-h-0 flex-1 overflow-auto rounded-xl bg-muted p-2">
          <img src={visionImageUrl(courseId, source.id, page.page)} alt={`第 ${page.page} 页照片`} className="mx-auto block max-h-[60vh] w-auto max-w-full rounded-lg" />
        </CardContent>
      )}
      {showText && <CardContent className="mx-4 block max-h-[60vh] min-h-0 flex-1 overflow-auto rounded-xl bg-muted px-4 py-3 font-serif text-[14px] leading-[1.9]">
        {error ? (
          <ErrorState error={error} onRetry={reload} className="py-10 font-sans" />
        ) : !data ? (
          <Loading className="py-10" />
        ) : !page ? (
          <Empty title="没有解析出内容" className="py-10 font-sans" />
        ) : (
          <PageBody page={page} />
        )}
      </CardContent>}
      {!useVision && page && (page.garbled || page.needsVision) && (
        <CardFooter className="flex flex-none items-center gap-2">
          {page.garbled && (
            <Badge variant="secondary">
              这页读出来是乱码
            </Badge>
          )}
          {page.needsVision && (
            <Badge variant="secondary">
              这页要让 AI 看图识别
            </Badge>
          )}
        </CardFooter>
      )}
    </Card>
  )
}
