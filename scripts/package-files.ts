import { readdirSync, readFileSync } from 'node:fs'
import { join, posix } from 'node:path'

export const TARGET_PLATFORMS = {
  'win-x64': ['win32', 'x64'],
  'linux-x64': ['linux', 'x64'],
  'darwin-arm64': ['darwin', 'arm64'],
  'darwin-x64': ['darwin', 'x64'],
} as const

export type Target = keyof typeof TARGET_PLATFORMS

interface LockEntry {
  version?: string
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
  link?: boolean
  resolved?: string
  dev?: boolean
  os?: string[]
  cpu?: string[]
  libc?: string[]
}

export interface Lockfile {
  packages: Record<string, LockEntry>
}

function depPath(entries: Lockfile['packages'], owner: string, dependency: string): string | undefined {
  for (let dir = owner || '.'; ; dir = posix.dirname(dir)) {
    if (posix.basename(dir) !== 'node_modules') {
      const candidate = posix.join(dir, 'node_modules', dependency)
      if (entries[candidate]) return candidate
    }
    if (dir === '.') return undefined
  }
}

function allowed(list: string[] | undefined, value: string): boolean {
  if (!list) return true
  return !list.includes(`!${value}`) && (list.every((item) => item.startsWith('!')) || list.includes(value))
}

/** 按锁文件的实际安装位置遍历依赖，保留嵌套版本，跳过开发依赖和不适用的可选包。 */
export function productionPackages(lock: Lockfile, roots: readonly string[], target: Target): string[] {
  const { packages } = lock
  const [platform, arch] = TARGET_PLATFORMS[target]
  const pending = [...roots]
  const seen = new Set(roots)
  const result = new Set<string>()
  for (const owner of pending) {
    const entry = packages[owner]
    if (!entry) throw new Error(`锁文件缺少 ${owner || '根项目'}。`)
    const optional = new Set(Object.keys(entry.optionalDependencies ?? {}))
    for (const [name, meta] of Object.entries(entry.peerDependenciesMeta ?? {})) {
      if (meta.optional) optional.add(name)
    }
    const dependencies = { ...entry.peerDependencies, ...entry.dependencies, ...entry.optionalDependencies }
    for (const name of Object.keys(dependencies)) {
      const path = depPath(packages, owner, name)
      if (path) {
        const dep = packages[path]
        if (!dep.dev && allowed(dep.os, platform) && allowed(dep.cpu, arch) && allowed(dep.libc, platform === 'linux' ? 'glibc' : '')) {
          if (dep.link) {
            if (!dep.resolved || !roots.includes(dep.resolved)) throw new Error(`锁文件里的工作区依赖 ${name} 需要加入便携包。`)
            continue
          }
          if (!seen.has(path)) {
            seen.add(path)
            pending.push(path)
            result.add(path)
          }
          continue
        }
      }
      if (!optional.has(name)) throw new Error(`锁文件缺少适用于 ${target} 的生产依赖 ${name}（${owner || '根项目'}）。`)
    }
  }
  return [...result].sort()
}

const excluded = new Set(['test', 'tests', '__tests__', '__fixtures__', 'fixtures', 'testing', 'eval', 'docs', 'examples', 'coverage', 'node_modules'])
/**
 * 测试文件只认 x.test.ts、x.spec.js 这种写法。不要按「名字里带 spec / test」排除：
 * packages/core/src/plot/spec.ts 是正经源码（M3-G），曾因此没打进包，装好的 App 一启动就崩（12-02 用户 Mac 实测）。
 */
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/

export function isPackageContent(name: string): boolean {
  const lower = name.toLowerCase()
  return !lower.startsWith('.') && !excluded.has(lower) && !TEST_FILE.test(lower)
}

/** 只给测试用的辅助文件（test-helpers.ts、test-support.ts、test-fixtures.ts、fake-llm.ts），运行时代码不引用它们 */
const TEST_ONLY = /^(test-[\w-]+|fake-llm)\.ts$/

export function isRuntimeSource(path: string): boolean {
  const parts = path.split(/[/\\]/)
  return parts.every(isPackageContent) && /\.(ts|json)$/.test(path) && !path.endsWith('.d.ts') && !TEST_ONLY.test(parts.at(-1) ?? '')
}

const LOCAL_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"](\.\.?\/[^'"?#]+)/g

/**
 * 打进包的 .ts 用相对路径引用的文件，必须也在包里。返回缺的「谁 → 引用了什么」。
 * 本机能跑不代表装好的 App 能跑：文件过滤规则一误伤，后端加载时就找不到模块。
 */
export function missingImports(files: Iterable<{ from: string; to: string }>): string[] {
  const list = [...files]
  const have = new Set(list.map((f) => f.to))
  const missing: string[] = []
  for (const { from, to } of list) {
    if (!to.endsWith('.ts') || to.endsWith('.d.ts') || to.split('/').includes('node_modules')) continue
    for (const m of readFileSync(from, 'utf8').matchAll(LOCAL_IMPORT)) {
      const target = posix.normalize(posix.join(posix.dirname(to), m[1]))
      if (!have.has(target)) missing.push(`${to} → ${m[1]}`)
    }
  }
  return missing
}

export function isDependencyFile(path: string): boolean {
  const name = posix.basename(path)
  return isPackageContent(name) && !/\.(map|[cm]?ts|tsbuildinfo)$/i.test(name) && !/^(readme|changelog|history)(\.|$)/i.test(name)
}

export function filesUnder(root: string, include: (path: string) => boolean, relative = ''): string[] {
  const files: string[] = []
  for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
    if (!isPackageContent(entry.name)) continue
    const path = posix.join(relative, entry.name)
    if (entry.isDirectory()) files.push(...filesUnder(root, include, path))
    else if (entry.isFile() && include(path)) files.push(path)
  }
  return files
}
