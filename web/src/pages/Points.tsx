/**
 * 课程 · 考点：看分析出来的考点（按分层），点开看往年题，抽屉底部「去上这节课」「练这类题」。
 * 默认只读；修正（改名、改分层、标为不考、合并、挪题）和撤销收进「整理考点」模式（0 基础的人不用判断考点分得对不对）。
 * 「开始复习」进课堂（课程表里该上的那节课）。
 */
import { useEffect, useMemo, useState } from 'react'
import { useAction, useApi, useJobEvents } from '../api/hooks'
import { addOverrides, deleteOverride, getCourse, getPoints, getSyllabusBrief, lessonForPoint, listOverrides, listPapers, listQuestions, listSources } from '../api/index'
import { reloadCourses } from '../api/store'
import { JOB_TERMINAL, type Course, type Override, type PointsPayload, type QuestionRef, type Tier } from '../api/types'
import { publicMark } from '../components/public-courses/api'
import MergeModal from '../components/points/MergeModal'
import OverrideLog from '../components/points/OverrideLog'
import PointDrawer, { type DrawerSubject } from '../components/points/PointDrawer'
import PointTable from '../components/points/PointTable'
import {
  TIERS,
  describe,
  manualTierRows,
  rememberDescriptions,
  rememberNames,
  sortPapers,
  tierLabel,
} from '../components/points/format'
import { usesMaterialBasis } from '../components/course/progress'
import { Button } from '../components/ui/button'
import { Spinner } from '../components/ui/spinner'
import { Empty, ErrorState, Loading } from '../components/ui/states'
import { Tabs, TabsList, TabsTrigger } from '../components/ui/tabs'
import { ActionBar } from '../components/ui/widgets'
import { link, navigate } from '../lib/router'

type Filter = 'all' | Tier

/** 抽屉里列「未归类的题」时 open 的值 */
const UNASSIGNED = '__unassigned__'

/** 最近一次修正（ActionBar 左边显示，可以撤销） */
interface LastChange {
  text: string
  seqs: number[]
}

/** 还没有考点时，引导上传资料或查看分析进度。 */
function NoPoints({ course, onAnalyzed }: { course: Course; onAnalyzed: () => void }) {
  const sources = useApi((s) => listSources(course.id, s), [course.id])
  const detail = useApi((s) => getCourse(course.id, s), [course.id])
  const latest = detail.data?.latestJob ?? null
  const watchId = latest && !JOB_TERMINAL.includes(latest.status) ? latest.id : course.activeJobId
  const ev = useJobEvents(watchId, {
    onDone: () => {
      onAnalyzed()
      void detail.reload()
      void reloadCourses()
    },
  })

  if (sources.error || detail.error)
    return (
      <ErrorState
        error={sources.error ?? detail.error}
        onRetry={() => {
          void sources.reload()
          void detail.reload()
        }}
      />
    )
  if (!sources.data || !detail.data) return <Loading />

  const job = ev.job ?? latest
  const goSources = () => navigate(link.sources(course.id))
  if (job && !JOB_TERMINAL.includes(job.status))
    return (
      <Empty title="正在分析" action={<Button variant="secondary" onPress={goSources}>看分析进度</Button>}>
        <span className="tabular-nums">
          {job.progress.done} / {job.progress.total}
        </span>
      </Empty>
    )
  if (!sources.data.length)
    return <Empty title="还没有课程资料" action={<Button onPress={goSources}>去上传资料</Button>} />
  return <Empty title={job?.status === 'failed' ? '上次分析没跑完' : '还没分析'} action={<Button onPress={goSources}>去资料页分析</Button>} />
}

export default function Points({ course }: { course: Course }) {
  const pts = useApi((s) => getPoints(course.id, s), [course.id])
  const papers = useApi((s) => listPapers(course.id, s), [course.id])
  const ovs = useApi((s) => listOverrides(course.id, s), [course.id])
  // 课程表摘要：抽屉里「去上这节课（第 n 课）」
  const syl = useApi((s) => getSyllabusBrief(course.id, s), [course.id])

  const [filter, setFilter] = useState<Filter>('all')
  const [organize, setOrganize] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [editing, setEditing] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [mergeOpen, setMergeOpen] = useState(false)
  const [last, setLast] = useState<LastChange | null>(null)
  const [undoing, setUndoing] = useState<number | null>(null)
  const materials = usesMaterialBasis(course)
  const sources = useApi((s) => listSources(course.id, s), [course.id], { enabled: !!open })
  const fileNames = useMemo(() => new Map(sources.data?.map((s) => [s.id, s.fileName])), [sources.data])

  const showUnassigned = open === UNASSIGNED
  const unassigned = useApi((s) => listQuestions(course.id, undefined, s), [course.id], { enabled: showUnassigned })

  // 分析在后台重跑时（资料页启动的），跑完刷新
  useJobEvents(pts.data && pts.data.points.length > 0 ? course.activeJobId : null, {
    onDone: () => {
      void pts.reload()
      void papers.reload()
      void reloadCourses()
    },
  })

  const data = pts.data
  useEffect(() => {
    if (data) rememberNames(course.id, data.points)
  }, [course.id, data])

  const sortedPapers = useMemo(() => (papers.data ? sortPapers(papers.data) : undefined), [papers.data])
  const byId = useMemo(() => new Map((data?.points ?? []).map((p) => [p.id, p])), [data])

  const afterChange = (payload: PointsPayload) => {
    pts.setData(payload)
    const ids = new Set(payload.points.map((p) => p.id))
    // 并掉的考点：取消选中；抽屉开着它就关掉
    setSelected((prev) => ([...prev].every((id) => ids.has(id)) ? prev : new Set([...prev].filter((id) => ids.has(id)))))
    setOpen((cur) => (cur && cur !== UNASSIGNED && !ids.has(cur) ? null : cur))
    void ovs.reload()
    if (showUnassigned) void unassigned.reload()
  }

  /** 修正失败（错误已提示）：多半是页面上的数据旧了，取一次最新的 */
  const refresh = async () => {
    try {
      afterChange(await getPoints(course.id))
    } catch {
      /* 取不到就保持现状 */
    }
  }

  const submit = useAction((ops: Override[]) => addOverrides(course.id, ops))
  const remove = useAction(async (seqs: number[]) => {
    let payload: PointsPayload | undefined
    // 后提交的先撤
    for (const seq of [...seqs].sort((a, b) => b - a)) payload = await deleteOverride(course.id, seq)
    return payload!
  })
  const busy = submit.pending || remove.pending

  async function apply(ops: Override[]): Promise<boolean> {
    if (busy || ops.length === 0) return false
    const before = data?.points ?? []
    const texts = ops.map((op) => describe(op, { points: before, courseId: course.id, before: true }))
    const r = await submit.run(ops)
    if (!r) {
      await refresh()
      return false
    }
    const { seqs, ...payload } = r
    rememberDescriptions(course.id, seqs, texts)
    afterChange(payload)
    // 合并会改课程的考点数
    if (ops.some((op) => op.op === 'merge')) void reloadCourses()
    setLast({ text: texts.join('；'), seqs })
    return true
  }

  async function undo(seqs: number[], text?: string) {
    if (busy || seqs.length === 0) return
    setUndoing(seqs.length === 1 ? seqs[0] : null)
    const payload = await remove.run(seqs)
    setUndoing(null)
    if (!payload) {
      await refresh()
      return
    }
    afterChange(payload)
    void reloadCourses()
    setLast(text ? { text, seqs: [] } : null)
  }

  if (pts.error) return <ErrorState error={pts.error} onRetry={pts.reload} />
  if (!data) return <Loading />
  if (data.points.length === 0) return <NoPoints course={course} onAnalyzed={() => void pts.reload()} />

  const counts = Object.fromEntries(TIERS.map((t) => [t, data.points.filter((p) => p.tier === t).length])) as Record<Tier, number>
  const tabs: Filter[] = ['all', ...TIERS.filter((t) => counts[t] > 0 || t === filter)]
  const rows = filter === 'all' ? data.points : data.points.filter((p) => p.tier === filter)
  const selectedPoints = data.points.filter((p) => selected.has(p.id))
  const mustShare = data.coverage.totalScore
    ? Math.round((data.points.filter((p) => p.tier === 'must').reduce((a, p) => a + p.stats.totalScore, 0) / data.coverage.totalScore) * 100)
    : 0

  let subject: DrawerSubject | null = null
  if (open === UNASSIGNED) {
    const qs: QuestionRef[] | undefined = unassigned.data
      ?.filter((q) => !q.pointId)
      .map((q) => ({
        id: q.id,
        paperId: q.paperId,
        year: q.year ?? undefined,
        code: q.code ?? undefined,
        section: q.section,
        no: q.no,
        score: q.score,
        response: q.response,
        displayType: q.displayType,
        stem: q.stem,
        options: q.options,
      }))
    subject = { kind: 'unassigned', questions: qs, error: unassigned.error, onRetry: unassigned.reload }
  } else if (open) {
    const p = byId.get(open)
    if (p) subject = { kind: 'point', point: p }
  }
  const manualRows = open ? manualTierRows(ovs.data, open) : []

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        {!materials && counts.must > 0 && data.coverage.totalScore > 0 ? (
          <p className="text-[17px] tracking-[-0.01em]">
            必考 <b className="font-semibold tabular-nums">{counts.must}</b> 个<span className="text-muted-foreground">（往年 <span className="tabular-nums">{mustShare}%</span> 的分都在这里）</span>
          </p>
        ) : (
          <p className="text-[17px]">共 {data.points.length} 个{materials ? '知识点' : '考点'}</p>
        )}
        <span className="text-sm text-muted-foreground tabular-nums">
          {materials ? publicMark(course)?.note || '没有往年卷，按资料估计' : `${course.counts.papers} 套卷 · ${data.questionsTotal} 题`}
        </span>
        {data.unassignedQuestions > 0 && (
          <Button size="sm" variant="ghost" className="self-center px-2 text-sm tabular-nums" onPress={() => setOpen(UNASSIGNED)}>
            {`${data.unassignedQuestions} 题没归到考点`}
          </Button>
        )}
      </div>
      {materials && course.materialsSparse && (
        <p className="mb-4 text-sm text-muted-foreground">资料偏少，分得会比较粗，补一份课件或划重点会更准。</p>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Tabs selectedKey={filter} onSelectionChange={(k) => setFilter(String(k) as Filter)} className="w-fit">
          <TabsList aria-label="按必考、重点筛选">
            {tabs.map((f) => (
              <TabsTrigger key={f} id={f}>
                {f === 'all' ? '全部' : tierLabel(f, materials)}
                <span className="ml-1 text-muted-foreground tabular-nums">{f === 'all' ? data.points.length : counts[f]}</span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="ml-auto flex items-center gap-2">
          {organize && (data.overrides > 0 || (ovs.data?.length ?? 0) > 0) && (
            <OverrideLog
              courseId={course.id}
              count={data.overrides}
              rows={ovs.data}
              error={ovs.error}
              onRetry={ovs.reload}
              points={data.points}
              pending={busy}
              undoing={undoing}
              onUndo={(seq) => void undo([seq], '已撤销')}
            />
          )}
          <Button
            size="sm"
            variant={organize ? 'default' : 'ghost'}
            className={organize ? undefined : 'text-muted-foreground'}
            onPress={() => {
              setOrganize((v) => !v)
              setSelected(new Set())
              setEditing(null)
              setLast(null)
            }}
          >
            {organize ? '整理完了' : '整理考点'}
          </Button>
        </div>
      </div>

      <PointTable
        rows={rows}
        papers={sortedPapers}
        materials={materials}
        organize={organize}
        selected={selected}
        onSelectedChange={setSelected}
        editing={editing}
        onEdit={setEditing}
        onRename={(pointId, name) => void apply([{ op: 'rename', pointId, name }])}
        onOpen={setOpen}
        emptyText={filter === 'all' ? '没有考点' : `没有${tierLabel(filter, materials)}的考点`}
      />

      <ActionBar>
        <div className="mr-auto flex min-w-0 items-center gap-2 text-sm">
          {organize && selectedPoints.length > 0 ? (
            <>
              <span className="mr-1 text-muted-foreground">
                已选 <b className="font-semibold text-foreground tabular-nums">{selectedPoints.length}</b> 个
              </span>
              <Button size="sm" variant="secondary" isDisabled={selectedPoints.length < 2 || busy} onPress={() => setMergeOpen(true)}>
                合并…
              </Button>
              <Button
                size="sm"
                variant="secondary"
                isDisabled={busy || selectedPoints.every((p) => p.tier === 'none')}
                onPress={async () => {
                  const ok = await apply(selectedPoints.filter((p) => p.tier !== 'none').map((p) => ({ op: 'exclude', pointId: p.id })))
                  if (ok) setSelected(new Set())
                }}
              >
                标为不考
              </Button>
              <Button size="sm" variant="ghost" onPress={() => setSelected(new Set())}>
                取消选择
              </Button>
            </>
          ) : organize && last ? (
            <>
              <span className="min-w-0 truncate text-muted-foreground" title={last.text}>
                {last.text}
              </span>
              {last.seqs.length > 0 && (
                <Button size="sm" variant="ghost" className="flex-none" isPending={remove.pending} isDisabled={submit.pending} onPress={() => void undo(last.seqs, '已撤销')}>
                  {remove.pending && <Spinner aria-hidden />}
                  撤销
                </Button>
              )}
            </>
          ) : organize ? (
            <span className="text-muted-foreground">勾选几个考点可以合并；点开一个考点可以改名、改必考</span>
          ) : (
            <span className="text-muted-foreground">考点分得不对，以后可以点「整理考点」再改</span>
          )}
        </div>
        <Button className="flex-none" onPress={() => navigate(link.lesson(course.id))}>
          开始复习
        </Button>
      </ActionBar>

      <PointDrawer
        subject={subject}
        points={data.points}
        papers={sortedPapers}
        materials={materials}
        fileNames={fileNames}
        manualTier={manualRows.length > 0}
        pending={busy}
        organize={organize}
        lesson={(pid) => {
          if (!syl.data?.exists) return null
          const l = lessonForPoint(syl.data, pid)
          return l ? { href: link.lesson(course.id, { l: l.id }), label: `去上这节课（第 ${l.no} 课）` } : null
        }}
        onPractice={(pid) => navigate(link.learn(course.id, { point: pid, mode: 'practice' }))}
        onClose={() => setOpen(null)}
        onRename={(pointId, name) => void apply([{ op: 'rename', pointId, name }])}
        onSetTier={(pointId, tier) => void apply([{ op: 'set_tier', pointId, tier }])}
        onExclude={(pointId) => apply([{ op: 'exclude', pointId }])}
        onRestoreTier={(pointId) => {
          const n = byId.get(pointId)?.name
          return undo(
            manualTierRows(ovs.data, pointId).map((r) => r.seq),
            `${n ? `「${n}」` : '已'}恢复${materials ? '按资料分层' : '按往年考的次数'}`,
          )
        }}
        onMergeInto={async (pointId, into) => {
          if (await apply([{ op: 'merge', from: [pointId], into }])) setOpen(into)
        }}
        onMove={(questionId, toPointId) => apply([{ op: 'move_question', questionId, toPointId }])}
      />

      <MergeModal
        points={selectedPoints}
        materials={materials}
        isOpen={mergeOpen}
        pending={submit.pending}
        onClose={() => setMergeOpen(false)}
        onMerge={async (from, into) => {
          if (await apply([{ op: 'merge', from, into }])) {
            setMergeOpen(false)
            setSelected(new Set())
          }
        }}
      />
    </div>
  )
}
