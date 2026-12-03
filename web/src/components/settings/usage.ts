/**
 * 花费的小算法（纯函数，web/tests/settings.test.ts 测它）：设置页「花在哪了」把步骤名归成学生能懂的几类；
 * 「调高上限」默认填多少。
 */
import { USAGE_GROUP_LABEL, usageGroupOf } from '../../../../packages/core/src/llm/usage-groups.ts'
import { imeComposing } from '../../lib/ime.ts'
import type { LlmUsageSummary } from '../../api/types.ts'

/** extract_paper:xxx、merge_split#s2 这类带后缀的步骤并到同一类；不认识的（连接测试之类）算「其他」 */
export function usageRows(usage: Pick<LlmUsageSummary, 'bySteps'>): { label: string; costYuan: number }[] {
  const m = new Map<string, number>()
  for (const s of usage.bySteps) {
    const label = USAGE_GROUP_LABEL[usageGroupOf(s.step)]
    m.set(label, (m.get(label) ?? 0) + s.costYuan)
  }
  return Object.values(USAGE_GROUP_LABEL).filter((l) => m.has(l) && (m.get(l)! >= 0.005 || l !== '其他')).map((label) => ({ label, costYuan: m.get(label)! }))
}

/** 调高到多少合适：现在的两倍、或者已花加这次要的再多 ¥2，取大的，取整到元，最少 ¥5；不超过 max */
export function suggestBudget(current: number, spent: number, need = 0, max = 500): number {
  const want = Math.ceil(Math.max(current * 2, spent + need + 2, 5))
  return Math.min(want, max)
}

/** 金额框中确认输入法候选词时继续编辑，普通回车才提交有效的金额。 */
export function shouldSaveBudget(event: { key: string; nativeEvent: Pick<KeyboardEvent, 'isComposing' | 'keyCode'> }, valid: boolean, pending: boolean): boolean {
  return event.key === 'Enter' && !imeComposing(event) && valid && !pending
}
