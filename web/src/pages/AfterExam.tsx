/**
 * 考后回忆（课程页 #/c/<id>/afterexam，M2-H）：
 * 左边列出考点（必考、重点在前），每个点「考了 / 没考 / 记不清」，点了就自动保存；下面「还考了什么」可以补几句话、拍一张记下的题，
 * 用便宜模型对到考点上，对不上的列成新考点。右边边点边算命中率、估分（可选）、「记好了」；
 * 下面是补考：估分在及格线以下时「转成补考复习」是主按钮；转了以后写补考日期，能改、能不转。再下面是以前的回忆（含课程包里往届的）。
 */
import { useRef, useState } from 'react'
import {
  type AfterExamView, type RecallMark, getAfterExam, reloadAfterExam, saveRecall, startMakeup, stopMakeup, type RecallPatch,
} from '../api/afterexam'
import { useApi } from '../api/hooks'
import { reloadCourses } from '../api/store'
import type { Course } from '../api/types'
import MakeupCard, { MakeupDialog } from '../components/afterexam/MakeupCard'
import MarkList from '../components/afterexam/MarkList'
import NotesCard from '../components/afterexam/NotesCard'
import RateCard from '../components/afterexam/RateCard'
import { liveRate } from '../components/afterexam/rate'
import { usesMaterialBasis } from '../components/course/progress'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '../components/ui/card'
import { Empty, ErrorState, Loading } from '../components/ui/states'
import { notify, notifyError } from '../lib/notify'
import { link, navigate } from '../lib/router'

function History({ view }: { view: AfterExamView }) {
  if (view.history.length === 0) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={3} className="text-base">以前的回忆</CardTitle>
      </CardHeader>
      <CardContent className="gap-0">
        {view.history.map((h) => (
          <div key={h.id} className="border-b border-border py-2 last:border-b-0">
            <div className="flex items-baseline gap-2 text-sm">
              <span className="min-w-0 flex-1">{h.title.replace(' · 考后回忆', '')}</span>
              {h.origin === 'pack' && <span className="flex-none text-xs text-muted-foreground">课程包</span>}
            </div>
            <div className="mt-0.5 text-xs text-muted-foreground">{h.rateText || '没有记具体考点'}</div>
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

function Body({ course, view, setView }: { course: Course; view: AfterExamView; setView: (v: AfterExamView) => void }) {
  const recall = view.recall
  const [marks, setMarks] = useState<Record<string, RecallMark>>(() => ({ ...(recall?.marks ?? {}) }))
  const [pending, setPending] = useState<'status' | 'makeup' | null>(null)
  const [dialog, setDialog] = useState(false)
  const seq = useRef(0)
  // 服务器改了标记（补充文字对上的、加进考点的）：跟着换。自己点的保存回来时和页面上的一样，不会来回跳
  const serverMarks = JSON.stringify(recall?.marks ?? {})
  const [synced, setSynced] = useState(serverMarks)
  if (synced !== serverMarks) {
    setSynced(serverMarks)
    setMarks(JSON.parse(serverMarks) as Record<string, RecallMark>)
  }

  const save = async (patch: RecallPatch) => {
    const n = ++seq.current
    try {
      const v = await saveRecall(course.id, patch)
      // 只认最后一次保存的结果（点得快时前面的响应可能后到）
      if (n === seq.current) setView(v)
      return v
    } catch (e) {
      notifyError(e)
      return undefined
    }
  }

  const mark = (pid: string, m: RecallMark | null) => {
    setMarks((cur) => {
      const next = { ...cur }
      if (m) next[pid] = m
      else delete next[pid]
      return next
    })
    void save({ marks: { [pid]: m } })
  }

  const restMiss = () => {
    const patch: Record<string, RecallMark> = {}
    for (const p of view.points) if (!marks[p.id] && !recall?.added.includes(p.id)) patch[p.id] = 'miss'
    setMarks((cur) => ({ ...cur, ...patch }))
    void save({ marks: patch })
  }

  const setStatus = async (status: 'done' | 'skipped') => {
    setPending('status')
    const v = await save({ status })
    setPending(null)
    if (!v) return
    void reloadAfterExam()
    notify(status === 'done' ? '记好了' : '以后可以在「⋯」里的「考后回忆」接着记')
  }

  const makeup = async (fn: () => Promise<AfterExamView>, done: string) => {
    setPending('makeup')
    try {
      setView(await fn())
      setDialog(false)
      void reloadCourses()
      void reloadAfterExam()
      notify(done)
    } catch (e) {
      notifyError(e)
    } finally {
      setPending(null)
    }
  }

  // 回忆时新加的考点不在列表里标（它们在「还考了什么」里写着「新加的考点」），也不算预测的
  const added = new Set(recall?.added ?? [])
  const points = view.points.filter((p) => !added.has(p.id))
  const rate = liveRate(points, marks, recall?.items ?? [])
  const addedItems = (recall?.items ?? []).filter((i) => i.status === 'added').length
  const materials = usesMaterialBasis(course) || course.counts.papers === 0
  const low = recall?.score != null && recall.score < view.passLine

  return (
    <div className="grid grid-cols-[minmax(0,1fr)_340px] items-start gap-5">
      <div className="flex min-w-0 flex-col gap-5">
        <MarkList points={points} marks={marks} fromText={new Set(recall?.fromText ?? [])} onMark={mark} onRestMiss={restMiss} materials={materials} />
        <NotesCard courseId={course.id} view={view} marks={marks} onView={setView} onMark={mark} />
      </div>
      <div className="sticky top-0 flex flex-col gap-5">
        <RateCard
          rate={rate}
          materials={materials}
          added={addedItems}
          status={recall?.status ?? null}
          score={recall?.score ?? null}
          totalScore={view.totalScore}
          pending={pending === 'status'}
          onScore={(score) => void save({ score })}
          onDone={() => void setStatus('done')}
          onSkip={() => void setStatus('skipped')}
        />
        <MakeupCard
          makeup={view.makeup}
          low={low}
          passLine={view.passLine}
          pending={pending === 'makeup'}
          onConvert={() => setDialog(true)}
          onEditDate={() => setDialog(true)}
          onUndo={() => void makeup(() => stopMakeup(course.id), '不转了，考试日期改回原来的')}
        />
        <History view={view} />
      </div>
      {dialog && (
        <MakeupDialog
          makeup={view.makeup}
          assumedDays={view.makeup?.assumedDays ?? 28}
          pending={pending === 'makeup'}
          onClose={() => setDialog(false)}
          onSave={(examAt) => void makeup(() => startMakeup(course.id, examAt), view.makeup ? '补考日期改好了' : '转好了，计划已经按补考排')}
        />
      )}
    </div>
  )
}

export default function AfterExam({ course }: { course: Course }) {
  const { data, error, reload, setData } = useApi((s) => getAfterExam(course.id, s), [course.id])
  if (error && !data) return <ErrorState error={error} onRetry={() => void reload()} />
  if (!data) return <Loading />
  if (data.points.length === 0) {
    return (
      <Empty
        title="分析完资料，就能对照考点记"
        action={
          <Button variant="secondary" onPress={() => navigate(link.sources(course.id))}>
            {course.counts.sources > 0 ? '去分析资料' : '去传资料'}
          </Button>
        }
      />
    )
  }
  const t = data.target
  return (
    <div>
      <div className="mb-4 flex items-baseline gap-3">
        <h2 className="text-lg font-semibold">{t.kind === 'makeup' ? '补考' : '期末'}考后回忆</h2>
        <span className="text-sm text-muted-foreground">{t.term}</span>
        {!t.over && <span className="text-sm text-muted-foreground">· 考完再记更准</span>}
      </div>
      <Body course={course} view={data} setView={setData} />
    </div>
  )
}
