export type CodeLanguage = 'c' | 'python'
export type CodeKind = 'output' | 'fill' | 'function' | 'program'

export interface CodeQuestion {
  questionId: string
  language: CodeLanguage
  kind: CodeKind
  stem: string
  /** 读输出的程序、带空的模板或学生可以接着写的起始代码。 */
  starter: string
  sampleInput: string
  blanks?: number
}

export interface CodeVariant {
  question: CodeQuestion
  inputs: string[]
  reference: string
  /** 函数题的调用程序。接在学生代码之后，保留学生写的行号。 */
  driver?: string
}

export type RunStatus = 'ok' | 'syntax' | 'runtime' | 'timeout' | 'memory' | 'output' | 'restricted' | 'stack' | 'unsupported'

export interface RunResult {
  status: RunStatus
  stdout: string
  message?: string
  line?: number
}

export const CODE_LIMITS = {
  codeBytes: 24 * 1024,
  inputBytes: 8 * 1024,
  outputBytes: 16 * 1024,
  cases: 8,
  timeMs: 2000,
} as const
