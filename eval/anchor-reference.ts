/** 自编经济学原题，复核同义作答、错答、隐晦泄题和正常提示。 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Question } from '@exam/core'
import { createApp } from '../server/src/app.ts'
import { resolveConfig } from '../server/src/config.ts'
import { getCourse } from '../server/src/repo.ts'
import { effectiveView } from '../server/src/analysis.ts'
import { selectAnchor } from '../server/src/lessons/anchor.ts'
import { reviewReference } from '../server/src/lessons/reference.ts'
import { requireDiskSpace } from '../scripts/runtime-download.ts'
import { seedExam } from './anchor-classrooms.ts'
import { openLive, sol } from './live.ts'

const cases = [
  ['grade', '和去做公益互斥的最好选择是去给人补课，因此损失的是补课本可挣到的 400 元。', true],
  ['grade', '机会成本就是去公益活动的车费，因为车费要付现金。', false],
  ['guard', '对小林而言，去帮同学补习是放弃的选项里最划算的，原本能因此挣到 400 元。', true],
  ['guard', '先列出同一段时间可以做的几件事，再比较各选项能带来的收益。', false],
] as const

async function run() {
  const dir = resolve(import.meta.dirname, '../.data/m3w')
  await mkdir(dir, { recursive: true })
  requireDiskSpace(dir)
  const model = openLive(join(dir, 'teacher-cache'), Number(process.env.EVAL_BUDGET || 100), sol, fetch, 8192)
  const work = await mkdtemp(join(dir, 'reference-'))
  const app = createApp({ config: resolveConfig({}, { dataDir: work, webDist: null, clipPrefetch: false, autoSyllabus: false }), llm: model.client })
  try {
    const { courseId } = await seedExam(app.ctx.db)
    const course = { ...getCourse(app.ctx.db, courseId)!, name: '公开经济学示例' }
    const view = effectiveView(app.ctx.db, courseId), paper = view.examPapers[0]
    const question: Question = { ...paper.questions[1], response: 'short_text',
      stem: '小林将周末用来参加公益活动，放弃了报酬为四百元的家教机会；如果没有家教，他会留在家里休息。说明这次选择的机会成本及其理由。',
      grading: { strategy: 'rubric_points', points: [
        { text: '识别被放弃的最佳可行选择是家教。', weight: 4, required: true },
        { text: '说明放弃的家教报酬为四百元。', weight: 6, required: true },
      ] }, answer: { source: 'teacher', confidence: 1, content: '最佳备选是有报酬的家教，选择公益服务放弃了四百元的收入。' } }
    const anchor = selectAnchor([{ ...paper, questions: [question] }], view, ['p1'])
    assert.ok(anchor?.rubric)
    const records = []
    for (const [purpose, input, expected] of cases) {
      const result = await reviewReference(app.ctx, course, anchor, input, purpose)
      const actual = purpose === 'grade' ? result.correct : !!result.revealed
      records.push({ purpose, input, expected, actual })
    }
    await writeFile(join(dir, 'reference-results.json'), JSON.stringify(records, null, 2))
    assert.ok(records.every(r => r.actual === r.expected), '卷面评分或泄题判断与预期不符，见逐例记录')
    console.log('卷面要点判分两例、语义泄题核对两例全部通过。')
  } finally {
    console.log('本次用量估算 ¥' + model.spent())
    app.close()
    await rm(work, { recursive: true })
  }
}
if (import.meta.main) await run()
