/**
 * 建课：上传课程资料 → 课程名、考试日期和基础 → 开始分析（旁边报价和大概时长）
 * → 分析进度 → 完成跳到考点页。
 * - 先放文件也行：第一次上传时才真正建课，课程名空着就先用文件名猜，读出卷头后换成卷子上的课程名
 * - 照片上传完直接弹识别报价；点「开始分析」时还有没识别的照片 / 扫描页，先识别再分析，一步走完
 * - 建好的课记在地址里（#/new?course=<id>），刷新后接着做；不想要了可以「不建了」删掉
 * - #/new?from=pack：从课程包导入（components/PackImport）
 */
import { ArrowRight } from '@gravity-ui/icons'
import { type CalendarDate, parseDate } from '@internationalized/date'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  type Base,
  type Course,
  createCourse,
  deleteCourse,
  deleteSource,
  getCourse,
  type Job,
  listSources,
  setSourceRole,
  type Source,
  type SourceRole,
  updateCourse,
} from '../api'
import { getAnalyzeQuote } from '../api/analyze'
import { useAction, useApi } from '../api/hooks'
import { useModelStatus } from '../api/modelStore'
import { reloadCourses } from '../api/store'
import { notifyError } from '../lib/notify'
import { link, navigate, setQuery, useRoute } from '../lib/router'
import { AlertDialog, AlertDialogCancel, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '../components/ui/alert-dialog'
import { Badge } from '../components/ui/badge'
import { Button } from '../components/ui/button'
import { Spinner } from '../components/ui/spinner'
import { ConnectAiButton } from '../components/ui/ConnectAi'
import { Empty, ErrorState, Loading } from '../components/ui/states'
import { ActionBar, PageHeader } from '../components/ui/widgets'
import AnalysisCard from '../components/course/AnalysisCard'
import CourseInfoCard, { type CourseFormErrors, type CourseFormValue } from '../components/course/CourseInfoCard'
import InferredCard from '../components/course/InferredCard'
import { courseNameFromFile, courseNameFromSources, etaText, isUsableSource, needsRecognition, yuanText } from '../components/course/labels'
import RecognizeDialog from '../components/course/RecognizeDialog'
import SourcePreview from '../components/course/SourcePreview'
import SourceSlots from '../components/course/SourceSlots'
import { useAnalysis } from '../components/course/useAnalysis'
import { useSourceUpload } from '../components/course/useUpload'
import type { RecognizeRequest } from '../components/course/VisionActions'
import PackImport from '../components/PackImport'
import { FromPublic, PUBLIC_HREF } from '../components/public-courses/PublicCourses'

const STEPS = ['资料', '确认考点', '开始复习']
const PACK_HREF = `${link.newCourse()}?from=pack`
/** 课程名一个都猜不出来时先这么叫，读出卷头或学生填了再换 */
const UNNAMED = '未命名课程'

function Steps() {
  return (
    <ol className="flex items-center gap-2 text-sm text-muted-foreground">
      {STEPS.map((s, i) => (
        <li key={s} className="flex items-center gap-2">
          {i > 0 && <span className="h-px w-6 bg-border" />}
          <Badge variant={i === 0 ? 'default' : 'secondary'}>
            {i + 1} {s}
          </Badge>
        </li>
      ))}
    </ol>
  )
}

function formFrom(course?: Course): CourseFormValue {
  let date: CalendarDate | null = null
  if (course?.examAt) {
    try {
      date = parseDate(course.examAt.slice(0, 10))
    } catch {
      date = null
    }
  }
  const name = course?.name && course.name !== UNNAMED ? course.name : ''
  return { name, date, unknown: !course?.examAt, base: course?.base ?? 'zero' }
}

const examAtOf = (f: CourseFormValue) => (f.unknown || !f.date ? null : f.date.toString())

/** 识别报价弹窗要的东西 */
type RecognizeAsk = { sources: Source[]; thenAnalyze: boolean } & RecognizeRequest

/* ============================== 建课 ============================== */

function Builder({ initial, initialJob, onCreated }: { initial?: Course; initialJob?: Job | null; onCreated?: (id: string) => void }) {
  const [courseId, setCourseId] = useState<string | undefined>(initial?.id)
  const [form, setForm] = useState<CourseFormValue>(() => formFrom(initial))
  const [saved, setSaved] = useState<{ name: string }>({ name: initial?.name ?? '' })
  // 课程名是学生自己填的（填了就不再用卷子上的名字覆盖）
  const [nameTyped, setNameTyped] = useState(() => !!initial && initial.name !== UNNAMED)
  const [errors, setErrors] = useState<CourseFormErrors>({})
  const [selected, setSelected] = useState<string>()
  const [sourceRefresh, setSourceRefresh] = useState(0)
  const [ask, setAsk] = useState<RecognizeAsk | null>(null)
  const [dropAsk, setDropAsk] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const creating = useRef<Promise<string | undefined> | null>(null)
  const lastFiles = useRef<File[]>([])

  const list = useApi((s) => listSources(courseId!, s), [courseId], { enabled: !!courseId })
  const sources: Source[] = useMemo(() => (courseId ? (list.data ?? []) : []), [courseId, list.data])
  // 资料变了（份数、页数、识别进度）就重新报价
  const quoteKey = sources.map((s) => `${s.id}:${s.role}:${s.pageCount}:${s.visionPages}:${s.visionRecognized ?? 0}`).join(',')
  const quote = useApi((s) => getAnalyzeQuote(courseId!, s), [courseId, quoteKey, list.data], { enabled: !!courseId && sources.some(isUsableSource) })

  const typedRef = useRef(nameTyped)
  useLayoutEffect(() => {
    typedRef.current = nameTyped
  })
  const save = useAction((patch: Parameters<typeof updateCourse>[1]) => updateCourse(courseId!, patch), {
    onSuccess: (c) => {
      setSaved({ name: c.name })
      // 卷子上读到的名字存好了：学生还没自己填，就把它填进输入框
      if (!typedRef.current && c.name !== UNNAMED) setForm((f) => (f.name === c.name ? f : { ...f, name: c.name }))
      void reloadCourses()
    },
  })

  const a = useAnalysis(
    courseId,
    initialJob,
    (job, live) => {
      if (!live) return
      void reloadCourses()
      if (job.kind === 'vision') {
        void list.reload()
        setSourceRefresh((n) => n + 1)
      } else if (job.status === 'done' && courseId) navigate(link.points(courseId))
    },
    // 识别每做完一页：页列表、资料行（「识别这 n 页」）跟着变
    (job, live) => {
      if (!live || job.kind !== 'vision') return
      void list.reload()
      setSourceRefresh((n) => n + 1)
    },
  )

  // 卷子上读到课程名、学生又没自己填：换成卷子上的名字
  const headerName = courseNameFromSources(sources)
  useEffect(() => {
    if (!courseId || nameTyped || !headerName || headerName === saved.name) return
    void save.run({ name: headerName })
    // save.run 是稳定的；只在读到新名字时跑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [courseId, nameTyped, headerName, saved.name])

  /** 第一次放文件时建课：名字空着就用文件名猜，猜不出先叫「未命名课程」 */
  const ensureCourse = (): Promise<string | undefined> | string | undefined => {
    if (courseId) return courseId
    if (creating.current) return creating.current
    const guess = lastFiles.current.map((f) => courseNameFromFile(f.name)).find(Boolean)
    const name = form.name.trim() || guess || UNNAMED
    if (!form.name.trim() && guess) setForm((f) => ({ ...f, name: guess }))
    const body = { name, examAt: examAtOf(form), base: form.base }
    creating.current = createCourse(body).then(
      (c) => {
        setCourseId(c.id)
        setSaved({ name: c.name })
        onCreated?.(c.id)
        void reloadCourses()
        return c.id
      },
      (e: unknown) => {
        creating.current = null
        notifyError(e)
        return undefined
      },
    )
    return creating.current
  }

  const up = useSourceUpload(ensureCourse, (added) => {
    void list.reload()
    void reloadCourses()
    if (added[0]) setSelected(added[0].id)
    // 照片上传完直接问要不要识别
    const photos = added.filter((s) => s.kind === 'image' && !s.duplicate && s.visionPages > 0)
    if (photos.length) setAsk({ sources: photos, thenAnalyze: false })
  })

  const change = (patch: Partial<CourseFormValue>) => {
    const next = { ...form, ...patch }
    setForm(next)
    if (patch.name !== undefined) {
      setNameTyped(!!patch.name.trim())
      if (errors.name && patch.name.trim()) setErrors((e) => ({ ...e, name: undefined }))
    }
    if (!courseId) return
    // 建好课以后：日期、基础改了直接保存；名字等失焦再存
    if (patch.base !== undefined) void save.run({ base: patch.base as Base })
    if (patch.unknown !== undefined || patch.date !== undefined) {
      if (next.unknown || next.date) void save.run({ examAt: examAtOf(next) })
    }
  }

  const saveName = () => {
    const name = form.name.trim()
    if (!courseId) return
    if (!name) {
      // 名字清空了：有卷子上的名字就换回它，否则提示填一下
      if (headerName) {
        setNameTyped(false)
        setForm((f) => ({ ...f, name: headerName }))
        return
      }
      setErrors((e) => ({ ...e, name: '填一下课程名' }))
      return
    }
    if (name !== saved.name) void save.run({ name })
  }

  const upload = (files: File[], options?: Parameters<typeof up.upload>[1]) => {
    lastFiles.current = files
    void up.upload(files, options)
  }

  const usable = sources.filter(isUsableSource)
  const ready = usable.length > 0
  const pageCount = sources.reduce((n, s) => n + s.pageCount, 0)
  const current = sources.find((s) => s.id === selected) ?? sources[0]
  const unreadPhotos = sources.filter(needsRecognition)
  const lastFailed = a.last?.kind === 'analyze' && (a.last.status === 'failed' || a.last.status === 'canceled') ? a.last : null
  const nameHint = courseId && !form.name.trim() && !errors.name ? '可以填一个好认的课程名' : undefined
  // 没接上 AI：底栏主按钮直接是「先接上 AI」（接好回到这一页），不再点了「开始分析」才弹一条提示（审查 1-1）
  const noAi = useModelStatus().ready === false && !a.running

  /** 「开始分析」：有没识别的照片 / 扫描页就先弹识别报价，识别完接着分析 */
  const startAll = () => {
    if (lastFailed) return void a.resume.run(lastFailed.id)
    if (unreadPhotos.length) setAsk({ sources: unreadPhotos, thenAnalyze: true })
    else void a.start.run()
  }

  const recognize = (s: Source, req: RecognizeRequest) => setAsk({ sources: [s], thenAnalyze: false, ...req })

  return (
    <div className="mx-auto max-w-[1180px]">
      <PageHeader title="新建课程">
        <Steps />
      </PageHeader>

      <div className="grid grid-cols-[minmax(0,1fr)_400px] items-start gap-5 max-[1200px]:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-5">
          {courseId && list.error && !list.data ? (
            <ErrorState error={list.error} onRetry={list.reload} />
          ) : courseId && !list.data ? (
            <Loading />
          ) : (
            <SourceSlots
              sources={sources}
              pending={up.pending}
              selectedId={current?.id}
              onSelect={setSelected}
              onUpload={upload}
              busy={a.running || up.uploading}
              onRecognize={(s) => recognize(s, {})}
              onRoleChange={async (s: Source, role: SourceRole) => {
                try {
                  const next = await setSourceRole(courseId!, s.id, role)
                  list.setData((prev) => (prev ?? []).map((x) => (x.id === s.id ? { ...x, ...next } : x)))
                } catch (e) {
                  notifyError(e)
                }
              }}
              onDelete={async (s) => {
                try {
                  await deleteSource(courseId!, s.id)
                  list.setData((prev) => (prev ?? []).filter((x) => x.id !== s.id))
                  void reloadCourses()
                  return true
                } catch (e) {
                  notifyError(e)
                  return false
                }
              }}
            />
          )}
          <CourseInfoCard value={form} errors={errors} onChange={change} onNameBlur={saveName} nameRef={nameRef} nameHint={nameHint} />
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          <AnalysisCard
            a={a}
            resumeHere={false}
            empty={sources.length === 0 && !up.uploading ? <WhatYouGet /> : undefined}
            footer={(job) =>
              job.kind === 'analyze' && job.status === 'done' && courseId ? (
                <Button size="sm" onPress={() => navigate(link.points(courseId))}>
                  确认考点
                  <ArrowRight className="size-3.5" />
                </Button>
              ) : null
            }
          />
          <InferredCard sources={sources} />
          {courseId && current && (
            <SourcePreview key={current.id} courseId={courseId} source={current} busy={a.running || up.uploading}
              refresh={sourceRefresh} onRecognize={recognize} onSaved={() => void list.reload()} />
          )}
        </div>
      </div>

      <ActionBar>
        <div className="mr-auto min-w-0 text-sm text-muted-foreground tabular-nums">
          {!ready ? (
            sources.length ? '还没有能读的资料' : '先上传一份课程资料'
          ) : (
            <>
              <b className="font-semibold text-foreground">{usable.length}</b> 份资料 · <b className="font-semibold text-foreground">{pageCount}</b> 页
              {noAi ? (
                <span> · 分析前先接上 AI</span>
              ) : (
                !a.running && !lastFailed && quote.data?.needsModel && (
                  <span>
                    {' '}· 分析{yuanText(quote.data.expectedYuan)}，{etaText(quote.data.seconds)}
                    {unreadPhotos.length > 0 && '（不含识别）'}
                  </span>
                )
              )}
            </>
          )}
        </div>
        {courseId && !a.running && (
          <Button variant="ghost" className="text-muted-foreground" onPress={() => setDropAsk(true)}>
            不建了
          </Button>
        )}
        {!courseId && (
          <Button variant="secondary" onPress={() => navigate(PACK_HREF)}>
            导入同学的课程包
          </Button>
        )}
        {!courseId && (
          <Button variant="secondary" onPress={() => navigate(PUBLIC_HREF)}>
            从公共课开始
          </Button>
        )}
        {noAi ? (
          <ConnectAiButton size="default" />
        ) : (
          <Button
            isDisabled={!courseId || !ready || a.running || up.uploading}
            isPending={a.start.pending || a.resume.pending || a.recognize.pending}
            onPress={startAll}
          >
            {(a.start.pending || a.resume.pending || a.recognize.pending) && <Spinner />}
            {a.running ? (a.run?.kind === 'vision' ? '识别中…' : '分析中…') : lastFailed ? '接着分析' : a.last?.kind === 'analyze' && a.last.status === 'done' ? '重新分析' : '开始分析'}
          </Button>
        )}
      </ActionBar>

      {ask && courseId && (
        <RecognizeDialog
          courseId={courseId}
          sources={ask.sources}
          again={ask.again}
          pages={ask.pages}
          thenAnalyze={ask.thenAnalyze ? (quote.data ?? null) : undefined}
          busy={a.running}
          onClose={() => setAsk(null)}
          onStart={(items, thenAnalyze) => a.recognize.run(items, thenAnalyze)}
          onSkipAnalyze={() => {
            setAsk(null)
            void a.start.run()
          }}
        />
      )}
      {courseId && <DropDraft open={dropAsk} courseId={courseId} name={saved.name || UNNAMED} onClose={() => setDropAsk(false)} />}
    </div>
  )
}

/** 「不建了」：删掉这门刚建的课（2-11：放弃的课不留在侧栏） */
function DropDraft({ open, courseId, name, onClose }: { open: boolean; courseId: string; name: string; onClose: () => void }) {
  const drop = useAction(() => deleteCourse(courseId), {
    onSuccess: () => {
      void reloadCourses()
      navigate(link.home())
    },
  })
  return (
    <AlertDialog isKeyboardDismissDisabled isOpen={open} onOpenChange={(o) => !o && !drop.pending && onClose()} className="data-[size=default]:sm:max-w-[420px]">
      <AlertDialogHeader>
        <AlertDialogTitle className="break-all">不建「{name}」了？</AlertDialogTitle>
        <AlertDialogDescription>传上来的资料会一起删掉，侧栏里也不再显示。</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel isDisabled={drop.pending}>取消</AlertDialogCancel>
        <Button isPending={drop.pending} onPress={() => void drop.run()}>
          {drop.pending && <Spinner />}
          删掉这门课
        </Button>
      </AlertDialogFooter>
    </AlertDialog>
  )
}

/** #/new?course=<id>：接着做一门已经建好的课 */
function Draft({ id }: { id: string }) {
  const { data, error, reload } = useApi((s) => getCourse(id, s), [id])
  if (error) {
    if (error.status === 404)
      return (
        <Empty
          title="这门课不存在"
          action={
            <Button variant="secondary" onPress={() => setQuery({ course: null })}>
              重新建课
            </Button>
          }
        />
      )
    return <ErrorState error={error} onRetry={reload} />
  }
  if (!data) return <Loading />
  return <Builder initial={data.course} initialJob={data.latestJob} />
}

function FromPack() {
  return (
    <div className="mx-auto max-w-[1180px]">
      <PageHeader title="导入同学的课程包">
        <Button variant="secondary" onPress={() => navigate(link.newCourse())}>
          自己建课
        </Button>
      </PageHeader>
      <div className="max-w-[760px]">
        <PackImport
          onImported={(courseId) => {
            void reloadCourses()
            navigate(link.points(courseId))
          }}
        />
      </div>
    </div>
  )
}

export default function NewCourse() {
  const { query } = useRoute()
  const draftId = query.course || undefined
  // 本页刚建的课：地址换成 ?course=<id> 时不重新挂载（上传还在进行）；离开它（例如侧栏点「新建课程」）就换一张空表
  const [own, setOwn] = useState<{ id?: string; gen: number }>({ gen: 0 })
  const [prevDraft, setPrevDraft] = useState(draftId)
  if (prevDraft !== draftId) {
    setPrevDraft(draftId)
    if (draftId !== own.id) setOwn({ gen: own.gen + 1 })
  }

  if (query.from === 'pack') return <FromPack />
  if (query.from === 'public') return <FromPublic />
  if (draftId && draftId !== own.id) return <Draft key={draftId} id={draftId} />
  return (
    <Builder
      key={`new${own.gen}`}
      onCreated={(id) => {
        // 先记下「这是本页建的课」再改地址，免得地址先变、把表单当成别的课重新挂载
        flushSync(() => setOwn((o) => ({ ...o, id })))
        setQuery({ course: id })
      }}
    />
  )
}

/** 还没放资料时右栏的说明（不然右栏整列空着）：分析完会得到什么 */
function WhatYouGet() {
  const rows: [string, string][] = [
    ['考点', '哪些必考、哪些了解就行'],
    ['课程表', '按章节一节一节讲'],
    ['练习', '做错的进错题本，隔几天再练'],
  ]
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">放进资料、开始分析，分析完会得到：</p>
      <dl className="flex flex-col">
        {rows.map(([k, v]) => (
          <div key={k} className="flex gap-3 border-b border-border py-2 text-sm last:border-b-0">
            <dt className="w-[52px] flex-none font-medium">{k}</dt>
            <dd className="min-w-0 text-muted-foreground">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
