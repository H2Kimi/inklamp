/**
 * 模型花费上限（M2 合并后补的第 3 项，审查 3-3、10-1）：
 * - 环境变量 LLM_BUDGET_YUAN 优先（设置页改不了，要改启动设置）；没设时读数据目录里存的（app.db 的 meta 表，
 *   键 llm_budget_yuan，设置页改的就是它）；都没有用默认 ¥2。0 表示只走缓存（只能用环境变量设）。
 * - 设置页 GET / PUT /api/llm/budget 查看、修改；改了立即对之后的模型请求生效（共用的 LlmBudget.setLimit）。
 * - 额度不够时各接口的错误统一带 { budget: true, spentYuan, budgetYuan, budgetEditable }，前端据此给「调高上限」。
 */
import { llm as llmMod } from '@exam/core'
import type { AppContext } from './context.ts'
import type { Db } from './db.ts'
import { ApiError } from './errors.ts'
import { getMeta, setMeta, totalLlmCost } from './repo.ts'
import { run } from './db.ts'

export const DEFAULT_BUDGET_YUAN = 2
/** 设置页能设的范围（元） */
export const MIN_BUDGET_YUAN = 0.01
export const MAX_BUDGET_YUAN = 500
const META_KEY = 'llm_budget_yuan'

export type BudgetSource = 'environment' | 'saved' | 'default'

/** 环境变量里有效的上限；空值、无效值为 undefined（无效值按默认算，和以前一样） */
export function envBudget(env: NodeJS.ProcessEnv): number | undefined {
  const raw = env.LLM_BUDGET_YUAN?.trim()
  if (!raw) return undefined
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : undefined
}

/** 设置页存下的上限 */
export function savedBudget(db: Db): number | undefined {
  const raw = getMeta(db, META_KEY)
  if (raw === null || raw === undefined) return undefined
  const n = Number(raw)
  return Number.isFinite(n) && n >= MIN_BUDGET_YUAN && n <= MAX_BUDGET_YUAN ? n : undefined
}

export function budgetSetting(env: NodeJS.ProcessEnv, db?: Db): { budgetYuan: number; source: BudgetSource } {
  const fromEnv = envBudget(env)
  if (fromEnv !== undefined) return { budgetYuan: fromEnv, source: 'environment' }
  const saved = db ? savedBudget(db) : undefined
  if (saved !== undefined) return { budgetYuan: saved, source: 'saved' }
  return { budgetYuan: DEFAULT_BUDGET_YUAN, source: 'default' }
}

/** 解析设置页提交的上限：数字（元，保留两位小数）或 null（回到默认） */
export function parseBudgetInput(body: unknown): number | null {
  const value = body && typeof body === 'object' ? (body as { budgetYuan?: unknown }).budgetYuan : undefined
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new ApiError(400, '请填一个金额，例如 5。')
  const yuan = Math.round(value * 100) / 100
  if (yuan < MIN_BUDGET_YUAN || yuan > MAX_BUDGET_YUAN) throw new ApiError(400, `上限要在 ¥${MIN_BUDGET_YUAN} 到 ¥${MAX_BUDGET_YUAN} 之间。`)
  return yuan
}

export function writeBudget(db: Db, yuan: number | null): void {
  if (yuan === null) run(db, 'DELETE FROM meta WHERE key = ?', META_KEY)
  else setMeta(db, META_KEY, String(yuan))
}

export interface BudgetStatus {
  /** 当前上限（元） */
  budgetYuan: number
  /** 这个数据目录累计花了多少（元，估算） */
  spentYuan: number
  source: BudgetSource
  /** 设置页能不能改（环境变量设的不能） */
  editable: boolean
  defaultYuan: number
  minYuan: number
  maxYuan: number
}

export function budgetStatus(ctx: AppContext, env: NodeJS.ProcessEnv): BudgetStatus {
  const { budgetYuan, source } = budgetSetting(env, ctx.db)
  return {
    budgetYuan, spentYuan: Math.round(totalLlmCost(ctx.db) * 10000) / 10000, source, editable: source !== 'environment',
    defaultYuan: DEFAULT_BUDGET_YUAN, minYuan: MIN_BUDGET_YUAN, maxYuan: MAX_BUDGET_YUAN,
  }
}

/**
 * 额度不够时错误响应里多带的字段（课堂、助教、答案和思路、排课、识别、测试连接）。
 * neededYuan：这次请求要预留的额度（元，估算；识别时是报价），前端「调高上限」建议值用；不知道时不带。
 */
export function budgetErrorExtra(ctx: AppContext | undefined, e: { spentYuan: number; budgetYuan: number; neededYuan?: number }): {
  budget: true; spentYuan: number; budgetYuan: number; budgetEditable: boolean; neededYuan?: number
} {
  const round = (n: number) => Math.round(n * 10000) / 10000
  return {
    budget: true,
    spentYuan: round(e.spentYuan),
    budgetYuan: e.budgetYuan,
    budgetEditable: ctx?.llmInfo.budgetSource !== 'environment',
    ...(e.neededYuan && e.neededYuan > 0 ? { neededYuan: round(e.neededYuan) } : {}),
  }
}

/** BudgetExceededError → 402 { error: 这次要用的额度不够（已花 ¥x / 上限 ¥y）, budget: true, … } */
export function budgetApiError(ctx: AppContext | undefined, e: llmMod.BudgetExceededError, status = 402): ApiError {
  return new ApiError(status, e.message, budgetErrorExtra(ctx, e))
}
