/**
 * 首页没有课程时的「先看看示例课」：点了就导入示例课，进它的课堂页（第 1 课的回放）。
 * 已经有课时首页「考试」卡片顶上放一个小按钮「看示例课」（SampleLink；删了示例课还能从这里再导入），已经导入了就不显示。
 * 这个版本没带示例课时都不显示。
 * shadcn 试点：只在首页用，已换成 shadcn。
 */
import { ArrowRight } from '@gravity-ui/icons'
import { useAction, useApi } from '../../api/hooks'
import { reloadCourses } from '../../api/store'
import { link, navigate } from '../../lib/router'
import { getSampleStatus, importSampleCourse } from '../../api/sample'
import { Button } from '../ui/button'
import { Card, CardContent } from '../ui/card'
import { Spinner } from '../ui/spinner'

function useOpenSample() {
  return useAction(importSampleCourse, {
    onSuccess: (r) => {
      void reloadCourses()
      navigate(link.lesson(r.course.id, { l: r.lessonId }))
    },
  })
}

export function SampleEntry() {
  const status = useApi((s) => getSampleStatus(s), [])
  const open = useOpenSample()
  if (!status.data?.available) return null
  return (
    <Card className="mb-5">
      <CardContent className="flex flex-row items-center gap-5">
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-medium">先看看示例课</div>
          <div className="mt-0.5 text-sm text-muted-foreground">一门编好的线性代数，不用传资料，不花钱</div>
        </div>
        <Button variant="secondary" className="flex-none" isPending={open.pending} onPress={() => void open.run()}>
          {open.pending && <Spinner data-icon="inline-start" />}
          打开示例课
          {!open.pending && <ArrowRight data-icon="inline-end" />}
        </Button>
      </CardContent>
    </Card>
  )
}

/** 已经有课时的小入口：示例课没导入（或删掉了）才显示。courseCount 变了（导入、删课）就重新看一次 */
export function SampleLink({ courseCount }: { courseCount: number }) {
  const status = useApi((s) => getSampleStatus(s), [courseCount])
  const open = useOpenSample()
  if (!status.data?.available || status.data.courseId) return null
  return (
    <Button size="sm" variant="ghost" className="text-muted-foreground" isPending={open.pending} onPress={() => void open.run()}>
      {open.pending && <Spinner data-icon="inline-start" />}
      看示例课
    </Button>
  )
}
