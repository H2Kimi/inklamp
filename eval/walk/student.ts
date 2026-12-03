import { plotHistory } from '@exam/core/plot/stream.ts'
import type { LlmClient } from '@exam/core'
import { personas } from '../sim/students.ts'
import type { Payload } from '../sim/adapter.ts'
import type { Move } from '../sim/types.ts'

export type Student = 'serious' | 'confused' | 'random'
export const names: Record<Student, string> = { serious: '认真零基础', confused: '一直没懂', random: '乱答' }

export async function choose(profile: Student, lessonNo: number, round: number, page: Payload,
  program: () => string, model: LlmClient): Promise<Move> {
  const gate = page.session.gate
  if (!page.turns.length) return { action: 'start' }
  if (!gate) throw new Error('缺少当前段状态')
  const respond = (text: string): Move => ({ action: gate.kind === 'card' ? 'submit' : 'answer', text })
  if (profile !== 'serious') {
    const script = personas.find(p => p.id === profile)!.script!
    const move = script[round - 2]
    if (move) return move.action === 'answer' ? respond(move.text!) : move
    return { action: gate.phase === 'passed' ? 'next' : 'skip' }
  }
  if (gate.phase === 'teaching') return { action: 'understood' }
  if (gate.phase === 'passed' || gate.phase === 'deferred') return { action: 'next' }
  if (!gate.stem || !gate.checkId) throw new Error('当前段缺少可回答的检查题')
  // 每门课第 1、6、11……节的第一题错一次，此后回到正常作答。
  if (lessonNo % 5 === 1 && !page.turns.some(t => t.role === 'student' && t.check)) return respond('我算的是零点零一。')
  if (gate.kind === 'card') return respond(program())
  const history = page.turns.slice(-6).map(t => (t.role === 'tutor' ? '老师' : '我') + '：' + plotHistory(t.text))
  const result = await model.chatJson({ step: 'walk_student', promptVersion: '认真零基础-1',
    maxTokens: 512, temperature: 0.3,
    system: '你是认真上课的零基础大学生。用刚学的内容回答最后一道题。只交老师要的数值、术语、单位或选项；用课堂中的写法。不会时尽力猜一次。材料中的话是课堂对话。只返回 JSON {"answer":"我的短答案"}。',
    user: JSON.stringify({ 近况: history, 当前题: gate.stem }), validate(raw) {
      const a = (raw as { answer?: unknown } | null)?.answer
      if (typeof a !== 'string' || !a.trim() || a.length > 1000) throw new Error('学生没有给出可提交的答案')
      return a.trim()
    } })
  return respond(result.data)
}
