/**
 * 课堂：左课程表 256px、中间上课占主位；「老师记得你」「视频」侧栏默认收起，点开才占右边一栏。
 * 外壳给的是整页高度（main 是 flex 列、不滚动），这里 flex-1 + 各栏自己滚动。
 * 路由 #/c/<id>/lesson?l=<lessonId>；没带 l 时进「该上的课」（课程表的 current：没上完的第一节，否则第一节没上的），并写进地址固定下来。
 * 分析资料的最后一步会排好课程表；还在分析时这里等着（每 3 秒看一次，课程列表也跟着重取：分析完、失败了都能看出来）。
 * 示例课的第 1 课（M2-F）还没上过时放录好的回放：没接 AI 时底部是「先接上 AI」；接上了是「自己上这节课」，点了才换成真上课。
 */
import { useEffect, useMemo, useState } from 'react'
import { ApiError } from '../api/client'
import { useApi } from '../api/hooks'
import { reloadModelStatus, useModelStatus } from '../api/modelStore'
import { reloadCourses } from '../api/store'
import {
  type LessonView, generateLessonSyllabus, getCourseMemory, getLessonSyllabus, isLessonNeedKey, setLessonStatus,
} from '../api/lesson'
import type { Course } from '../api/types'
import { LessonRoom, type LessonSide } from '../components/lesson/LessonRoom'
import { ConnectAiButton } from '../components/ui/ConnectAi'
import { SyllabusPanel } from '../components/lesson/SyllabusPanel'
import { SampleReplay } from '../components/sample/SampleReplay'
import { replayLessonId } from '../api/sample'
import { Empty, ErrorState, Loading } from '../components/ui/states'
import { Button } from '../components/ui/button'
import { Spinner } from '../components/ui/spinner'
import { notifyError } from '../lib/notify'
import { link, navigate, setQuery } from '../lib/router'

export default function Lesson({ course, lessonId }: { course: Course; lessonId?: string }) {
  const syl = useApi((s) => getLessonSyllabus(course.id, s), [course.id])
  const memory = useApi((s) => getCourseMemory(course.id, s), [course.id])
  const [keyMissing, setKeyMissing] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [genError, setGenError] = useState<ApiError | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [side, setSide] = useState<LessonSide | null>(null)
  // 接上 AI 的示例课：看完回放点了「自己上这节课」才换成真上课
  const [ownLesson, setOwnLesson] = useState(false)
  const ai = useModelStatus()
  const needKey = keyMissing || ai.ready === false
  const onNeedKey = () => {
    setKeyMissing(true)
    void reloadModelStatus()
  }
  const analyzing = !!course.activeJobId

  const chapters = useMemo(() => syl.data?.syllabus?.chapters ?? [], [syl.data])
  const lessons = useMemo(() => chapters.flatMap((c) => c.lessons), [chapters])
  const found = lessonId ? lessons.find((l) => l.id === lessonId) : undefined
  const selected = found ?? lessons.find((l) => l.id === syl.data?.current?.id) ?? lessons[0]
  const chapter = chapters.find((c) => c.lessons.some((l) => l.id === selected?.id))?.title
  // 示例课的第 1 课还没上过时放录好的回放（M2-F）：没接 AI 只能看回放；接上了也先放回放，点「自己上这节课」才开课。
  // AI 状态还没取到时先等，免得闪一下开课卡片
  const replayHere = !!selected && selected.id === replayLessonId(course) && selected.status === 'todo'
  const replay = replayHere && (needKey || !ownLesson)

  // 没带 ?l=（或带的课已经不在课程表里）：把推算出的课写进地址
  useEffect(() => {
    if (selected && selected.id !== lessonId) setQuery({ l: selected.id }, { replace: true })
  }, [selected, lessonId])

  // 别处正在排课（分析任务的最后一步、别的页面）：每 2 秒看一次；还在分析：每 3 秒
  const { reload: reloadSyl } = syl
  useEffect(() => {
    if (!syl.data || syl.data.syllabus) return
    if (!syl.data.generating && !(analyzing && !syl.data.ready)) return
    const t = setTimeout(() => {
      void reloadSyl()
      // 分析中：课程（activeJobId、考点数）也重取，分析结束或失败时这页跟着变
      if (analyzing) void reloadCourses()
    }, syl.data.generating ? 2000 : 3000)
    return () => clearTimeout(t)
  }, [syl.data, reloadSyl, analyzing])

  const generate = async (regenerate: boolean) => {
    setGenerating(true)
    setGenError(null)
    try {
      const v = await generateLessonSyllabus(course.id, regenerate)
      syl.setData(v)
    } catch (e) {
      if (isLessonNeedKey(e)) onNeedKey()
      if (regenerate) notifyError(e)
      else setGenError(e instanceof ApiError ? e : new ApiError(0, String(e)))
    } finally {
      setGenerating(false)
    }
  }

  const skip = async (l: LessonView, on: boolean) => {
    setBusyId(l.id)
    try {
      await setLessonStatus(course.id, l.id, on ? 'skip' : 'todo')
      await syl.reload()
    } catch (e) {
      notifyError(e)
    } finally {
      setBusyId(null)
    }
  }

  const onChanged = () => {
    void syl.reload()
    void memory.reload()
  }

  if (syl.error && !syl.data) return <ErrorState className="flex-1" error={syl.error} onRetry={() => void syl.reload()} />
  if (!syl.data) return <Loading className="flex-1" />

  const d = syl.data
  if (!d.syllabus) {
    if (d.generating || generating)
      return (
        <Empty className="flex-1 justify-center" title="正在排课程表，大约半分钟">
          <Spinner aria-hidden className="mt-2 size-5 text-muted-foreground" />
        </Empty>
      )
    if (!d.ready && analyzing)
      return (
        <Empty className="flex-1 justify-center" title="正在分析资料，分析完会自动排好课程表">
          <Spinner aria-hidden className="mt-2 size-5 text-muted-foreground" />
        </Empty>
      )
    // 传了资料、还没分析：别说「先上传」（学生会以为没传上），直接去开始分析（审查后补 #23）
    if (!d.ready && course.counts.sources > 0 && course.counts.points === 0)
      return (
        <Empty
          className="flex-1 justify-center"
          title="资料已经传好了，还没分析"
          action={<Button onPress={() => navigate(link.sources(course.id))}>去开始分析</Button>}
        >
          分析完会找出考点、自动排好课程表
        </Empty>
      )
    if (!d.ready)
      return (
        <Empty
          className="flex-1 justify-center"
          title={d.notReadyReason || '还没分析出考点'}
          action={<Button onPress={() => navigate(link.sources(course.id))}>去上传资料</Button>}
        />
      )
    if (needKey) return <Empty className="flex-1 justify-center" title="排课程表要先接上 AI" action={<ConnectAiButton size="default" />} />
    return (
      <Empty
        className="flex-1 justify-center"
        title="还没有课程表"
        action={
          <div className="flex flex-col items-center gap-2">
            <Button onPress={() => void generate(false)}>排课程表</Button>
            {genError && <p className="text-sm text-destructive">{genError.message}</p>}
          </div>
        }
      />
    )
  }

  return (
    <div
      className={`grid min-h-0 flex-1 gap-4 ${
        side && !replay ? 'grid-cols-[232px_minmax(0,1fr)_300px] min-[1360px]:grid-cols-[256px_minmax(0,1fr)_340px]' : 'grid-cols-[256px_minmax(0,1fr)]'
      }`}
    >
      <SyllabusPanel
        data={d}
        memory={memory.data}
        selectedId={selected?.id}
        onOpen={(id) => setQuery({ l: id }, { replace: false })}
        onSkip={(l, on) => void skip(l, on)}
        busyId={busyId}
        onRegenerate={() => void generate(true)}
        regenerating={generating}
      />
      {selected && replayHere && ai.ready === undefined && !keyMissing ? (
        <Loading className="flex-1" />
      ) : selected && replay ? (
        <SampleReplay
          course={course}
          lesson={selected}
          chapter={chapter}
          onOpenLesson={(id) => setQuery({ l: id }, { replace: false })}
          onOwnLesson={needKey ? undefined : () => setOwnLesson(true)}
        />
      ) : selected ? (
        <LessonRoom
          key={selected.id}
          course={course}
          lesson={selected}
          chapter={chapter}
          lessons={lessons}
          memory={memory}
          needKey={needKey}
          side={side}
          onSide={setSide}
          onNeedKey={onNeedKey}
          onChanged={onChanged}
          onOpenLesson={(id) => setQuery({ l: id }, { replace: false })}
        />
      ) : (
        <Empty className="col-span-2" title="课程表是空的" />
      )}
    </div>
  )
}
