/**
 * 花费上限（审查 3-3、10-1）：设置页「已花 ¥x / 上限 ¥y [改]」、各处「这次要用的额度不够」旁边的「调高上限」都用这里。
 *
 *   GET /api/llm/budget                → { budgetYuan, spentYuan, source, editable, defaultYuan, minYuan, maxYuan }
 *   PUT /api/llm/budget { budgetYuan } → 同上（存在数据目录，立即生效；环境变量 LLM_BUDGET_YUAN 设了的改不了，409）
 * 额度不够时各接口的错误带 { budget: true, spentYuan, budgetYuan, budgetEditable }；分析、识别任务的失败步骤带 budget: true。
 * 老后端没有这两个接口（404）时：上限从 GET /api/health 的 llm.budgetYuan 读，「改」不显示。
 */
import { ApiError, request } from './client'
import { getHealth, getLlmUsage } from './index'

export interface BudgetInfo {
  budgetYuan: number
  spentYuan: number
  /** environment：启动设置里写死的（这里改不了）；saved：在设置页改过；default：默认值 */
  source: 'environment' | 'saved' | 'default'
  /** 这里能不能改 */
  editable: boolean
  defaultYuan?: number
  minYuan?: number
  maxYuan?: number
}

const PATH = '/api/llm/budget'

export async function getBudget(signal?: AbortSignal): Promise<BudgetInfo> {
  try {
    return await request<BudgetInfo>(PATH, { signal })
  } catch (e) {
    if (!(e instanceof ApiError && (e.status === 404 || e.status === 405))) throw e
    // 老后端：只读
    const [health, usage] = await Promise.all([getHealth(signal), getLlmUsage(undefined, signal)])
    return { budgetYuan: health.llm.budgetYuan, spentYuan: usage.costYuan, source: 'default', editable: false }
  }
}

export async function setBudget(budgetYuan: number): Promise<BudgetInfo> {
  try {
    return await request<BudgetInfo>(PATH, { method: 'PUT', body: { budgetYuan } })
  } catch (e) {
    if (e instanceof ApiError && (e.status === 404 || e.status === 405)) throw new ApiError(e.status, '这个版本还不能在这里改上限')
    throw e
  }
}

/** 错误里的「花费上限」信息：不是额度不够返回 null；后端带了已花、上限、能不能改就一起给 */
export function budgetError(err: unknown): { spentYuan?: number; budgetYuan?: number; editable?: boolean } | null {
  if (!(err instanceof ApiError)) return typeof err === 'string' && /花费上限|额度不够/.test(err) ? {} : null
  const d = (err.data ?? {}) as { budget?: unknown; spentYuan?: unknown; budgetYuan?: unknown; budgetEditable?: unknown }
  if (d.budget !== true && !/花费上限|额度不够/.test(err.message)) return null
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined)
  return { spentYuan: num(d.spentYuan), budgetYuan: num(d.budgetYuan), editable: typeof d.budgetEditable === 'boolean' ? d.budgetEditable : undefined }
}
