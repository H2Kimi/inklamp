/**
 * 预览卡里能识别的资料（照片、PDF）：每页一行（缩略图、状态、「核对」），底下「识别这 N 页」或「全部重新识别」。
 * 报价和开始识别交给页面上的 RecognizeDialog（onRecognize），核对弹 VisionReview。
 */
import { useState } from 'react'
import { canRecognize, type Source, type SourcePageView, visionImageUrl } from '../../api'
import { useModelStatus } from '../../api/modelStore'
import { Button } from '../ui/button'
import { CardContent, CardFooter } from '../ui/card'
import { ConnectAiButton } from '../ui/ConnectAi'
import { recognizeLabel, visionHint } from './labels'
import { isPendingPage } from './vision-flow'
import VisionReview from './VisionReview'

function pageStatus(page: SourcePageView) {
  const info = page.vision
  if (info?.confirmed) return '核对过'
  if (info?.differences.length) return `有 ${info.differences.length} 处两遍读得不一样`
  if (info?.recognized) return '已识别'
  return isPendingPage(page) ? '还没识别' : '直接读出'
}

export interface RecognizeRequest {
  again?: boolean
  pages?: number[]
}

export default function VisionActions({
  courseId, source, pages, busy, onRecognize, onSaved, onPreview, selected,
}: {
  courseId: string
  source: Source
  pages: SourcePageView[]
  busy: boolean
  onRecognize: (req: RecognizeRequest) => void
  onSaved: (page: SourcePageView) => void
  onPreview: (page: number) => void
  selected?: number
}) {
  const [reviewPage, setReviewPage] = useState<number>()
  const waiting = pages.filter(isPendingPage).length
  const haveImages = pages.some((p) => p.vision?.recognized && p.vision.hasImage)
  const canRun = canRecognize(source) && (waiting > 0 || haveImages)
  const { status: model, error: modelError } = useModelStatus()
  const checkingModel = canRun && !model && !modelError
  const missingKey = model?.source === 'none'
  const noVision = model && model.source !== 'none' && !model.visionModel
  const review = pages.find((p) => p.page === reviewPage && p.vision?.recognized)
  return (
    <>
      <CardContent className="min-h-0 flex-none gap-2">
        <ol className="max-h-[220px] divide-y divide-border overflow-auto" aria-label="每页的识别情况">
          {pages.map((page) => (
            <li key={page.page} className="flex min-h-11 items-center gap-2.5 py-1">
              <button
                type="button"
                className={`flex min-h-8 min-w-0 items-center gap-2.5 text-sm outline-none hover:underline focus-visible:underline ${selected === page.page ? 'font-semibold' : ''}`}
                onClick={() => onPreview(page.page)}
                aria-pressed={selected === page.page}
              >
                {page.vision?.hasImage && (
                  <img src={visionImageUrl(courseId, source.id, page.page)} alt="" loading="lazy"
                    className={`h-10 w-8 flex-none rounded border object-cover ${selected === page.page ? 'border-foreground' : 'border-border'}`} />
                )}
                第 {page.page} 页
              </button>
              <span className="ml-auto text-[13px] text-muted-foreground">{pageStatus(page)}</span>
              {page.vision?.recognized && page.vision.hasImage && (
                <Button size="sm" variant="ghost" aria-label={`核对第 ${page.page} 页`} onPress={() => setReviewPage(page.page)}>
                  核对
                </Button>
              )}
            </li>
          ))}
        </ol>
      </CardContent>
      {canRecognize(source) && (waiting > 0 || haveImages) && (
        <CardFooter className="flex-none justify-end">
          {missingKey || noVision ? (
            <div className="flex flex-wrap items-center justify-end gap-2 text-sm text-muted-foreground">
              <span>{missingKey ? '识别照片要先接上 AI' : visionHint(model?.suggestedVisionModel)}</span>
              <ConnectAiButton vision={!missingKey} variant="secondary" />
            </div>
          ) : waiting > 0 ? (
            <Button size="sm" variant="secondary" isDisabled={busy || checkingModel} onPress={() => onRecognize({})}>
              {recognizeLabel(waiting, model?.visionYuanPerPage)}
            </Button>
          ) : (
            <Button size="sm" variant="ghost" className="text-muted-foreground" isDisabled={busy} onPress={() => onRecognize({ again: true })}>
              全部重新识别
            </Button>
          )}
        </CardFooter>
      )}
      {review && (
        <VisionReview key={`${review.page}:${review.vision?.revision}`} courseId={courseId} sourceId={source.id} fileName={source.fileName}
          page={review} busy={busy} onClose={() => setReviewPage(undefined)} onSaved={onSaved}
          onRecognizeAgain={() => {
            setReviewPage(undefined)
            onRecognize({ again: true, pages: [review.page] })
          }} />
      )}
    </>
  )
}
