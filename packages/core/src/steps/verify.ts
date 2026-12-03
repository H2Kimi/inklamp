import type { VerifyResult } from '../math/verify.ts'
import { checkJournal, checkMoney } from './accounting.ts'
import { checkClosure, checkKeys, checkNormal } from './database.ts'
import { checkLogic, checkRadix, checkSigned, checkTruth } from './digital.ts'
import { checkDijkstra, checkMst } from './graphs.ts'
import { clean, checkCount, checkSequence, type Check } from './input.ts'
import { checkAllocation, checkCidr, checkSubnetAddress } from './network.ts'
import { checkBanker, checkPage, checkSchedule } from './operating.ts'
import { checkHash, checkTree } from './sequences.ts'

const checks = {
  '子网地址': checkSubnetAddress, '子网分配': checkAllocation, '路由聚合': checkCidr,
  '进制数': checkRadix, '机器码': checkSigned, '真值列': checkTruth, '逻辑等价': checkLogic,
  '缺页统计': checkPage, '调度均值': checkSchedule, '安全序列': checkBanker,
  '有序数列': checkSequence, '比较次数': checkCount, '散列探测': checkHash, '最短路径表': checkDijkstra,
  '生成树': checkMst, '遍历次序': checkTree, '属性集': checkClosure, '候选码集': checkKeys, '最高范式': checkNormal,
  '借贷分录': checkJournal, '折旧金额': checkMoney,
} satisfies Record<string, Check>

export type StepRule = keyof typeof checks

export function verifyStepsText(value: string, input: string): VerifyResult | null {
  if (!value.startsWith('步骤题·')) return null
  const match = /^步骤题·([^：\n]+)：([^\n]+)(?:\n题设：([^\n]+))?$/.exec(value)
  if (!match || !Object.hasOwn(checks, match[1])) throw new Error('步骤题缺少核对规则或标准结果')
  const normalized = clean(input), [, kind, standard, context = ''] = match
  const reason = normalized ? checks[kind as StepRule](standard, normalized, context) : '请先填写答案。'
  return reason ? { ok: false, normalized, reason } : { ok: true, normalized }
}
