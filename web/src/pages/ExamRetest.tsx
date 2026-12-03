import { useState } from 'react'
import { examRetests } from '../../../packages/core/src/learner/exam-eve.ts'
import { listMistakes, listVariantFamilies, type Course, type MistakeItem } from '../api'
import { useApi } from '../api/hooks'
import { MistakeDetail } from '../components/learn/MistakeDetail'
import { Button } from '../components/ui/button'
import { Empty, ErrorState, Loading } from '../components/ui/states'
import { link, navigate } from '../lib/router'

function Round({ courseId, items, reload }: { courseId: string; items: MistakeItem[]; reload: () => Promise<void> }) {
  // 进入时确定这一轮的顺序，答错仍能往下做，答对后也能看完本题反馈。
  const [queue] = useState(() => examRetests(items, courseId))
  const [index, setIndex] = useState(0)
  const [done, setDone] = useState(false)
  const families = useApi(listVariantFamilies, [], { enabled: queue.some(q => q.variant) })
  const original = queue[index]
  const current = original && (items.find(m => m.questionId === original.questionId) ?? original)
  const next = () => { setDone(false); setIndex(i => i + 1) }
  if (!current) return <Empty title={queue.length ? '这轮复测做完了' : '没有要复测的错题'}
    action={<Button variant="secondary" onPress={() => navigate(link.home())}>回到今天</Button>} />
  return (
    <section className="mx-auto max-w-[820px]">
      <div className="mb-3 flex items-baseline gap-3">
        <h2 className="text-xl font-semibold">复测顽固错题</h2>
        <span className="text-sm text-muted-foreground tabular-nums">第 {index + 1} / {queue.length} 道</span>
      </div>
      <MistakeDetail key={current.questionId} item={current} familyLabel={id => families.data?.find(f => f.id === id)?.label}
        retest={index} retestDone={done} onRetest={() => setDone(false)}
        onRecorded={() => { setDone(true); void reload() }} onNext={index + 1 < queue.length ? next : undefined} />
      {done && index + 1 === queue.length && <Button className="mt-3" onPress={next}>完成复测</Button>}
    </section>
  )
}

export default function ExamRetest({ course }: { course: Course }) {
  const { data, error, reload } = useApi(s => listMistakes({ courseId: course.id }, s), [course.id])
  if (error) return <ErrorState error={error} onRetry={reload} />
  if (!data) return <Loading />
  return <Round courseId={course.id} items={data.items} reload={reload} />
}
