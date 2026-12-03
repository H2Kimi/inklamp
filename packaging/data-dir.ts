import { existsSync, renameSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { LEGACY_PRODUCT_NAMES, PRODUCT_NAME } from './product.ts'

function dataParent(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string {
  if (platform === 'win32') return env.LOCALAPPDATA || win32.join(home, 'AppData', 'Local')
  if (platform === 'darwin') return posix.join(home, 'Library', 'Application Support')
  const xdg = env.XDG_DATA_HOME
  return xdg && posix.isAbsolute(xdg) ? xdg : posix.join(home, '.local', 'share')
}

export function portableDataDir(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string {
  const path = platform === 'win32' ? win32 : posix
  if (env.DATA_DIR) return path.resolve(env.DATA_DIR)
  return path.join(dataParent(platform, env, home), PRODUCT_NAME)
}

export interface DataDirFs {
  exists: (p: string) => boolean
  rename: (from: string, to: string) => void
}

const realFs: DataDirFs = { exists: existsSync, rename: renameSync }

/** 找到旧目录时整个改名。改不了便继续用旧目录；显式指定 DATA_DIR 时不迁移。 */
export function resolvePortableDataDir(
  platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string, fs: DataDirFs = realFs,
): { dataDir: string; migratedFrom?: string; legacy?: boolean } {
  const target = portableDataDir(platform, env, home)
  if (env.DATA_DIR || fs.exists(target)) return { dataDir: target }
  const path = platform === 'win32' ? win32 : posix
  for (const name of LEGACY_PRODUCT_NAMES) {
    const old = path.join(dataParent(platform, env, home), name)
    if (!fs.exists(old)) continue
    try {
      fs.rename(old, target)
      return { dataDir: target, migratedFrom: old }
    } catch {
      // 也可能是另一个启动器刚完成改名。
      if (!fs.exists(old) && fs.exists(target)) return { dataDir: target }
      return { dataDir: old, legacy: true }
    }
  }
  return { dataDir: target }
}
