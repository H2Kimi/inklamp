/**
 * 课程资料：上传、改资料类型、删除、识别和预览，
 * 开始分析（旁边报价）、最近一次分析 / 识别的进度和「接着分析」、资料预览。
 */
import { ArrowRight } from '@gravity-ui/icons'
import { useMemo, useState } from 'react'
import { type Course, deleteSource, getCourse, type Job, listPapers, listSources, type PaperSummary, setSourceRole, type Source } from '../api'
import { getAnalyzeQuote } from '../api/analyze'
import { useApi } from '../api/hooks'
import { useModelStatus } from '../api/modelStore'
import { reloadCourses } from '../api/store'
import { notifyError } from '../lib/notify'
import { link, navigate } from '../lib/router'
import { Button } from '../components/ui/button'
import { Spinner } from '../components/ui/spinner'
import { ConnectAiButton } from '../components/ui/ConnectAi'
import { ErrorState, Loading } from '../components/ui/states'
import AnalysisCard from '../components/course/AnalysisCard'
import InferredCard from '../components/course/InferredCard'
import { etaText, isUsableSource, needsRecognition, yuanText } from '../components/course/labels'
import RecognizeDialog from '../components/course/RecognizeDialog'
import SourcePreview from '../components/course/SourcePreview'
import SourceSlots from '../components/course/SourceSlots'
import { useAnalysis } from '../components/course/useAnalysis'
import { useSourceUpload } from '../components/course/useUpload'
import type { RecognizeRequest } from '../components/course/VisionActions'

type RecognizeAsk = { sources: Source[]; thenAnalyze: boolean } & RecognizeRequest

function SourcesBody({ course, initialJob }: { course: Course; initialJob: Job | null }) {
  const list = useApi((s) => listSources(course.id, s), [course.id])
  const papers = useApi((s) => listPapers(course.id, s), [course.id])
  const [selected, setSelected] = useState<string>()
  const [sourceRefresh, setSourceRefresh] = useState(0)
  const [ask, setAsk] = useState<RecognizeAsk | null>(null)
  const quoteKey = (list.data ?? []).map((s) => `${s.id}:${s.role}:${s.pageCount}:${s.visionPages}:${s.visionRecognized ?? 0}:${s.visionDirty ?? ''}`).join(',')
  const quote = useApi((s) => getAnalyzeQuote(course.id, s), [course.id, quoteKey, papers.data?.length])

  const refresh = () => {
    void list.reload()
    void papers.reload()
    void reloadCourses()
  }

  const a = useAnalysis(
    course.id,
    initialJob,
    (job, live) => {
      if (live) {
        refresh()
        if (job.kind === 'vision') setSourceRefresh((n) => n + 1)
      }
    },
    // 识别每做完一页：页列表、资料行（「识别这 n 页」）跟着变
    (job, live) => {
      if (!live || job.kind !== 'vision') return
      void list.reload()
      setSourceRefresh((n) => n + 1)
    },
  )
  const up = useSourceUpload(
    () => course.id,
    (added) => {
      void list.reload()
      void reloadCourses()
      if (added[0]) setSelected(added[0].id)
      const photos = added.filter((s) => s.kind === 'image' && !s.duplicate && s.visionPages > 0)
      if (photos.length) setAsk({ sources: photos, thenAnalyze: false })
    },
  )

  const noAi = useModelStatus().ready === false
  const paperBySource = useMemo(() => new Map<string, PaperSummary>((papers.data ?? []).map((p) => [p.sourceId, p])), [papers.data])

  if (list.error && !list.data) return <ErrorState error={list.error} onRetry={list.reload} />
  if (!list.data) return <Loading />

  const sources = list.data
  const ready = sources.some(isUsableSource) || !!papers.data?.length
  const current = sources.find((s) => s.id === selected) ?? sources[0]
  const unreadPhotos = sources.filter(needsRecognition)
  const lastFailed = a.last?.kind === 'analyze' && (a.last.status === 'failed' || a.last.status === 'canceled')
  const q = quote.data
  const basisChanged = !!q && 'basis' in q && !!q.basis && 'basis' in course && q.basis !== course.basis

  const startAll = () => {
    if (unreadPhotos.length) setAsk({ sources: unreadPhotos, thenAnalyze: true })
    else void a.start.run()
  }
  const recognize = (s: Source, req: RecognizeRequest) => setAsk({ sources: [s], thenAnalyze: false, ...req })

  /** 报价：「约 ¥0.05，不到 1 分钟」；不用调模型时不写 */
  const price = q?.needsModel ? <span className="text-[13px] text-muted-foreground tabular-nums">{yuanText(q.expectedYuan)}，{etaText(q.seconds)}</span> : null

  const startButton = (primary: boolean) => noAi && (q?.needsModel !== false || unreadPhotos.length > 0) ? (
    <ConnectAiButton variant={primary ? 'default' : 'secondary'} />
  ) : (
    <Button
      size="sm"
      variant={primary ? 'default' : 'secondary'}
      isDisabled={!ready || a.running || up.uploading}
      isPending={a.start.pending || a.recognize.pending}
      onPress={startAll}
    >
      {(a.start.pending || a.recognize.pending) && <Spinner />}
      {course.counts.points > 0 ? '重新分析' : '开始分析'}
    </Button>
  )

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_400px] items-start gap-5 max-[1200px]:grid-cols-[minmax(0,1fr)_340px]">
      <div className="flex min-w-0 flex-col gap-5">
        <SourceSlots
          sources={sources}
          pending={up.pending}
          papers={papers.data ? paperBySource : undefined}
          selectedId={current?.id}
          onSelect={setSelected}
          onUpload={(files, options) => void up.upload(files, options)}
          busy={a.running || up.uploading}
          onRecognize={(s) => recognize(s, {})}
          onRoleChange={async (s, role) => {
            try {
              const next = await setSourceRole(course.id, s.id, role)
              list.setData((prev) => (prev ?? []).map((x) => (x.id === s.id ? { ...x, ...next } : x)))
            } catch (e) {
              notifyError(e)
            }
          }}
          onDelete={async (s) => {
            try {
              await deleteSource(course.id, s.id)
              list.setData((prev) => (prev ?? []).filter((x) => x.id !== s.id))
              void papers.reload()
              void reloadCourses()
              return true
            } catch (e) {
              notifyError(e)
              return false
            }
          }}
        />
      </div>

      <div className="flex min-w-0 flex-col gap-5">
        <AnalysisCard
          a={a}
          empty={
            <div className="flex items-center gap-3">
              <span className="mr-auto text-sm text-muted-foreground">{!ready ? '先上传一份课程资料' : noAi ? '分析前先接上 AI' : price ?? '还没分析过'}</span>
              {startButton(true)}
            </div>
          }
          footer={(job) =>
            job.status === 'running' || job.status === 'queued' || (job.kind === 'analyze' && lastFailed) ? null : (
              <>
                <span className="mr-auto">{price}</span>
                {job.status === 'done' && course.counts.points > 0 && (
                  <Button size="sm" variant="secondary" onPress={() => navigate(link.points(course.id))}>
                    看考点
                    <ArrowRight className="size-3.5" />
                  </Button>
                )}
                {startButton(!!q?.needsModel || basisChanged)}
              </>
            )
          }
        />
        {current && (
          <SourcePreview key={current.id} courseId={course.id} source={current} busy={a.running || up.uploading}
            refresh={sourceRefresh} onRecognize={recognize} onSaved={refresh} />
        )}
        <InferredCard sources={sources} />
      </div>

      {ask && (
        <RecognizeDialog
          courseId={course.id}
          sources={ask.sources}
          again={ask.again}
          pages={ask.pages}
          thenAnalyze={ask.thenAnalyze ? (q ?? null) : undefined}
          busy={a.running}
          onClose={() => setAsk(null)}
          onStart={(items, thenAnalyze) => a.recognize.run(items, thenAnalyze)}
          onSkipAnalyze={() => {
            setAsk(null)
            void a.start.run()
          }}
        />
      )}
    </div>
  )
}

export default function Sources({ course }: { course: Course }) {
  // 最近一个分析任务只在进页面时取一次；之后由 useAnalysis 跟着新任务走
  const detail = useApi((s) => getCourse(course.id, s), [course.id])
  if (detail.error && !detail.data) return <ErrorState error={detail.error} onRetry={detail.reload} />
  if (!detail.data) return <Loading />
  return <SourcesBody course={course} initialJob={detail.data.latestJob} />
}
