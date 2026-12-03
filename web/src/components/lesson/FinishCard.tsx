/**
 * 下课卡片：「记下了」的要点、表现、上次卡住的地方 / 你喜欢的讲法、没讲透的问题，每条能改能删；然后「下一节课」「重新上这节课」。
 * 没上完（提前下课、有跳过的段）：说还剩几段，主按钮是「接着上这节课」。
 * 刚下课时内容来自下课接口的 written；以前上完的课（没有会话）由调用方从记忆里拼出同样的形状。
 * 给了 memory（GET /memory 的现值）时按 id 对照显示：在「全部记忆」里改过的显示新文字，删掉的不再显示。
 */
import { ArrowRight } from '@gravity-ui/icons'
import type { LessonFinishWritten, LessonView, MemPayload } from '../../api/lesson'
import { deleteCourseMemory, patchCourseMemory } from '../../api/lesson'
import { Rich } from '../../lib/rich'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '../ui/card'
import { Spinner } from '../ui/spinner'
import { EditableItem } from './EditableItem'
import { MEMORY_KIND_LABEL, liveWritten } from './labels'

export function FinishCard({
  courseId,
  title,
  written: snapshot,
  memory,
  onChange,
  onSaved,
  next,
  onNext,
  onRestart,
  restarting,
  restartDisabled,
  left = 0,
  unpassed,
  onResume,
  resuming,
  scoreMove,
}: {
  courseId: string
  title: string
  written: LessonFinishWritten
  /** 记忆现值；取回来之前（或刚下课、还是下课前取的那份）不传 */
  memory?: MemPayload
  /** 改了快照（记忆取不到时按它显示） */
  onChange: (w: LessonFinishWritten) => void
  /** 改完、删完之后：重取记忆（等它回来再收起输入框，免得先闪回旧文字） */
  onSaved?: () => Promise<unknown>
  next: LessonView | null
  onNext: () => void
  onRestart: () => void
  restarting: boolean
  restartDisabled?: boolean
  /** 这节课还有几段没讲完（答过检查才算讲完） */
  left?: number
  unpassed?: { key: string; title: string }[]
  /** 没上完：接着上这节课 */
  onResume?: () => void
  resuming?: boolean
  /** 这次下课前后的预计卷面分（四舍五入；没涨不传） */
  scoreMove?: { from: number; to: number } | null
}) {
  const written = liveWritten(snapshot, memory)
  const { log, facts, questions, answered } = written
  const empty = !log && facts.length === 0 && questions.length === 0

  const changed = async (w: LessonFinishWritten) => {
    onChange(w)
    await onSaved?.()
  }

  const setSummary = async (summary: string[]) => {
    if (!log) return
    if (summary.length === 0) {
      await deleteCourseMemory(courseId, log.id)
      return changed({ ...written, log: null })
    }
    await patchCourseMemory(courseId, log.id, { summary })
    await changed({ ...written, log: { ...log, summary } })
  }

  return (
    <Card className="flex-none">
      <CardHeader>
        <CardTitle className="text-lg font-semibold">{title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
      {written.anchorSolved !== undefined && <p className="text-[15px]">{written.anchorSolved ? '开场那道题，你做出来了' : '开场那道题还没做出来，下次先补'}</p>}
      {scoreMove && (
        <p className="text-[15px] text-muted-foreground tabular-nums">
          照现在的进度，考试大约 {scoreMove.from} → <b className="font-semibold text-foreground">{scoreMove.to}</b> 分
        </p>
      )}
      {empty ? (
        <p className="text-[15px] text-muted-foreground">这节课没记下新的内容</p>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="text-[15px]">记下了：</div>
          {log && (
            <div className="flex flex-col gap-1.5">
              {log.summary.map((s, i) => (
                <EditableItem
                  key={`${i}:${s}`}
                  text={s}
                  maxLength={200}
                  lead={<span className="mt-[5px] size-1.5 flex-none rounded-full bg-foreground" />}
                  textClassName="text-[15px] leading-[1.8]"
                  onSave={(t) => setSummary(log.summary.map((x, j) => (j === i ? t : x)))}
                  onDelete={() => setSummary(log.summary.filter((_, j) => j !== i))}
                />
              ))}
              {log.performance && (
                <EditableItem
                  text={log.performance}
                  maxLength={300}
                  lead={<span className="mt-[3px] flex-none text-xs text-muted-foreground">表现</span>}
                  textClassName="text-sm leading-relaxed text-muted-foreground"
                  onSave={async (t) => {
                    await patchCourseMemory(courseId, log.id, { performance: t })
                    await changed({ ...written, log: { ...log, performance: t } })
                  }}
                  onDelete={async () => {
                    await patchCourseMemory(courseId, log.id, { performance: null })
                    await changed({ ...written, log: { ...log, performance: null } })
                  }}
                />
              )}
            </div>
          )}
          {(facts.length > 0 || questions.length > 0) && (
            <div className="flex flex-col gap-1.5">
              {facts.map((f) => (
                <EditableItem
                  key={f.id}
                  text={f.text}
                  lead={
                    <Badge variant="secondary" className="mt-0.5 flex-none">
                      {MEMORY_KIND_LABEL[f.kind] ?? f.kind}
                    </Badge>
                  }
                  textClassName="text-sm leading-relaxed"
                  onSave={async (t) => {
                    await patchCourseMemory(courseId, f.id, { text: t })
                    await changed({ ...written, facts: facts.map((x) => (x.id === f.id ? { ...x, text: t } : x)) })
                  }}
                  onDelete={async () => {
                    await deleteCourseMemory(courseId, f.id)
                    await changed({ ...written, facts: facts.filter((x) => x.id !== f.id) })
                  }}
                />
              ))}
              {questions.map((q) => (
                <EditableItem
                  key={q.id}
                  text={q.text}
                  lead={
                    <Badge variant="secondary" className="mt-0.5 flex-none">
                      没讲透
                    </Badge>
                  }
                  textClassName="text-sm leading-relaxed"
                  onSave={async (t) => {
                    await patchCourseMemory(courseId, q.id, { text: t })
                    await changed({ ...written, questions: questions.map((x) => (x.id === q.id ? { ...x, text: t } : x)) })
                  }}
                  onDelete={async () => {
                    await deleteCourseMemory(courseId, q.id)
                    await changed({ ...written, questions: questions.filter((x) => x.id !== q.id) })
                  }}
                />
              ))}
            </div>
          )}
          {answered.length > 0 && (
            <div className="flex flex-col gap-1 text-sm text-muted-foreground">
              {answered.map((a) => (
                <div key={a.id} className="flex items-start gap-1.5">
                  <span className="flex-none">讲清楚了</span>
                  <Rich className="min-w-0">{a.text}</Rich>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {unpassed?.map(seg => <div key={seg.key} className="flex items-baseline gap-2 text-sm"><Badge variant="secondary">没过关</Badge><Rich>{seg.title}</Rich></div>)}
      {left > 0 && <p className="text-[15px]">还有 {left} 段待过关，下次接着练。</p>}
      </CardContent>
      <CardFooter className="flex-wrap gap-2">
        {left > 0 && onResume && (
          <Button isPending={resuming} onPress={onResume}>
            {resuming && <Spinner data-icon="inline-start" />}
            接着上这节课
          </Button>
        )}
        {next && (
          <Button variant={left > 0 && onResume ? 'secondary' : 'default'} onPress={onNext}>
            下一节课：第 {next.no} 课
            <ArrowRight data-icon="inline-end" />
          </Button>
        )}
        <Button variant="ghost" isPending={restarting} isDisabled={restartDisabled} onPress={onRestart}>
          {restarting && <Spinner data-icon="inline-start" />}
          重新上这节课
        </Button>
      </CardFooter>
    </Card>
  )
}
