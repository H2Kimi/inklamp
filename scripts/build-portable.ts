import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, cpSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import JSZip from 'jszip'
import { NODE_VERSION, PACKAGE_VERSION, PRODUCT_NAME } from '../packaging/product.ts'
import { filesUnder, isDependencyFile, isRuntimeSource, missingImports, productionPackages, TARGET_PLATFORMS, type Lockfile, type Target } from './package-files.ts'
import { downloadRuntime } from './runtime-download.ts'

const ROOT = resolve(import.meta.dirname, '..')
const CACHE = join(ROOT, '.data', 'packaging')
const WEB = join(ROOT, 'web')

type Runtime = { node: Buffer; license: Buffer }
type Platform = (typeof TARGET_PLATFORMS)[Target][0]

const LAUNCHERS = {
  win32: { template: 'start-windows.cmd', name: '启动.cmd' },
  linux: { template: 'start-linux.sh', name: '启动.sh' },
  darwin: { template: 'start-macos.command', name: '启动.command' },
} as const

const WEB_SKIP = new Set(['node_modules', 'dist', 'tests', '.tsbuild', 'tsconfig.app.json', 'tsconfig.node.json'])

export function buildWeb(scratch: string): string {
  const web = join(scratch, 'web')
  mkdirSync(web)
  // web/ 下除依赖、产物、测试和下面单独改写的两个 tsconfig 外全部复制（离线阅读器在 web/offline/，以后新加的目录也不会漏）
  for (const name of readdirSync(WEB)) {
    if (WEB_SKIP.has(name)) continue
    cpSync(join(WEB, name), join(web, name), { recursive: true })
  }
  // web 的依赖可与其他工作区共用。本次编译的增量文件和临时文件都留在构建目录。
  for (const name of ['tsconfig.app.json', 'tsconfig.node.json']) {
    const source = readFileSync(join(WEB, name), 'utf8')
    writeFileSync(join(web, name), source.replaceAll('./node_modules/.tmp/', './.tsbuild/'))
  }
  symlinkSync(join(WEB, 'node_modules'), join(web, 'node_modules'), 'junction')
  // 前端直接引用了 packages/ 和 server/ 里的纯函数和类型（如离线练习包格式、备份偏好），也会往上找到根目录 node_modules 里的
  // @exam/core、unpdf：和在仓库里构建时一样，三个都链接过来
  // 离线阅读器还把根目录的 LICENSE 打进页面（许可声明）
  for (const name of ['packages', 'server', 'node_modules']) symlinkSync(join(ROOT, name), join(scratch, name), 'junction')
  copyFileSync(join(ROOT, 'LICENSE'), join(scratch, 'LICENSE'))
  const npm = process.env.npm_execpath
  const args = ['run', 'build', '--', '--configLoader', 'native']
  execFileSync(npm ? process.execPath : 'npm', npm ? [npm, ...args] : args, { cwd: web, stdio: 'inherit' })
  const built = join(web, 'dist')
  if (!existsSync(join(built, 'index.html'))) throw new Error('前端构建没有生成首页。')
  return built
}

async function readNode(archive: string, target: Target, scratch: string): Promise<Runtime> {
  const release = `node-v${NODE_VERSION}-${target}`
  if (target === 'win-x64') {
    const official = await JSZip.loadAsync(readFileSync(archive))
    const node = official.file(`${release}/node.exe`)
    const license = official.file(`${release}/LICENSE`)
    if (!node || !license) throw new Error('Node 压缩包缺少运行时或许可证。')
    return { node: await node.async('nodebuffer'), license: await license.async('nodebuffer') }
  }
  execFileSync('tar', ['-xJf', archive, '-C', scratch, `${release}/bin/node`, `${release}/LICENSE`], { stdio: 'inherit' })
  const extracted = join(scratch, release)
  const runtime = { node: readFileSync(join(extracted, 'bin', 'node')), license: readFileSync(join(extracted, 'LICENSE')) }
  rmSync(extracted, { recursive: true, force: true })
  return runtime
}

function locked(root: string): Lockfile {
  return JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as Lockfile
}

function installed(root: string, lock: Lockfile, path: string): string {
  const directory = join(root, path)
  const manifest = join(directory, 'package.json')
  if (!existsSync(manifest)) throw new Error(`当前工作区缺少锁定的依赖 ${path}。`)
  const { version } = JSON.parse(readFileSync(manifest, 'utf8')) as { version?: string }
  if (version !== lock.packages[path].version) throw new Error(`已装依赖 ${path} 的版本与锁文件不一致。`)
  return directory
}

export function webLicenses(web: string, target: Target): string {
  const lock = locked(web)
  const notices = ['前端包含以下第三方依赖的许可与说明。']
  for (const path of productionPackages(lock, [''], target)) {
    const directory = installed(web, lock, path)
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as { name: string; license?: string }
    const files = readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isFile() && /^(licen[sc]e|copying|notice|ofl)([._-]|$)/i.test(entry.name))
    notices.push(`${manifest.name} ${lock.packages[path].version} (${manifest.license ?? '见许可原文'})`)
    for (const file of files) notices.push(readFileSync(join(directory, file.name), 'utf8').trim())
  }
  return `${notices.join('\n\n')}\n`
}

/** 自引用包名复用 @exam/core 导入，实际 TS 文件继续留在 node_modules 之外。 */
export function runtimeManifest(root: string) {
  const core = JSON.parse(readFileSync(join(root, 'packages/core/package.json'), 'utf8')) as { name: string; exports: Record<string, string> }
  const exports = Object.fromEntries(Object.entries(core.exports).map(([key, value]) => [key, `./packages/core/${value.replace(/^\.\//, '')}`]))
  return { name: core.name, version: PACKAGE_VERSION, private: true, type: 'module', exports }
}

/** 两种发行包共用后端、前端构建产物和锁定的生产依赖。 */
export function* runtimeFiles(root: string, target: Target, webDist: string) {
  const lock = locked(root)
  for (const directory of ['server/src', 'packages/core/src', 'packaging']) {
    for (const path of filesUnder(join(root, directory), isRuntimeSource)) {
      if (directory !== 'packaging' || !path.startsWith('app/')) yield { from: join(root, directory, path), to: `${directory}/${path}` }
    }
  }
  // 随程序发的数据文件（M2-F 的示例课程包）：server/assets/ 整个带上，和 server/src/ 同级（代码按相对路径找）
  const assets = join(root, 'server', 'assets')
  if (existsSync(assets)) for (const path of filesUnder(assets, () => true)) yield { from: join(assets, path), to: `server/assets/${path}` }
  for (const directory of productionPackages(lock, ['server', 'packages/core'], target)) {
    for (const path of filesUnder(installed(root, lock, directory), isDependencyFile)) {
      yield { from: join(root, directory, path), to: `${directory}/${path}` }
    }
  }
  for (const path of filesUnder(webDist, (path) => !path.endsWith('.map'))) yield { from: join(webDist, path), to: `web/dist/${path}` }
}

const GUIDES = { win32: 'guide-windows.txt', darwin: 'guide-macos.txt', linux: 'guide-linux.txt' } as const

/**
 * 包里的「使用说明.txt」：开头 5 步给学生（解压、双击「启动」、别关窗口、接上 AI、下次再双击），
 * 数据位置、升级、卸载放在后面的「其他」。docs/INSTALL-*.md 的便携版一节有同样的 5 步（scripts/student-guide.test.ts 核对）。
 * Windows 记事本要 BOM 和 CRLF。
 */
export function studentGuide(root: string, platform: Platform): string {
  const text = readFileSync(join(root, 'packaging', GUIDES[platform]), 'utf8').replaceAll('@PRODUCT_NAME@', PRODUCT_NAME)
  return platform === 'win32' ? '\ufeff' + text.replace(/\r?\n/g, '\r\n') : text
}

export function portableZip(root: string, target: Target, runtime: Runtime, webDist: string): NodeJS.ReadableStream {
  const bundle = new JSZip()
  const zip = bundle.folder(`${PRODUCT_NAME}-${PACKAGE_VERSION}`)!
  const [platform] = TARGET_PLATFORMS[target]
  const win = platform === 'win32'
  const { template, name } = LAUNCHERS[platform]
  const executable = { unixPermissions: 0o100755 }
  zip.file(win ? 'node.exe' : 'node', runtime.node, executable)
  const launcher = readFileSync(join(root, 'packaging', template), 'utf8').replaceAll('@NODE_VERSION@', NODE_VERSION)
  zip.file(name, launcher.replace(/\r?\n/g, win ? '\r\n' : '\n'), executable)
  zip.file('使用说明.txt', studentGuide(root, platform))
  const license = join(root, 'LICENSE')
  if (existsSync(license)) {
    zip.file('LICENSE', readFileSync(license))
    zip.file('LICENSE-Node.js', runtime.license)
  } else {
    zip.file('LICENSE', runtime.license)
  }
  zip.file('第三方许可.txt', webLicenses(join(root, 'web'), target))

  zip.file('package.json', JSON.stringify(runtimeManifest(root), null, 2) + '\n')
  const files = [...runtimeFiles(root, target, webDist)]
  const missing = missingImports(files)
  if (missing.length) throw new Error(`打进包的代码引用了没打进包的文件（检查 scripts/package-files.ts 的过滤规则）：\n${missing.slice(0, 20).join('\n')}`)
  for (const { from, to } of files) zip.file(to, readFileSync(from))
  return bundle.generateNodeStream({ type: 'nodebuffer', streamFiles: true, platform: 'UNIX', compression: 'DEFLATE' })
}

async function buildTarget(target: Target, scratch: string, webDist: string): Promise<void> {
  const archive = await downloadRuntime(join(CACHE, 'node'), target)
  const runtime = await readNode(archive, target, scratch)
  const suffix = target.replace(/^darwin-/, 'mac-')
  const out = join(ROOT, 'dist', `${PRODUCT_NAME}-${PACKAGE_VERSION}-${suffix}.zip`)
  mkdirSync(join(ROOT, 'dist'), { recursive: true })
  const partial = `${out}.${randomUUID()}.part`
  try {
    await pipeline(portableZip(ROOT, target, runtime, webDist), createWriteStream(partial, { flags: 'wx' }))
    renameSync(partial, out)
  } finally {
    rmSync(partial, { force: true })
  }
  console.log(`已生成 ${out}（${(statSync(out).size / 1024 / 1024).toFixed(2)} MiB）`)
  if (!existsSync(join(ROOT, 'LICENSE'))) console.log('仓库根目录没有项目 LICENSE，本包的 LICENSE 是 Node.js 的许可。')
}

async function build(targets: Target[]): Promise<void> {
  mkdirSync(CACHE, { recursive: true })
  const scratch = mkdtempSync(join(CACHE, 'build-'))
  try {
    const webDist = buildWeb(scratch)
    if (targets.some((target) => TARGET_PLATFORMS[target][0] !== 'darwin')) {
      const output = join(WEB, 'dist')
      rmSync(output, { recursive: true, force: true })
      cpSync(webDist, output, { recursive: true })
    }
    for (const target of targets) await buildTarget(target, scratch, webDist)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const targets = process.argv.slice(2)
  try {
    if (!targets.length || !targets.every((target): target is Target => Object.hasOwn(TARGET_PLATFORMS, target))) {
      throw new Error('请用 npm run build:win、npm run build:linux 或 npm run build:mac。')
    }
    await build(targets)
  } catch (error) {
    console.error(`便携包构建失败。${error instanceof Error ? error.message : ''}`)
    process.exitCode = 1
  }
}
