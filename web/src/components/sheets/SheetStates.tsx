/**
 * 自测单、一页纸还没有内容时的几种样子：课程还没分析、没接上 AI、AI 正在写、写的时候出错（额度不够给「调高上限」）。
 * 有内容时返回 null，由页面自己画。
 */
import { budgetError } from '../../api/budget'
import type { ApiError } from '../../api/client'
import { modelKeyRequired } from '../../api/model-errors'
import { ConnectAiButton } from '../ui/ConnectAi'
import { RaiseBudgetButton } from '../ui/RaiseBudget'
import { Alert, AlertTitle } from '../ui/alert'
import { Button } from '../ui/button'
import { Card, CardContent } from '../ui/card'
import { Spinner } from '../ui/spinner'
import { Empty, ErrorState } from '../ui/states'
import { link, navigate } from '../../lib/router'

/** 考点变了：旧的先照常用，顶上说一句正在重写 / 要先接上 AI / 重写失败 */
export function StaleNote({ writing, needKey, failed, onRetry }: { writing: boolean; needKey: boolean; failed: boolean; onRetry: () => void }) {
  return (
    <Alert className="no-print mx-auto mb-4 flex w-full max-w-[794px] items-center gap-3">
      {writing && <Spinner className="text-muted-foreground" />}
      <AlertTitle className="flex-1">
        {writing ? '考点有变化，正在按新的考点重写' : needKey ? '考点有变化，接上 AI 后会按新的考点重写' : '考点有变化，重写没成功'}
      </AlertTitle>
      {!writing && needKey && <ConnectAiButton />}
      {!writing && !needKey && failed && (
        <Button size="sm" variant="secondary" onPress={onRetry}>
          重试
        </Button>
      )}
    </Alert>
  )
}

export function WritingCard({ what, seconds }: { what: string; seconds: number }) {
  return (
    <Card className="mx-auto max-w-[560px]">
      <CardContent className="flex-row items-center gap-4">
        <Spinner className="text-muted-foreground" />
        <div>
          <div className="font-medium">正在按考点写{what}</div>
          <div className="mt-0.5 text-sm text-muted-foreground">大约 {seconds} 秒，写好会存下来，下次直接看</div>
        </div>
      </CardContent>
    </Card>
  )
}

/** 写的时候出错：没接上 AI → 先接上 AI；额度不够 → 调高上限；其余 → 重试 */
export function WriteError({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  if (modelKeyRequired(error)) return <Empty title="先接上 AI 才能写" action={<ConnectAiButton size="default" />} />
  const budget = budgetError(error)
  if (budget) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center">
        <p>{error.message}</p>
        <RaiseBudgetButton variant="default" onRaised={onRetry} />
      </div>
    )
  }
  return <ErrorState error={error} onRetry={onRetry} />
}

/**
 * 没有内容可画时的状态；有内容（content 为 true）返回 null。
 * - 课程还没分析出考点 → 去资料页（原因是后端给的 notReadyReason）
 * - 没接上 AI → 先接上 AI
 * - 正在写 → 转圈
 * - 写失败 → WriteError
 */
export function SheetStates({
  courseId,
  data,
  content,
  writing,
  genError,
  retry,
  what,
  seconds,
}: {
  courseId: string
  data: { ready: boolean; notReadyReason?: string; needKey: boolean }
  content: boolean
  writing: boolean
  genError: ApiError | null
  retry: () => void
  what: string
  seconds: number
}) {
  if (content) return null
  if (!data.ready) {
    return (
      <Empty
        title={data.notReadyReason ?? '课程还没准备好'}
        action={
          <Button variant="secondary" onPress={() => navigate(link.sources(courseId))}>
            去资料页
          </Button>
        }
      />
    )
  }
  if (writing) return <WritingCard what={what} seconds={seconds} />
  if (genError) return <WriteError error={genError} onRetry={retry} />
  if (data.needKey) return <Empty title={`写${what}要先接上 AI`} action={<ConnectAiButton size="default" />} />
  return <WritingCard what={what} seconds={seconds} />
}
