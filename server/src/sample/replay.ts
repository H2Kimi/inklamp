/**
 * 示例课堂回放：生成示例课时录下的第 1 课，存在示例课程包的 sample-replay.json 里。
 * - 录：scripts/sample-course.ts 上完一节真实的课后，用 replayFromSession 把会话全貌（SessionPayload）
 *   去掉本机才有的东西（记忆 id、「已记下」、花费、片段）存进包里；
 * - 放：导入示例课时存进 meta 表，GET /api/courses/:id/sample/replay 按会话全貌的形状返回（只读，不调模型），
 *   前端用上课的对话组件原样画出来。
 */
import { z } from 'zod'
import type { math, tutor } from '@exam/core'
import type { FinishWritten, SessionPayload, TurnView } from '../lessons/session.ts'
import type { LessonView } from '../lessons/syllabus.ts'

export const SAMPLE_REPLAY_FILE = 'sample-replay.json'

const Str = (max: number) => z.string().max(max)
const Key = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)
/** 母题 id（以后母题会变多，这里不写死清单） */
const Family = z.custom<math.VariantFamilyId>((v) => typeof v === 'string' && /^[a-z0-9_]{1,64}$/.test(v), '母题 id 不对')

const SegmentSchema = z.object({
  key: Key,
  title: Str(200),
  goal: Str(1000),
  kind: z.enum(['concept', 'steps', 'memorize']),
  keywords: z.array(Str(80)).max(40),
  pointIds: z.array(Key).max(40),
  family: Family.nullable(),
})

const MetaSchema = z.object({
  refs: z.array(Str(20)).max(20),
  cites: z.array(Str(20)).max(20),
  judge: z.enum(['correct', 'wrong', 'partial']).nullable(),
  advance: z.boolean(),
  end: z.boolean(),
  check: z.boolean(),
  options: z.array(Str(300)).max(6),
  openQuestion: Str(500).nullable(),
  remember: z.object({ kind: z.enum(['preference', 'notation', 'misconception', 'note']), text: Str(500) }).nullable(),
})

const CheckCardSchema = z.object({
  checkId: Key,
  family: Family,
  label: Str(60),
  seed: z.number().int(),
  stem: Str(5000),
  segmentKey: Key,
  pointId: Key.nullable(),
  questionId: Str(200),
  answered: z.boolean(),
  correct: z.boolean().optional(),
})

const TurnSchema = z.object({
  seq: z.number().int().min(1).max(1000),
  role: z.enum(['student', 'tutor']),
  action: z.enum(['start', 'answer', 'ask', 'next', 'rephrase', 'hint', 'check', 'skip']).nullable(),
  text: Str(20000),
  check: z.object({ checkId: Key, correct: z.boolean(), normalized: Str(2000), expected: Str(5000), reason: Str(500).optional() }).optional(),
  meta: MetaSchema.optional(),
  segment: z.number().int().min(0).max(100).optional(),
  checkCard: CheckCardSchema.optional(),
  openQuestion: z.object({ text: Str(500) }).optional(),
  gateFor: Key.optional(),
})

export const SampleReplaySchema = z.object({
  version: z.literal(1),
  lessonId: Key,
  /** 录的时候这节课的标题（只用来核对） */
  title: Str(200),
  plan: z.object({ segments: z.array(SegmentSchema).min(1).max(20) }),
  recap: z.object({
    items: z.array(z.object({ lessonId: Key, no: z.number().int(), title: Str(200), state: z.enum(['ok', 'problem', 'todo', 'skip']), note: Str(300).optional() })).max(20),
    goal: Str(1000),
  }),
  examples: z.array(z.object({ segmentKey: Key, family: Family, seed: z.number().int() })).max(20),
  /** 资料编号对应的出处（老师回复里引用的 S1、S2…）；旧包没有，放的时候按这节课的往年题现算 */
  excerpts: z.array(z.object({ ref: z.string().regex(/^S\d{1,2}$/), source: Str(200) })).max(20).optional(),
  turns: z.array(TurnSchema).min(2).max(200),
  /** 下课时写下的要点、表现、记忆、问题（只留文字） */
  finish: z
    .object({
      summary: z.array(Str(400)).max(20),
      performance: Str(1000).nullable(),
      facts: z.array(z.object({ kind: z.enum(['preference', 'notation', 'misconception', 'note']), text: Str(500) })).max(20),
      questions: z.array(Str(500)).max(20),
    })
    .nullable(),
})

export type SampleReplay = z.infer<typeof SampleReplaySchema>

/** 录：把一节真实上完的课（会话全貌）变成回放记录。去掉记忆 id、「已记下」（回放里不能撤销）、花费、片段、时间 */
export function replayFromSession(p: SessionPayload): SampleReplay {
  const turns = p.turns.map((t) => {
    const out: SampleReplay['turns'][number] = { seq: t.seq, role: t.role, action: (t.action as SampleReplay['turns'][number]['action']) ?? null, text: t.text }
    if (t.check) out.check = t.check
    if (t.meta) out.meta = { ...t.meta, refs: [] }
    if (t.segment !== undefined) out.segment = t.segment
    if (t.checkCard) out.checkCard = t.checkCard
    if (t.openQuestion) out.openQuestion = { text: t.openQuestion.text }
    if (t.gateFor) out.gateFor = t.gateFor
    return out
  })
  const f = p.finish
  return SampleReplaySchema.parse({
    version: 1,
    lessonId: p.lesson.id,
    title: p.lesson.title,
    plan: { segments: p.plan.segments },
    recap: { items: p.recap.items.map(({ clipId: _c, ...it }) => it), goal: p.recap.goal },
    examples: p.examples,
    excerpts: p.excerpts,
    turns,
    finish: f
      ? { summary: f.log?.summary ?? [], performance: f.log?.performance ?? null, facts: f.facts.map((x) => ({ kind: x.kind, text: x.text })), questions: f.questions.map((q) => q.text) }
      : null,
  })
}

/** 回放的响应：形状同 SessionPayload（前端直接用上课的对话组件画），多 replay: true */
export type ReplayPayload = SessionPayload & { replay: true }

/**
 * 放：按会话全貌的形状返回。lesson 是这节课现在的样子（课程表里的状态是学生自己的）；
 * 会话标成已下课，花费一律 0，记忆和下课卡片的 id 是 sample: 开头的假 id（回放里不能改、不能删）。
 */
export function replayPayload(
  r: SampleReplay, courseId: string, lesson: LessonView, at: string, excerpts: { ref: string; source: string }[] = r.excerpts ?? [],
): ReplayPayload {
  const segs = r.plan.segments
  const last = r.turns.reduce((n, t) => (t.role === 'tutor' && t.segment !== undefined ? t.segment : n), 0)
  const turns: TurnView[] = r.turns.map((t) => ({
    seq: t.seq,
    role: t.role,
    action: t.action,
    text: t.text,
    createdAt: at,
    costYuan: 0,
    ...(t.check ? { check: t.check } : {}),
    ...(t.meta ? { meta: t.meta } : {}),
    ...(t.segment !== undefined ? { segment: t.segment } : {}),
    ...(t.checkCard ? { checkCard: t.checkCard } : {}),
    ...(t.openQuestion ? { openQuestion: { id: `sample:q${t.seq}`, text: t.openQuestion.text } } : {}),
    ...(t.gateFor ? { gateFor: t.gateFor } : {}),
  }))
  const finish: FinishWritten | undefined = r.finish
    ? {
        log: r.finish.summary.length || r.finish.performance ? { id: 'sample:log', summary: r.finish.summary, performance: r.finish.performance } : null,
        facts: r.finish.facts.map((x, i) => ({ id: `sample:fact${i + 1}`, kind: x.kind, text: x.text })),
        questions: r.finish.questions.map((text, i) => ({ id: `sample:question${i + 1}`, text })),
        answered: [],
        taughtPointIds: [],
        costYuan: 0,
      }
    : undefined
  const plan: tutor.LessonPlan = { version: 1, lessonId: r.lessonId, segments: segs }
  return {
    replay: true,
    session: {
      id: 'sample-replay',
      courseId,
      lessonId: r.lessonId,
      status: 'finished',
      segment: last,
      segmentKey: segs[last]?.key ?? null,
      end: true,
      costYuan: 0,
      startedAt: at,
      finishedAt: at,
      gate: null,
      progress: null,
    },
    lesson,
    plan,
    recap: { items: r.recap.items, goal: r.recap.goal },
    memories: [],
    examples: r.examples,
    excerpts,
    turns,
    ...(finish ? { finish } : {}),
  }
}
