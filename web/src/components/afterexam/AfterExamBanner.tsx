/**
 * 课程页顶部：考试日期过了、还没记过时出现「考完了？花 2 分钟记一下考了什么」（App 的课程页挂在页头下面）。
 * 「以后再说」记成跳过，不再出现（课程「⋯」里的「考后回忆」照样能进）。
 */
import { useState } from 'react'
import { reloadAfterExam, saveRecall, useAfterExamBrief } from '../../api/afterexam'
import { Button } from '../ui/button'
import { Card } from '../ui/card'
import { notifyError } from '../../lib/notify'
import { type CourseTab, link, navigate } from '../../lib/router'
import { RECALL_PROMPT } from './rate'

export default function AfterExamBanner({ courseId, tab }: { courseId: string; tab: CourseTab }) {
  const brief = useAfterExamBrief(courseId)
  const [hidden, setHidden] = useState(false)
  if (!brief?.due || hidden || tab === 'afterexam') return null
  const skip = async () => {
    setHidden(true)
    try {
      await saveRecall(courseId, { status: 'skipped' })
      await reloadAfterExam()
    } catch (e) {
      setHidden(false)
      notifyError(e)
    }
  }
  return (
    <Card className="no-print mb-5 flex-none flex-row items-center gap-3 px-5 py-2.5">
      <span className="min-w-0 flex-1 text-[15px]">{RECALL_PROMPT}</span>
      <Button size="sm" onPress={() => navigate(link.course(courseId, 'afterexam'))}>
        记一下
      </Button>
      <Button size="sm" variant="ghost" className="text-muted-foreground" onPress={() => void skip()}>
        以后再说
      </Button>
    </Card>
  )
}
