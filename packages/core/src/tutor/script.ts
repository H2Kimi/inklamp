import { createHash } from 'node:crypto'
import { exampleStepsText, type ExampleSteps } from '../math/steps.ts'
import type { VariantFamilyId } from '../math/families.ts'
import type { LessonSegment, SyllabusLesson } from './types.ts'

export interface LessonScript {
  conclusion: string
  example: string
  misconception: string
  program?: { family: VariantFamilyId; seed: number }
}

export function scriptText(s: LessonScript): string {
  return `结论与定义：${s.conclusion}\n例子：${s.example}\n常见误解：${s.misconception}`
}

/** 重排或改目标后的同名段不能沿用旧稿。母题在导入时重新匹配，不参与位置指纹。 */
export function scriptTarget(l: SyllabusLesson, s: LessonSegment): string {
  return createHash('sha256').update(JSON.stringify([l.id, l.title, l.goal, s.key, s.kind, s.title, s.goal, s.pointIds, s.keywords])).digest('hex')
}

/** 同一种子在新版内核下给出不同数据时，需要重审讲解。 */
export function exampleDigest(example: ExampleSteps): string {
  return createHash('sha256').update(exampleStepsText(example)).digest('hex')
}
