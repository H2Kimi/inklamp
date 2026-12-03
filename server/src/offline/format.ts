import type { AnswerSpec, Confidence, ErrorCause } from '@exam/core/types.ts'

export const SCOPES = { today: '今天的任务', mistakes: '错题', must: '必考考点', all: '全部' } as const
export type Scope = keyof typeof SCOPES
export const MAX_INPUT = 2000
export const MAX_CODE = 32 * 1024
export const MAX_ROWS = 32

export interface PackRef {
  id: string
  courseId: string
  issuedAt: number
}

export interface QuestionRef {
  questionId: string
  pointId: string
}

export interface OfflineItem extends QuestionRef {
  /** 按选择排列的签发凭据，每张占固定长度；没有参考答案时为空。 */
  proofs: string
  point: string
  kind: '换数题' | '往年题' | '资料习题' | '课堂题' | '模拟题' | '自测单'
  stem: string
  options?: string[]
  multiple?: true
  answer: string
  steps?: string[]
  model?: true
  spec?: AnswerSpec
}

export interface OfflinePack extends PackRef {
  courseName: string
  scope: Scope
  items: OfflineItem[]
}

export interface Score extends QuestionRef {
  seal: string
  at: number
  seconds: number
  correct: boolean
  input: string
  confidence: Confidence
  cause?: ErrorCause
}

export interface Report extends PackRef {
  rows: Score[]
}

// 这些顺序属于文件格式。第一种结果是做对，第二种是做错但未选错因，其余依次对应错因。
const confidenceOrder: Confidence[] = ['sure', 'maybe', 'guess']
const causeOrder: ErrorCause[] = ['calc_slip', 'method_wrong', 'concept_confusion', 'memory_gap', 'step_missing', 'misunderstanding', 'transfer_fail']
export const PROOF_LENGTH = 22
export const PROOF_COUNT = confidenceOrder.length * (causeOrder.length + 2)

export function decisionIndex(correct: boolean, confidence: Confidence, cause?: ErrorCause): number {
  const result = correct ? 0 : cause ? 2 + causeOrder.indexOf(cause) : 1
  return confidenceOrder.indexOf(confidence) * (causeOrder.length + 2) + result
}

export function selectedProof(item: OfflineItem, correct: boolean, confidence: Confidence, cause?: ErrorCause): string {
  const start = decisionIndex(correct, confidence, cause) * PROOF_LENGTH
  return item.proofs.slice(start, start + PROOF_LENGTH)
}

const prefix = 'INK1'

// 校验整段文字，便于发现手改、截断或粘贴缺字。每题另有电脑签发的凭据。
function checksum(text: string): string {
  let crc = -1
  for (let i = 0; i < text.length; i++) {
    crc ^= text.charCodeAt(i)
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return ((crc ^ -1) >>> 0).toString(16).padStart(8, '0')
}

export function encodeReport(report: Report): string {
  const bytes = new TextEncoder().encode(JSON.stringify(report))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  const body = btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  return `${prefix}.${body}.${checksum(body)}`
}

export function decodeReport(code: string): unknown {
  if (code.length > MAX_CODE) throw new Error('成绩文字太长，请一次粘贴一段')
  const m = /^INK1\.([A-Za-z0-9_-]+)\.([0-9a-f]{8})$/.exec(code)
  if (!m || checksum(m[1]) !== m[2]) throw new Error('成绩文字不完整或被改过，请从手机重新复制')
  try {
    const binary = atob(m[1].replaceAll('-', '+').replaceAll('_', '/'))
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, ch => ch.charCodeAt(0))))
  } catch {
    throw new Error('读不出成绩，请从手机重新复制')
  }
}

/** 长答案分段复制。每道题始终使用同一张凭据，重叠的两次导出也能去重。 */
export function reportParts(pack: PackRef, scores: Score[]): string[] {
  const { id, courseId, issuedAt } = pack
  const result: string[] = []
  let rows: Score[] = []
  let code = ''
  for (const row of scores) {
    const next = encodeReport({ id, courseId, issuedAt, rows: [...rows, row] })
    if (rows.length && (next.length > 8000 || rows.length >= MAX_ROWS)) {
      result.push(code)
      rows = []
    }
    rows.push(row)
    code = rows.length === 1 ? encodeReport({ id, courseId, issuedAt, rows }) : next
  }
  if (rows.length) result.push(code)
  return result
}
