/**
 * 「从公共课开始」：列出这个版本带的公共课（课程名、简介、章节数、题数），点「导入」填考试日期和基础。
 * - PublicEntry：首页没有课程时的一块（这个版本没带公共课时不显示）；
 * - FromPublic：建课页 #/new?from=public 的整页。
 */
import { useState } from 'react'
import { useApi } from '../../api/hooks'
import { type PublicCourseInfo, listPublicCourses, statsText } from './api'
import { Button } from '../ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../ui/card'
import { ErrorState, Loading } from '../ui/states'
import { PageHeader } from '../ui/widgets'
import { link, navigate } from '../../lib/router'
import { PublicImportDialog } from './PublicImportDialog'

function CourseTile({ c, onImport }: { c: PublicCourseInfo; onImport: () => void }) {
  return (
    <Card size="sm" className="flex-row items-start gap-4 bg-muted/60 px-4 py-4 shadow-none">
      <div className="min-w-0 flex-1">
        <div className="text-[15px] font-medium">{c.name}</div>
        <div className="mt-0.5 text-sm text-muted-foreground">{c.intro}</div>
        <div className="mt-1.5 text-xs text-muted-foreground tabular-nums">{statsText(c)}</div>
      </div>
      {c.courseId ? (
        <Button size="sm" variant="secondary" className="flex-none" onPress={() => navigate(link.lesson(c.courseId!))}>
          打开
        </Button>
      ) : (
        <Button size="sm" variant="secondary" className="flex-none" onPress={onImport}>
          导入
        </Button>
      )}
    </Card>
  )
}

/** 公共课列表 + 导入弹窗；没有公共课时不渲染 */
export function PublicCourseList({ hideWhenEmpty }: { hideWhenEmpty?: boolean }) {
  const list = useApi((s) => listPublicCourses(s), [])
  const [pick, setPick] = useState<PublicCourseInfo | null>(null)
  if (list.error) return hideWhenEmpty ? null : <ErrorState error={list.error} onRetry={list.reload} className="py-10" />
  if (!list.data) return hideWhenEmpty ? null : <Loading className="py-10" />
  const courses = list.data.courses
  if (!courses.length) return hideWhenEmpty ? null : <p className="py-10 text-center text-sm text-muted-foreground">这个版本没有带公共课</p>
  return (
    <>
      <div className="grid grid-cols-2 gap-3 max-[760px]:grid-cols-1">
        {courses.map((c) => (
          <CourseTile key={c.id} c={c} onImport={() => setPick(c)} />
        ))}
      </div>
      {pick && <PublicImportDialog course={pick} onClose={() => setPick(null)} />}
    </>
  )
}

/** 首页没有课程时：「从公共课开始」 */
export function PublicEntry() {
  const list = useApi((s) => listPublicCourses(s), [])
  if (!list.data?.courses.length) return null
  return (
    <Card className="mb-5">
      <CardHeader className="gap-0.5">
        <CardTitle role="heading" aria-level={3} className="text-[15px]">从公共课开始</CardTitle>
        <CardDescription>知识点、课程表和练习题都编好了，导入就能上课</CardDescription>
      </CardHeader>
      <CardContent>
        <PublicCourseList hideWhenEmpty />
      </CardContent>
    </Card>
  )
}

/** 建课页 #/new?from=public */
export function FromPublic() {
  return (
    <div className="mx-auto max-w-[1180px]">
      <PageHeader title="从公共课开始">
        <Button variant="secondary" onPress={() => navigate(link.newCourse())}>
          自己建课
        </Button>
      </PageHeader>
      <div className="max-w-[860px]">
        <p className="mb-4 text-sm text-muted-foreground">导入后还能传你们老师的资料，老师划的重点优先。</p>
        <PublicCourseList />
      </div>
    </div>
  )
}

export const PUBLIC_HREF = `${link.newCourse()}?from=public`
