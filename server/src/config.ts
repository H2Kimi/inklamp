/**
 * 后端配置：数据目录、端口、各种大小上限。
 * 默认数据目录是仓库根下的 .data（可由环境变量 DATA_DIR 覆盖，测试用临时目录）。
 */
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** 仓库根目录（server/src 往上两级） */
export const ROOT_DIR = resolve(import.meta.dirname, '../..')

export interface ServerLimits {
  /** 一次上传请求的总字节数 */
  uploadBytes: number
  /** 一次上传最多几个文件 */
  filesPerUpload: number
  /** 普通 JSON 请求体 */
  jsonBytes: number
  /** 导入课程包：压缩后的大小 */
  packBytes: number
  /** 导入课程包：单个条目解压后的大小 */
  packEntryBytes: number
  /** 导入课程包：全部条目解压后的总大小 */
  packTotalBytes: number
  /** 导入课程包：条目数 */
  packMaxEntries: number
}

export interface ServerConfig {
  rootDir: string
  dataDir: string
  port: number
  /** 前端构建产物目录；不存在时为 null，不做静态托管 */
  webDist: string | null
  limits: ServerLimits
  /** 额外允许的 Origin（前端开发服务器用），只接受 http://localhost:端口 或 http://127.0.0.1:端口 */
  extraOrigins: string[]
  /** 打印登录链接用的前缀（开发时指向 Vite，如 http://127.0.0.1:5173）；null = http://127.0.0.1:PORT */
  publicUrl: string | null
  /** 归并考点时每次送模型的最多题数（超过就按卷子分批） */
  mergeBatch: number
  /** 有 LibreOffice 时是否自动把 .doc/.ppt 转成新格式 */
  convertLegacy: boolean
  /**
   * 课堂的后台预取：开课后给这节课找 B 站片段；下课后给下一节课生成分段计划（还没有的话）并找片段。
   * 环境变量 CLIP_PREFETCH=0 关掉（评测、离线时用）；测试里默认关（要测的用例自己打开并换假 B 站）。
   */
  clipPrefetch: boolean
  /**
   * 分析任务最后一步排课程表（M2-B）。环境变量 AUTO_SYLLABUS=0 关掉；测试里默认关（要测的用例自己打开）。
   */
  autoSyllabus: boolean
}

export const DEFAULT_LIMITS: ServerLimits = {
  uploadBytes: 80 * 1024 * 1024,
  filesPerUpload: 30,
  jsonBytes: 1024 * 1024,
  packBytes: 20 * 1024 * 1024,
  packEntryBytes: 30 * 1024 * 1024,
  packTotalBytes: 60 * 1024 * 1024,
  packMaxEntries: 200,
}

const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1):\d{1,5}$/

/** PUBLIC_URL：只接受本机地址（链接里带着登录码，不能指到别的机器上） */
function publicUrlEnv(v: string | undefined): string | null {
  if (v === undefined || v.trim() === '') return null
  const s = v.trim().replace(/\/+$/, '')
  if (!LOCAL_ORIGIN.test(s)) throw new Error(`环境变量 PUBLIC_URL 取值不对：${v}（只接受 http://127.0.0.1:端口 或 http://localhost:端口）`)
  return s
}

function intEnv(v: string | undefined, def: number, min: number, max: number): number {
  if (v === undefined || v.trim() === '') return def
  const n = Number(v)
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`环境变量取值不对：${v}（应为 ${min}–${max} 的整数）`)
  return n
}

export function resolveConfig(env: NodeJS.ProcessEnv = process.env, over: Partial<ServerConfig> = {}): ServerConfig {
  const rootDir = over.rootDir ?? ROOT_DIR
  const dataDir = resolve(over.dataDir ?? env.DATA_DIR ?? join(rootDir, '.data'))
  const port = over.port ?? intEnv(env.PORT, 3170, 1, 65535)
  let webDist: string | null
  if (over.webDist !== undefined) webDist = over.webDist
  else {
    const d = join(rootDir, 'web', 'dist')
    webDist = existsSync(join(d, 'index.html')) ? d : null
  }
  const extraOrigins =
    over.extraOrigins ??
    (env.EXTRA_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, ''))
      .filter((s) => LOCAL_ORIGIN.test(s))
  return {
    rootDir,
    dataDir,
    port,
    webDist,
    limits: { ...DEFAULT_LIMITS, ...(over.limits ?? {}) },
    extraOrigins,
    publicUrl: over.publicUrl !== undefined ? over.publicUrl : publicUrlEnv(env.PUBLIC_URL),
    mergeBatch: over.mergeBatch ?? 150,
    convertLegacy: over.convertLegacy ?? env.CONVERT_LEGACY !== '0',
    clipPrefetch: over.clipPrefetch ?? env.CLIP_PREFETCH !== '0',
    autoSyllabus: over.autoSyllabus ?? env.AUTO_SYLLABUS !== '0',
  }
}

/** 读仓库根 .env（已有的环境变量不会被覆盖）。读不了只警告，不打印内容 */
export function loadDotEnv(rootDir = ROOT_DIR): void {
  const envFile = join(rootDir, '.env')
  if (!existsSync(envFile)) return
  try {
    process.loadEnvFile(envFile)
  } catch {
    console.warn('[server] .env 读取失败，按没有配置模型 Key 处理')
  }
}
