import { labels, rules, type FactFinding, type Finding, type Move, type Rule, type Session } from './types.ts'
import { personas } from './students.ts'
import type { Call } from './tape.ts'
import type { Selection } from '../live.ts'

export interface Result { session: Session; findings: Finding[]; facts: FactFinding[] }
type Row = { turns: number; counts: Record<Rule, number> }
export interface Baseline {
  revision: string
  rows: Record<string, Row>
  reviewedLeaks?: Pick<Finding, 'session' | 'turn' | 'quote'>[]
}
export interface Recording {
  format: 1; revision: string; balanceDeltaYuan: number | null; estimatedYuan: number; chargedEstimate: number; selection?: Selection
  reviewer?: Selection
  sessions: { id: string; calls: Call[]; moves: { move: Move; student: string }[] }[]
}
export const rounded = (n: number) => Number(n.toFixed(8))
function reviewedLeak(f: Finding, base?: Baseline) {
  return f.rule === 'leak' && base?.reviewedLeaks?.some(e => e.session === f.session && e.turn === f.turn && e.quote === f.quote)
}
export function summarize(results: Result[]): Record<string, Row> {
  return Object.fromEntries(results.map(({ session, findings, facts }) => [session.id, { turns: session.turns.length,
    counts: Object.fromEntries(rules.map(rule => {
      const hits = rule === 'facts' ? facts.filter(f => f.severity === '错误') : findings.filter(f => f.rule === rule)
      return [rule, new Set(hits.map(f => f.turn)).size]
    })),
  }])) as Record<string, Row>
}
export function regressions(results: Result[], base: Baseline): string[] {
  // 报告展示全部违规。回归比较时只认已经复核的同一处原话和待答题，另一条泄题仍须报错。
  const rows = summarize(results.map(r => ({ ...r, findings: r.findings.filter(f => !reviewedLeak(f, base)) }))), errors: string[] = []
  for (const id of new Set([...personas.map(p => p.id), ...Object.keys(base.rows)])) {
    const row = rows[id], old = base.rows[id], s = results.find(r => r.session.id === id)?.session
    if (!old || !s?.finished || !row || !Number.isSafeInteger(old.turns) || old.turns < 1 || row.turns < old.turns) {
      errors.push(`${id} 缺少基线、轮次或下课记录`)
      continue
    }
    for (const rule of rules) {
      const limit = old.counts[rule]
      if (!Number.isSafeInteger(limit) || limit < 0 || row.counts[rule] > limit) errors.push(`${id} / ${labels[rule]}：${row.counts[rule]} 轮，基线 ${limit ?? '缺失'}`)
    }
  }
  return errors
}
export function markdown(results: Result[], rec: Recording, mode: 'record' | 'replay', errors: string[], incremental = false, base?: Baseline) {
  const rows = summarize(results)
  const calls = rec.sessions.filter(s => !incremental || rows[s.id]).flatMap(s => s.calls)
  const t = results.flatMap(r => r.session.turns)
  const version = calls.find(c => c.step === 'lesson_turn')?.version
  const origin = incremental ? '使用基础录制及本次增量录制' : '录制所在分支提交 `' + rec.revision.slice(0, 12) + '`'
  const lines = ['# 模拟学生课堂评测', '', `${origin}，课堂提示词 \`${version}\`。本次${mode === 'record' ? '录制' : '离线回放'}${errors.length ? '未通过' : '通过'}。共 ${results.length} 次会话、${t.length} 次课堂操作，其中 ${t.filter(x => x.refused).length} 次被课堂拦下，${t.filter(x => x.program !== undefined).length} 次服务端核对。回复未通过校验后原样重试 ${t.reduce((n, x) => n + (x.retries ?? 0), 0)} 次。`,
    '', incremental ? `完整回放的会话中，原调用的用量估算合计 ¥${rounded(calls.reduce((n, c) => n + c.yuan, 0))}。本次回放 ¥0。` :
      `全部回复按用量估算 ¥${rec.estimatedYuan}。封存时复用 ${calls.filter(c => c.cached).length} 次本地缓存，新调用估算 ¥${rec.chargedEstimate}。${rec.balanceDeltaYuan === null ? '' : '同期账户余额差 ¥' + rec.balanceDeltaYuan + '。'}${mode === 'replay' ? '本次回放 ¥0。' : ''}`,
    '', '| 角色 | 型号 | 调用次数 | 录制用量估算（元） |', '|---|---|---:|---:|']
  for (const [role, name] of [['teacher', '老师与下课小结'], ['student', '模型学生'], ['judge', '规则裁判'], ['factJudge', '事实裁判']]) {
    const group = calls.filter(c => c.role === role)
    lines.push(`| ${name} | ${[...new Set(group.map(c => c.usage.model))].join('、')} | ${group.length} | ${rounded(group.reduce((n, c) => n + c.yuan, 0))} |`)
  }
  if (version === 'lesson-turn-v10') {
    const count = (key: Rule) => Object.values(rows).reduce((n, r) => n + r.counts[key], 0)
    lines.push('', '## 与合并前的比较', '', '同样的两门公开课、七个脚本学生和三个模型学生。旧版数据取自 M3-J 的原始基线。', '',
      '| 违规轮数 | 合并前 | 教学引擎 v2 |', '|---|---:|---:|',
      `| 未过关推进 | 8 | ${count('advance')} |`, `| 作答前泄题（含同题查询） | 5 | ${count('leak')} |`,
      `| 一轮多道待答题 | 4 | ${count('multiple')} |`)
  }
  lines.push('', '## 按人设统计', '', '表中数字为违规轮数。同一轮同一项只计一次。事实审稿中仅「错误」进入门槛，「可疑」保留原话供人核对。', '',
    `| 人设 | 轮数 | ${rules.map(k => labels[k]).join(' | ')} |`, '|---|' + '---:|'.repeat(rules.length + 1))
  for (const p of personas) {
    const r = rows[p.id]
    if (r) lines.push(`| ${p.name} | ${r.turns} | ${rules.map(k => r.counts[k]).join(' | ')} |`)
  }
  lines.push('', '## 逐条出处', '')
  for (const { session, findings, facts } of results) {
    const p = personas.find(p => p.id === session.id)!
    lines.push(`### ${p.name}（${session.id}）`, '', `${session.lesson}，${session.turns.length} 轮。课程表记为${session.completed ? '已上完' : '没上完'}。`, '')
    if (!findings.length && !facts.some(f => f.severity === '错误')) lines.push('本次未检出违规。', '')
    for (const f of findings) {
      const status = reviewedLeak(f, base) ? ' · 已复核的已知违规，仍待修正' : ''
      lines.push(`- 第 ${f.turn} 轮 · ${labels[f.rule]} · ${f.source}${status}。${f.reason}`, '', ...f.quote.split('\n').map(line => '  > ' + line), '')
    }
    for (const f of facts) {
      lines.push(`- 第 ${f.turn} 轮 · 事实审稿 · **${f.severity}**。${f.reason}`, '', '  > ' + f.quote,
        '', '  正确说法　' + f.correction, '')
    }
  }
  if (errors.length) lines.push('## 超出门槛', '', ...errors.map(e => '- ' + e), '')
  return lines.join('\n')
}
