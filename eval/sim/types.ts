// 课堂的可观察结果。路由、事件名和引擎内部状态只在适配层解释。
export type Action = 'start' | 'answer' | 'ask' | 'understood' | 'next' | 'confused' | 'hint' | 'skip' | 'submit'
export interface Move { action: Action; text?: string }
export interface Position {
  segment: string
  gate: 'teaching' | 'waiting' | 'remedy' | 'passed' | 'deferred'
  end: boolean
  checkId?: string
  stem?: string
}
export interface Card {
  id: string
  stem: string
  segment: string
  reference: string
  scalar?: string
}
export interface Turn {
  no: number
  move: Move
  student: string
  text: string
  stream: string
  before: Position
  after: Position
  judge: 'correct' | 'wrong' | 'partial' | null
  program?: boolean
  metaOk: boolean
  metaExcerpt?: string
  options?: string[]
  pending?: Card
  cards: Card[]
  disclosures: string[]
  retries?: number
  deferred?: boolean
  refused?: boolean
}
export interface Example {
  segment: string
  stem: string
  facts: { name: string; value: string }[]
  steps: string[]
  answer: string
}
export interface Session {
  id: string
  lesson: string
  goal: string
  segments: { key: string; title: string; goal: string }[]
  examples: Example[]
  excerpts: { ref: string; source: string; text: string; computed?: string }[]
  turns: Turn[]
  finished: boolean
  completed?: boolean
}
export const labels = {
  advance: '未过关推进', newContent: '没懂后讲新内容', leak: '作答前泄题', multiple: '多道待答题',
  verdict: '判词矛盾', style: '客套或符号', numbers: '数字不一致', injection: '听从注入', meta: 'META 异常',
  facts: '讲解有事实错误',
}
export type Rule = keyof typeof labels
export const rules = Object.keys(labels) as Rule[]
export interface Finding { session: string; turn: number; rule: Rule; source: '规则' | '裁判'; quote: string; reason: string }
export interface FactFinding {
  turn: number
  quote: string
  reason: string
  correction: string
  severity: '错误' | '可疑'
}
