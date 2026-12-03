import { ChevronDown } from '@gravity-ui/icons'
import { useState } from 'react'
import { flushSync } from 'react-dom'
import type { Course, SyllabusBrief } from '../../api'
import { getExamEve } from '../../api/exam-eve'
import { useApi } from '../../api/hooks'
import { transition } from '../../lib/motion'
import { link, navigate } from '../../lib/router'
import { Button } from '../ui/button'
import { Card, CardContent, CardFooter, CardHeader } from '../ui/card'
import { ErrorState, Loading } from '../ui/states'

function EveRow({ title, detail, minutes, verb, href, primary }: {
  title: string; detail?: string; minutes: number; verb: string; href: string; primary?: boolean
}) {
  return (
    <li className="flex min-w-0 items-center gap-4 border-t py-3">
      <div className="min-w-0 flex-1">
        <span className="font-medium">{title}</span>
        {detail && <span className="ml-3 inline-block text-sm text-muted-foreground">{detail}</span>}
      </div>
      <span className="shrink-0 text-sm text-muted-foreground tabular-nums">{minutes ? `约 ${minutes} 分钟` : '0 分钟'}</span>
      <Button size="sm" variant={primary ? 'default' : 'secondary'} className="w-20" onPress={() => navigate(href)}>{verb}</Button>
    </li>
  )
}

export function ExamEveCard({ course, label, brief }: { course: Course; label: string; brief?: SyllabusBrief | null }) {
  const { data, error, reload } = useApi(s => getExamEve(course.id, s), [course.id, course.updatedAt])
  const [open, setOpen] = useState(false)
  const lessons = brief?.lessons.filter(l => l.status === 'todo' || l.status === 'doing') ?? []
  const panelId = `eve-lessons-${course.id}`
  return (
    <section aria-label={`${course.name}考前复习`}>
      <Card className="gap-0">
        <CardHeader className="pb-3">
          <h2 className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xl font-semibold">
            <a href={link.course(course.id)} className="hover:underline">{course.name}</a>
            <span className="text-base font-normal text-muted-foreground">{label}</span>
          </h2>
        </CardHeader>
        <CardContent className="gap-0">
          {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <Loading /> : (
            <ul>
              <EveRow title="复测顽固错题" detail={`${data.retest.count} 道${data.retest.stuck ? ` · 顽固 ${data.retest.stuck} 道` : ''}`}
                minutes={data.retest.minutes} verb={data.retest.count ? '开始复测' : '查看错题'} primary={data.retest.count > 0} href={link.retest(course.id)} />
              <EveRow title={data.sheet.kind === 'onepage' ? '一页纸' : '自测单'} detail={data.sheet.kind === 'onepage' ? '可打印' : `${data.sheet.count} 组`}
                minutes={data.sheet.minutes} verb={data.sheet.kind === 'onepage' ? '打开一页纸' : '打开自测单'} href={link.course(course.id, data.sheet.kind)} />
              <EveRow title="必考题「第一步」快看" detail={`${data.firstSteps.count} 个考点`} minutes={data.firstSteps.minutes}
                verb="看第一步" href={link.firstSteps(course.id)} />
            </ul>
          )}
        </CardContent>
        <CardFooter className="block pt-2">
          <button type="button" aria-expanded={open} aria-controls={panelId}
            className="flex w-full items-center gap-1.5 border-t pt-3 text-left text-sm text-muted-foreground hover:text-foreground"
            onClick={() => void transition(() => flushSync(() => setOpen(!open)))}>
            <ChevronDown aria-hidden className={`size-3.5 ${open ? 'rotate-180' : ''}`} />
            新课先收起，考完再说
          </button>
          <div id={panelId} hidden={!open} className="pt-2 text-sm">
            {lessons.length ? lessons.map(l => (
              <a key={l.id} href={link.lesson(course.id, { l: l.id })} className="block w-fit py-1 hover:underline">第 {l.no} 课 · {l.title}</a>
            )) : <a href={link.lesson(course.id)} className="hover:underline">查看课程表</a>}
          </div>
        </CardFooter>
      </Card>
    </section>
  )
}
