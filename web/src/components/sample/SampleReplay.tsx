/**
 * 示例课堂回放：没接上 AI 时，示例课的第 1 课显示生成示例课时录下的一节真实的课。
 * 只读，样子和真上课一样：开场卡片、对话、检查题、下课记下的要点都用上课的组件（Opening、TutorTurn、StudentBubble、
 * CheckAnswerBubble、EditableItem 不给改删）；底部一句「接上 AI 后就能这样上你自己的课」和接 AI 的按钮。
 * 接上 AI 以后这节课没上过时照样先放回放，底部换成「自己上这节课」（onOwnLesson，入口在 pages/Lesson.tsx）。
 * shadcn 试点：只在课堂页用，已换成 shadcn；对话区和真上课一样用 MessageScroller。
 */
import { ArrowRight } from '@gravity-ui/icons'
import { useApi } from '../../api/hooks'
import type { LessonFinishWritten, LessonTurn, LessonView } from '../../api/lesson'
import type { Course } from '../../api/types'
import { EditableItem } from '../lesson/EditableItem'
import { MEMORY_KIND_LABEL } from '../lesson/labels'
import { Opening } from '../lesson/Opening'
import { CheckAnswerBubble, StudentBubble, TutorTurn } from '../lesson/Turns'
import { ConnectAiButton } from '../ui/ConnectAi'
import { ErrorState, Loading } from '../ui/states'
import { getSampleReplay } from '../../api/sample'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card'
import { MessageScroller, MessageScrollerContent, MessageScrollerItem, MessageScrollerProvider, MessageScrollerViewport } from '../ui/message-scroller'

const noop = () => {}

/** 下课卡片的只读版：「记下了」的要点、表现、易错点和问题（回放里不能改、不能删） */
function ReplayFinish({ written }: { written: LessonFinishWritten }) {
  const { log, facts, questions } = written
  return (
    <Card className="flex-none">
      <CardHeader>
        <CardTitle className="text-lg font-semibold">下课了</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="text-[15px]">记下了：</div>
        {log && (
          <div className="flex flex-col gap-1.5">
            {log.summary.map((s, i) => (
              <EditableItem key={i} text={s} lead={<span className="mt-[5px] size-1.5 flex-none rounded-full bg-foreground" />} textClassName="text-[15px] leading-[1.8]" />
            ))}
            {log.performance && (
              <EditableItem text={log.performance} lead={<span className="mt-[3px] flex-none text-xs text-muted-foreground">表现</span>} textClassName="text-sm leading-relaxed text-muted-foreground" />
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
              />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

export function SampleReplay({
  course,
  lesson,
  chapter,
  onOpenLesson,
  onOwnLesson,
}: {
  course: Course
  lesson: LessonView
  chapter?: string
  onOpenLesson: (lessonId: string) => void
  /** 接上 AI 了：底部给「自己上这节课」 */
  onOwnLesson?: () => void
}) {
  const q = useApi((s) => getSampleReplay(course.id, s), [course.id])
  const p = q.data
  const family = (checkId: string) => p?.turns.find((t) => t.checkCard?.checkId === checkId)?.checkCard?.family

  let body
  if (q.error && !p) body = <ErrorState className="flex-1" error={q.error} onRetry={() => void q.reload()} />
  else if (!p) body = <Loading className="flex-1" />
  else {
    const turns = p.turns
    const visible = turns.filter((t) => !(t.role === 'student' && t.action === 'start'))
    const prevOf = (t: LessonTurn) => turns.find((x) => x.seq === t.seq - 1)
    body = (
      <MessageScrollerProvider defaultScrollPosition="start">
      <MessageScroller className="min-h-0 flex-1">
      <MessageScrollerViewport>
      <MessageScrollerContent className="px-6 py-5">
        <MessageScrollerItem messageId="opening">
        <Opening
          courseId={course.id}
          lesson={{ ...p.lesson, status: lesson.status }}
          chapter={chapter}
          items={p.recap.items}
          goal={p.recap.goal || lesson.goal}
          onOpenLesson={onOpenLesson}
        />
        </MessageScrollerItem>
        {visible.map((t) => {
          if (t.role === 'student') {
            return (
              <MessageScrollerItem key={t.seq} messageId={`t${t.seq}`}>
                {t.action === 'check' ? (
                  <CheckAnswerBubble turn={t} family={t.check ? family(t.check.checkId) : undefined} />
                ) : (
                  <StudentBubble text={t.text} />
                )}
              </MessageScrollerItem>
            )
          }
          return (
            <MessageScrollerItem key={t.seq} messageId={`t${t.seq}`}>
            <TutorTurn
              turn={t}
              lessonNo={lesson.no}
              memories={p.memories}
              showJudge={prevOf(t)?.action === 'answer'}
              isLast={false}
              busy
              undone={false}
              onRef={noop}
              onOption={noop}
              onUndo={noop}
              onCheck={noop}
            />
            </MessageScrollerItem>
          )
        })}
        {p.finish && (
          <MessageScrollerItem messageId="finish">
            <ReplayFinish written={p.finish} />
          </MessageScrollerItem>
        )}
      </MessageScrollerContent>
      </MessageScrollerViewport>
      </MessageScroller>
      </MessageScrollerProvider>
    )
  }

  return (
    <Card className="min-h-0 gap-0 py-0">
      <div className="flex flex-none items-center gap-2 border-b py-2.5 pr-4 pl-5">
        <span className="min-w-0 truncate text-sm text-muted-foreground" title={`第 ${lesson.no} 课 · ${lesson.title}`}>
          第 {lesson.no} 课 · {lesson.title}
        </span>
        <span className="ml-auto flex-none text-sm text-muted-foreground">示例课堂回放</span>
      </div>
      {body}
      <div className="flex flex-none items-center gap-3 border-t px-5 py-3">
        {onOwnLesson ? (
          <>
            <span className="min-w-0 flex-1 text-[15px]">这是录好的一节课，自己上会按你的回答讲</span>
            <Button size="sm" variant="brand" onPress={onOwnLesson}>
              自己上这节课
              <ArrowRight data-icon="inline-end" />
            </Button>
          </>
        ) : (
          <>
            <span className="min-w-0 flex-1 text-[15px]">接上 AI 后就能这样上你自己的课</span>
            <ConnectAiButton />
          </>
        )}
      </div>
    </Card>
  )
}
