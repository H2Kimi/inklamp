/**
 * 「从卷子上读到的」：往年卷卷头上写的学校、考试形式、时长、总分和往年卷清单；没写的按默认值。
 */
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card'
import type { Source } from '../../api'
import { inferExam, isUsablePaper } from './labels'

export default function InferredCard({ sources }: { sources: Source[] }) {
  if (!sources.some(isUsablePaper)) return null
  const rows = inferExam(sources)
  return (
    <Card>
      <CardHeader>
        <CardTitle role="heading" aria-level={3} className="text-base">从卷子上读到的</CardTitle>
      </CardHeader>
      <CardContent className="gap-0">
        {rows.map((r) => (
          <div key={r.key} className="flex items-start gap-3 border-b border-border py-2.5 last:border-b-0">
            <span className="w-[72px] flex-none pt-px text-[13px] text-muted-foreground">{r.label}</span>
            <div className="min-w-0 flex-1">
              <div className="text-sm">{r.value}</div>
              <div className="text-[13px] text-muted-foreground">{r.src}</div>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  )
}
