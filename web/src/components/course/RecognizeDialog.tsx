/**
 * 识别报价（M2-B 3-5、3-7、3-9）：资料行「识别这 N 页」、照片上传后、「开始分析」前有没识别的页、核对时「这页重新识别」都弹它。
 * 先补页面图（PDF 在浏览器里画），再逐份报价；确认后交给 useAnalysis 的识别接力。
 * - thenAnalyze：识别完接着分析（显示分析的报价，合计一起报）
 * - 读不出字的（照片、扫描件）必须识别；公式多的 PDF 可以不选
 * - 「更准（公式页多认一遍）」收在「更多」里；「这页重新识别」固定多认一遍，换一种读法
 * - 没接上 AI、现在的模型看不了图片：不准备页面、不报价，直接说清楚并给「先接上 AI」/「换个能看图的模型」（接好会回到这一页）
 * - 额度不够：红字说已花多少、上限多少，旁边「调高上限」，调好重新报价
 */
import { ChevronDown, Xmark } from '@gravity-ui/icons'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { type AnalyzeQuote } from '../../api/analyze'
import { errorMessage, getVisionQuote, type Source, type VisionQuote } from '../../api'
import { useModelStatus } from '../../api/modelStore'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import { Collapsible, CollapsibleContent } from '../ui/collapsible'
import { Dialog, DialogClose, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog'
import { Field, FieldLabel } from '../ui/field'
import { Spinner } from '../ui/spinner'
import { ConnectAiButton } from '../ui/ConnectAi'
import { RaiseBudgetButton } from '../ui/RaiseBudget'
import { etaText, visionHint, yuanText } from './labels'
import type { VisionItem } from './useAnalysis'
import { prepareVisionImages } from './vision-flow'

/** 识别一页大约几秒（实测 3–4 秒，留点余量） */
const SECONDS_PER_PAGE = 5

type QuoteState = { quote?: VisionQuote; error?: string }

/** 读不出字的必须先识别；有字、只是公式多的可以不识别 */
const required = (s: Source) => s.charCount === 0

export default function RecognizeDialog({
  courseId, sources, thenAnalyze, again = false, pages, busy, onClose, onStart, onSkipAnalyze,
}: {
  courseId: string
  sources: Source[]
  /** 识别完接着分析：分析的报价（还没算出来时传 null） */
  thenAnalyze?: AnalyzeQuote | null
  again?: boolean
  pages?: number[]
  busy: boolean
  onClose: () => void
  onStart: (items: VisionItem[], thenAnalyze: boolean) => Promise<unknown>
  /** 没有必须识别的资料时，给「不识别，直接分析」 */
  onSkipAnalyze?: () => void
}) {
  const doubleId = useId()
  const onePage = again && !!pages?.length
  const [double, setDouble] = useState(onePage)
  const [picked, setPicked] = useState<Set<string>>(() => new Set(sources.map((s) => s.id)))
  const [quotes, setQuotes] = useState<Record<string, QuoteState>>({})
  const [prepared, setPrepared] = useState(false)
  const [starting, setStarting] = useState(false)
  const [requote, setRequote] = useState(0)
  const analyzing = thenAnalyze !== undefined
  // 能不能识别：没接上 AI（key）、模型看不了图（vision）、还没查到（loading）
  const { status: model, error: modelError } = useModelStatus()
  // 查不到接没接上（接口出错）时不拦着，交给后端报错
  const blocked: 'loading' | 'key' | 'vision' | null = !model ? (modelError ? null : 'loading') : model.source === 'none' ? 'key' : !model.visionModel ? 'vision' : null

  // 父组件每次渲染可能给新数组：按 id 和页码判断要不要重新报价
  const key = `${sources.map((s) => s.id).join(',')}|${pages?.join(',') ?? ''}`
  const input = useRef({ sources, pages })
  useLayoutEffect(() => {
    input.current = { sources, pages }
  })
  useEffect(() => {
    if (blocked) return
    let stop = false
    const ctrl = new AbortController()
    const { sources, pages } = input.current
    void (async () => {
      for (const s of sources) {
        try {
          if (!prepared) await prepareVisionImages(courseId, s, pages)
          if (stop) return
          const quote = await getVisionQuote(courseId, s.id, { double, again, pages }, ctrl.signal)
          if (!stop) setQuotes((q) => ({ ...q, [s.id]: { quote } }))
        } catch (e) {
          if (!stop) setQuotes((q) => ({ ...q, [s.id]: { error: errorMessage(e) } }))
        }
      }
      if (!stop) setPrepared(true)
    })()
    return () => {
      stop = true
      ctrl.abort()
    }
    // prepared 只用来跳过第二次补图，不该触发重新报价
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courseId, key, double, again, blocked, requote])

  const chosen = sources.filter((s) => picked.has(s.id) && quotes[s.id]?.quote)
  const loading = sources.some((s) => !quotes[s.id] || (quotes[s.id].quote && quotes[s.id].quote!.double !== double))
  const visionYuan = chosen.reduce((n, s) => n + (quotes[s.id].quote?.expectedYuan ?? 0), 0)
  const visionPages = chosen.reduce((n, s) => n + (quotes[s.id].quote?.pages.length ?? 0), 0)
  const totalYuan = visionYuan + (thenAnalyze?.expectedYuan ?? 0)
  const seconds = visionPages * SECONDS_PER_PAGE * (double ? 2 : 1) + (thenAnalyze?.seconds ?? 0)
  const anyQuote = sources.map((s) => quotes[s.id]?.quote).find(Boolean)
  const overBudget = !!anyQuote && anyQuote.spentYuan + totalYuan > anyQuote.budgetYuan + 1e-9
  const sameAgain = onePage && !!anyQuote && anyQuote.expectedYuan === 0 && anyQuote.cachedCalls >= anyQuote.estimatedCalls
  const missingRequired = sources.some((s) => required(s) && !quotes[s.id]?.quote && quotes[s.id]?.error)
  const canStart = !blocked && !loading && !busy && !overBudget && !sameAgain && !missingRequired && chosen.length > 0
  const hasRequired = sources.some(required)

  const items = useMemo<VisionItem[]>(
    () => chosen.map((s) => ({ source: s, quote: quotes[s.id].quote!, ...(pages ? { pages } : {}) })),
    [chosen, quotes, pages],
  )

  const title = onePage
    ? `重新识别第 ${pages!.join('、')} 页`
    : analyzing ? '先把照片和扫描页认出来' : sources.length === 1 ? `识别「${sources[0].fileName}」` : '识别'

  return (
    <Dialog isOpen onOpenChange={(open) => !open && !starting && onClose()} showCloseButton={false} className="max-h-[calc(100dvh-2rem)] sm:max-w-[460px] [&>[role=dialog]]:min-h-0 [&>[role=dialog]]:grid-rows-[auto_minmax(0,1fr)_auto]">
      <DialogClose variant="ghost" size="icon-sm" className="absolute top-4 right-4" aria-label="关闭"><Xmark /></DialogClose>
      <DialogHeader>
        <DialogTitle className="min-w-0 pr-8 break-all">{title}</DialogTitle>
      </DialogHeader>
      {blocked === 'key' || blocked === 'vision' ? (
        <>
          <div className="-mx-1 flex min-h-0 flex-col gap-3 overflow-y-auto px-1">
            <p className="text-[15px]">
              {blocked === 'key' ? '看图识别要先接上 AI。' : `${visionHint(model && model.source !== 'none' ? model.suggestedVisionModel : null)}。`}
            </p>
            <p className="text-sm text-muted-foreground">接好会回到这一页，再点一次识别就行。</p>
          </div>
          <DialogFooter>
            {analyzing && !hasRequired && onSkipAnalyze && blocked === 'vision' ? (
              <Button variant="secondary" onPress={onSkipAnalyze}>不识别，直接分析</Button>
            ) : (
              <Button variant="secondary" onPress={onClose}>先不识别</Button>
            )}
            <ConnectAiButton size="default" vision={blocked === 'vision'} />
          </DialogFooter>
        </>
      ) : (
        <>
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
            <p className="text-sm text-muted-foreground">
              {onePage ? '让 AI 换一种读法再认一遍，和原来的对照，不一样的地方会标出来。' : '让 AI 看图把字和公式读出来。认完可以对照原图检查，不检查也行。'}
            </p>

            {(analyzing || sources.length > 1) && (
              <ul className="divide-y divide-border rounded-xl border border-border px-3" aria-label="要识别的资料">
                {sources.map((s) => {
                  const q = quotes[s.id]
                  const meta = q?.error ? q.error : q?.quote ? `${q.quote.pages.length} 页 · ${yuanText(q.quote.expectedYuan)}` : '正在准备…'
                  return (
                    <li key={s.id} className="flex min-h-11 items-center gap-2 py-2 text-sm">
                      {!required(s) && (
                        <Checkbox
                          aria-label={`也识别「${s.fileName}」`}
                          className="flex-none"
                          isSelected={picked.has(s.id)}
                          onChange={(on) => setPicked((p) => {
                            const n = new Set(p)
                            if (on) n.add(s.id)
                            else n.delete(s.id)
                            return n
                          })}
                        />
                      )}
                      <span className="min-w-0 flex-1 truncate" title={s.fileName}>{s.fileName}</span>
                      <span className={`max-w-[45%] flex-none truncate text-[13px] tabular-nums ${q?.error ? 'text-destructive' : 'text-muted-foreground'}`} title={meta}>{meta}</span>
                    </li>
                  )
                })}
              </ul>
            )}
            {analyzing && sources.some((s) => !required(s)) && (
              <p className="-mt-1 text-[13px] text-muted-foreground">能勾掉的是公式多的 PDF：不识别也能读，识别了更准。</p>
            )}

            <div className="mt-1 flex items-baseline gap-2 text-base tabular-nums" aria-live="polite">
              {loading ? (
                <span className="flex items-center gap-2 text-muted-foreground">
                  <Spinner className="size-4" />
                  {prepared ? '正在算报价…' : '正在准备页面…'}
                </span>
              ) : sameAgain ? (
                <span className="text-sm text-muted-foreground">这一页已经认过两遍了，再认结果也一样。可以在核对里点「更多 → 改文字」直接改。</span>
              ) : (
                <>
                  <span>
                    {analyzing
                      ? `识别 ${visionPages} 页，再分析，合计${yuanText(totalYuan)}`
                      : `${visionPages} 页，${yuanText(visionYuan)}`}
                  </span>
                  <span className="text-sm text-muted-foreground">{etaText(seconds)}</span>
                </>
              )}
            </div>
            {overBudget && anyQuote && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <p role="alert" className="min-w-0 flex-1 text-sm text-destructive">
                  这次要用的额度不够（已花 ¥{anyQuote.spentYuan.toFixed(2)}，上限 ¥{anyQuote.budgetYuan}）。
                </p>
                <RaiseBudgetButton need={totalYuan} onRaised={() => setRequote((n) => n + 1)} />
              </div>
            )}
            {!sources.length || (sources.length === 1 && quotes[sources[0].id]?.error) ? (
              <p role="alert" className="text-sm text-destructive">{quotes[sources[0]?.id]?.error ?? '没有要识别的页'}</p>
            ) : null}

            {!onePage && (
              <Collapsible>
                <Button slot="trigger" size="sm" variant="ghost" className="group text-muted-foreground">
                  更多
                  <ChevronDown className="size-3.5 group-aria-expanded:rotate-180" />
                </Button>
                <CollapsibleContent>
                  <Field orientation="horizontal" className="gap-2 py-1">
                    <Checkbox id={doubleId} isSelected={double} isDisabled={starting} onChange={setDouble} />
                    <FieldLabel htmlFor={doubleId} className="font-normal">更准：公式页认两遍对照（多花一倍）</FieldLabel>
                  </Field>
                </CollapsibleContent>
              </Collapsible>
            )}
          </div>
          <DialogFooter>
            {analyzing && !hasRequired && onSkipAnalyze ? (
              <Button variant="secondary" isDisabled={starting} onPress={onSkipAnalyze}>不识别，直接分析</Button>
            ) : (
              <Button variant="secondary" isDisabled={starting} onPress={onClose}>先不识别</Button>
            )}
            <Button
              isDisabled={!canStart}
              isPending={starting}
              onPress={async () => {
                setStarting(true)
                const r = await onStart(items, analyzing)
                setStarting(false)
                if (r) onClose()
              }}
            >
              {starting && <Spinner />}
              {analyzing ? '识别完接着分析' : '开始识别'}
            </Button>
          </DialogFooter>
        </>
      )}
    </Dialog>
  )
}
