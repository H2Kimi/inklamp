/**
 * 老格式（.doc / .ppt / .wps / .dps / .rtf）转换：调用本机 LibreOffice（soffice --headless）。
 * 没装 LibreOffice 或转换失败时返回 null，由调用方提示用户自己另存为 docx/pptx 或导出 PDF。
 */
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/** 老格式扩展名 → 目标格式 */
const TARGET: Record<string, string> = {
  '.doc': 'docx',
  '.dot': 'docx',
  '.wps': 'docx',
  '.rtf': 'docx',
  '.ppt': 'pptx',
  '.pps': 'pptx',
  '.pot': 'pptx',
  '.dps': 'pptx',
}

const CANDIDATES = [
  '/usr/bin/soffice',
  '/usr/local/bin/soffice',
  '/usr/bin/libreoffice',
  '/opt/libreoffice/program/soffice',
  '/snap/bin/libreoffice',
  '/Applications/LibreOffice.app/Contents/MacOS/soffice',
  'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
  'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
]

/** 找本机的 soffice：环境变量 SOFFICE_PATH → 常见安装位置 → PATH */
export function findSoffice(): string | null {
  const env = process.env.SOFFICE_PATH
  if (env && existsSync(env)) return env
  for (const c of CANDIDATES) if (existsSync(c)) return c
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue
    for (const name of ['soffice', 'libreoffice', 'soffice.exe']) {
      const p = join(dir, name)
      if (existsSync(p)) return p
    }
  }
  return null
}

function run(cmd: string, args: string[], timeoutMs: number): Promise<{ ok: boolean; stderr: string }> {
  return new Promise((done) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, _stdout, stderr) => {
      done({ ok: !err, stderr: String(stderr ?? '') })
    })
  })
}

/**
 * 把老格式转成 docx/pptx，返回新文件路径；没有 soffice 或失败返回 null。
 * 每次用独立的临时用户配置目录，避免和用户正开着的 LibreOffice 抢锁、也能并发转换。
 */
export async function convertLegacyOffice(
  path: string,
  outDir: string,
  opts: { timeoutMs?: number; sofficePath?: string; target?: string } = {},
): Promise<string | null> {
  const soffice = opts.sofficePath ?? findSoffice()
  if (!soffice) return null
  const src = resolve(path)
  if (!existsSync(src)) return null
  const ext = extname(src).toLowerCase()
  const target = opts.target ?? TARGET[ext]
  if (!target) return null
  const out = resolve(outDir)
  mkdirSync(out, { recursive: true })
  const profile = mkdtempSync(join(tmpdir(), 'exam-soffice-'))
  try {
    const args = [
      `-env:UserInstallation=${pathToFileURL(profile).href}`,
      '--headless',
      '--norestore',
      '--nolockcheck',
      '--convert-to',
      target,
      '--outdir',
      out,
      src,
    ]
    const started = Date.now()
    await run(soffice, args, opts.timeoutMs ?? 80_000)
    const produced = join(out, `${basename(src, extname(src))}.${target}`)
    if (!existsSync(produced)) return null
    const st = statSync(produced)
    // 目录里可能本来就有同名旧文件：必须是这次新写出来的
    if (st.size === 0 || st.mtimeMs < started - 2000) return null
    return produced
  } finally {
    rmSync(profile, { recursive: true, force: true })
  }
}
