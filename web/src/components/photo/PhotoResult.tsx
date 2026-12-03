/**
 * 照片判分的结果（只读）：得分、第一处错、程序核对、按要点逐条给分（每条引学生原文作证据）。
 * 标「AI 判分，仅供参考」。模拟冲刺的复盘里逐条给分由复盘卡片自己显示，这里只给 showPoints=false。
 */
import { Badge } from '../ui/badge'
import type { PhotoGradeResult } from '../../api/photo'
import { TutorText } from '../tutor/TutorText'
import { fmt, programText } from './labels'

export function FirstError({ r }: { r: PhotoGradeResult }) {
  if (!r.firstError) return null
  return (
    <div className="rounded-2xl border border-destructive/30 bg-destructive/10 px-4 py-3">
      <div className="mb-1 text-xs text-destructive">第一处错</div>
      {r.firstError.quote && <TutorText text={`「${r.firstError.quote}」`} className="text-[14.5px] leading-[1.85]" />}
      <TutorText text={r.firstError.why} className="mt-0.5 text-sm" />
    </div>
  )
}

export function ProgramNote({ r }: { r: PhotoGradeResult }) {
  const t = programText(r)
  if (!t) return null
  return <p className={`text-sm ${r.program?.overrode ? '' : 'text-muted-foreground'}`}>{t}</p>
}

export function RubricPoints({ r }: { r: PhotoGradeResult }) {
  return (
    <ol className="flex flex-col gap-2">
      {r.points.map((p, i) => (
        <li key={i} className="flex gap-3 text-sm">
          <span className="min-w-14 flex-none text-right whitespace-nowrap tabular-nums">
            {fmt(p.got)} / {fmt(p.max)}
          </span>
          <div className="min-w-0 flex-1">
            <TutorText text={p.text} />
            {p.evidence && (
              <div className="mt-0.5 border-l-2 border-border pl-2 text-[13px] text-muted-foreground">
                <TutorText text={`「${p.evidence}」`} />
              </div>
            )}
            {p.note && p.got < p.max && <TutorText text={p.note} className="mt-0.5 text-[13px] text-muted-foreground" />}
          </div>
        </li>
      ))}
    </ol>
  )
}

export function PhotoResult({ r, confirmed, score, showPoints = true }: { r: PhotoGradeResult; confirmed?: boolean; score?: number | null; showPoints?: boolean }) {
  const final = confirmed && score !== null && score !== undefined ? score : r.score
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-base font-semibold tabular-nums">
          {fmt(final)} / {fmt(r.max)} 分
        </span>
        {confirmed ? (
          final !== r.score && <span className="text-sm text-muted-foreground">AI 给了 {fmt(r.score)} 分，你改成了 {fmt(final)} 分</span>
        ) : (
          <Badge variant="outline">
            AI 判分，仅供参考
          </Badge>
        )}
      </div>
      <FirstError r={r} />
      <ProgramNote r={r} />
      {showPoints && (
        <div className="rounded-2xl border border-border px-4 py-3">
          <div className="mb-2 text-xs text-muted-foreground">{r.rubricFrom === 'program' ? '按要点给分 · 要点按程序算的步骤列' : '按要点给分'}</div>
          <RubricPoints r={r} />
          {r.comment && <TutorText text={r.comment} className="mt-2 text-sm text-muted-foreground" />}
        </div>
      )}
    </div>
  )
}
