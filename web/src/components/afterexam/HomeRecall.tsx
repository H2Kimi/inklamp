/**
 * 首页「考试」卡片里一门课考完了还没记时写「考完了？花 2 分钟记一下考了什么」（代替预计分）。
 * 转了补考的课日期那行的字见 rate.ts 的 examWhen。
 * shadcn 试点：只在首页用，已换成 shadcn。
 */
import { Button } from '../ui/button'
import { link, navigate } from '../../lib/router'
import { RECALL_PROMPT } from './rate'

export function RecallPrompt({ courseId }: { courseId: string }) {
  return (
    <div className="mt-2.5 flex items-center gap-2">
      <span className="min-w-0 flex-1 text-sm">{RECALL_PROMPT}</span>
      <Button size="sm" variant="secondary" className="flex-none" onPress={() => navigate(link.course(courseId, 'afterexam'))}>
        记一下
      </Button>
    </div>
  )
}
