/**
 * 课程 · 课程包（从课程页头的「⋯」进来）：导出 .cpack 发给同学（GET /api/courses/:id/pack）。
 * 说明压成三行：会带上什么、不会带上什么、只发给同学（按 server/src/pack.ts 的实际内容）。
 * 课程表过期（考点改过、还没重排）时课程表、分段计划、片段都不导出，这里照实写。
 * 导入课程包在建课页（components/PackImport）。
 */
import { ArrowUpFromSquare } from '@gravity-ui/icons'
import { type ReactNode, useState } from 'react'
import { type Course, type SyllabusBrief, fetchPack, getPoints, getSyllabusBrief, saveBlob } from '../api'
import { useAction, useApi } from '../api/hooks'
import { link, navigate } from '../lib/router'
import { Button } from '../components/ui/button'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '../components/ui/card'
import { Separator } from '../components/ui/separator'
import { Spinner } from '../components/ui/spinner'
import { Empty, ErrorState } from '../components/ui/states'
import { isExercise } from '../components/points/format'

function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 课程表能不能跟着导出（没排、过期时课程表、分段计划、片段三样都不导出） */
const lessonLayer = (s: SyllabusBrief | null | undefined) => !!s && s.exists && !s.stale

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <p className="flex gap-3 text-sm">
      <span className="w-[72px] flex-none text-muted-foreground">{label}</span>
      <span className="min-w-0">{children}</span>
    </p>
  )
}

export default function Pack({ course }: { course: Course }) {
  const empty = course.counts.papers === 0 && course.counts.points === 0 && !course.counts.generated
  const meta = useApi(
    async (s) => {
      // 考点数按生效视图（course.counts.points 是基础层条数，合并、排除后会对不上）
      const [pts, syl] = await Promise.all([
        getPoints(course.id, s),
        getSyllabusBrief(course.id, s).catch((e: unknown) => {
          if (s.aborted) throw e
          return null
        }),
      ])
      // 往年卷的题和资料习题分开数（只有资料的课没有往年卷，不能写成「0 套往年卷」）
      const exercises = new Set(pts.points.flatMap((p) => p.questions.filter(isExercise).map((q) => q.id)))
      return { questions: Math.max(0, pts.questionsTotal - exercises.size), exercises: exercises.size, points: pts.points.length, syl }
    },
    [course.id],
    { enabled: !empty },
  )
  const [saved, setSaved] = useState<{ name: string; size: number } | null>(null)
  const exp = useAction(
    async () => {
      const { blob, fileName } = await fetchPack(course.id)
      const name = fileName ?? `${course.name}.cpack`
      saveBlob(blob, name)
      return { name, size: blob.size }
    },
    { onSuccess: setSaved },
  )

  if (empty)
    return <Empty title="还没有能发给同学的内容" action={<Button onPress={() => navigate(link.sources(course.id))}>先传资料</Button>} />

  const m = meta.data
  // course.counts.papers 只数往年卷（不含资料习题）
  const papers = course.counts.papers
  const questions = m?.questions ?? course.counts.questions
  const syl = m?.syl
  const lessons = !m ? '…' : lessonLayer(syl) ? `${syl!.counts.lessons} 节课的课程表` : syl?.exists ? '课程表（考点改过，重排以后才带上）' : null
  const takes = [
    papers > 0 ? `${papers} 套往年卷的 ${questions} 道题` : null,
    course.counts.generated ? `${course.counts.generated} 道 AI 出的题` : null,
    m && m.exercises > 0 ? `${m.exercises} 道资料习题` : null,
    m ? `${m.points} 个${papers > 0 ? '考点' : '知识点'}` : '考点',
    lessons,
  ].filter(Boolean).join('、')

  return (
    <Card className="max-w-[760px]">
      <CardHeader className="flex items-center gap-2">
        <ArrowUpFromSquare className="size-4 text-muted-foreground" />
        <CardTitle role="heading" aria-level={3} className="text-base">发给同学</CardTitle>
      </CardHeader>
      <CardContent className="gap-3">
        <p className="text-sm text-muted-foreground">
          同学在「新建课程 → 导入同学的课程包」里打开，不用再花钱分析，直接上课（上课要接他自己的 AI）。
        </p>
        <div className="flex flex-col gap-1.5 rounded-xl bg-muted px-4 py-3">
          <Line label="会带上">{takes}</Line>
          <Line label="不会带上">原卷文件、做题记录、聊天记录、AI 设置</Line>
          <Line label="注意">{papers > 0 ? '题目来自往年卷' : '内容来自你的资料'}，只发给同学，别发到网上</Line>
        </div>
        {meta.error && <ErrorState error={meta.error} onRetry={() => void meta.reload()} className="py-6!" />}
      </CardContent>
      <Separator />
      <CardFooter className="flex items-center gap-3">
        <div className="mr-auto min-w-0 break-words text-[13px] text-muted-foreground tabular-nums" aria-live="polite">
          {saved ? (
            <>
              已下载「<span className="text-foreground">{saved.name}</span>」（{sizeText(saved.size)}），在浏览器的下载里，一般存在「下载」文件夹。
            </>
          ) : (
            <span className="block truncate">{`${course.name}.cpack`}</span>
          )}
        </div>
        <Button isPending={exp.pending} onPress={() => void exp.run()}>
          {exp.pending && <Spinner />}
          {saved ? '再导出一次' : '导出'}
        </Button>
      </CardFooter>
    </Card>
  )
}
