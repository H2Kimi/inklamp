import { execFileSync } from 'node:child_process'
import { copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import JSZip from 'jszip'
import { connectModel, publicLesson, startBackend, Student } from '../e2e/host.ts'
import { startModel } from '../e2e/fake-model.ts'
import { scratch } from '../e2e/workspace.ts'
import { PACKAGE_VERSION, PRODUCT_NAME } from '../packaging/product.ts'
import { brandMac, brandWindows, makeInstaller, zipStagedApp } from './app-resources.ts'
import { buildWeb, runtimeFiles, runtimeManifest, webLicenses } from './build-portable.ts'
import { filesUnder, isRuntimeSource, missingImports, TARGET_PLATFORMS, type Target } from './package-files.ts'
import { downloadArchive, requireDiskSpace, watchDiskSpace } from './runtime-download.ts'

const ROOT = resolve(import.meta.dirname, '..')
const SCRATCH = join(ROOT, '.data', 'packaging')
const DIST = join(ROOT, 'dist', 'app')
const SHELL = join(ROOT, 'packaging', 'app')
const PRODUCT = `${PRODUCT_NAME}-${PACKAGE_VERSION}`

export function stageApp(root: string, target: Target, webDist: string, destination: string): void {
  mkdirSync(destination, { recursive: true })
  const manifest = { ...runtimeManifest(root), productName: PRODUCT_NAME, main: 'packaging/app/main.ts' }
  writeFileSync(join(destination, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  writeFileSync(join(destination, '第三方许可.txt'), webLicenses(join(root, 'web'), target))
  const license = join(root, 'LICENSE')
  if (existsSync(license)) copyFileSync(license, join(destination, 'LICENSE'))
  const shell = 'packaging/app'
  const icon = target === 'linux-x64' ? 'icons/icon.png' : ''
  const files = [
    ...runtimeFiles(root, target, webDist),
    ...filesUnder(join(root, shell), (path) => isRuntimeSource(path) || path === icon).map((file) => ({ from: join(root, shell, file), to: `${shell}/${file}` })),
  ]
  const missing = missingImports(files)
  if (missing.length) throw new Error(`打进包的代码引用了没打进包的文件（检查 scripts/package-files.ts 的过滤规则）：\n${missing.slice(0, 20).join('\n')}`)
  for (const { from, to } of files) {
    const file = join(destination, to)
    mkdirSync(dirname(file), { recursive: true })
    copyFileSync(from, file)
  }
}

/** 用构建机的 Node 运行包内入口。学生必须能登录、导入公共课并打开有审定稿的第一课。 */
export async function smokeStart(app: string): Promise<void> {
  const data = scratch('e2e-app-')
  const cleanup = new AsyncDisposableStack()
  cleanup.defer(() => rmSync(data, { recursive: true, force: true }))
  try {
    const model = await startModel()
    cleanup.defer(model.close)
    const backend = await startBackend(resolve(app), data, model.origin, true)
    cleanup.defer(backend.close)
    const student = new Student(backend.origin)
    await student.login(backend.link)
    await student.home()
    await connectModel(student, model.origin)
    await publicLesson(student, 'probability', '样本空间')
    console.log('包内实测通过，已登录、导入概率论并打开第一课。')
  } catch (error) {
    throw new Error(`包内学生走查失败，停止出包。${(error as Error).message}`)
  } finally {
    await cleanup.disposeAsync()
  }
}

async function extractElectron(directory: string, target: Target): Promise<void> {
  const { devDependencies } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { devDependencies: { electron: string } }
  const version = `v${devDependencies.electron}`
  const [platform, arch] = TARGET_PLATFORMS[target]
  const archive = await downloadArchive(directory, `https://github.com/electron/electron/releases/download/${version}`, `electron-${version}-${platform}-${arch}.zip`)
  // 发行包已校验，读入压缩内容后释放磁盘空间，再逐个解包并恢复原来的权限位。
  const files = (await JSZip.loadAsync(readFileSync(archive), { createFolders: false })).files
  rmSync(archive)
  const stage = join(directory, 'stage')
  mkdirSync(stage)
  const links: { path: string; target: string }[] = []
  for (const entry of Object.values(files)) {
    const path = join(stage, entry.name)
    const mode = typeof entry.unixPermissions === 'number' ? entry.unixPermissions : 0
    if (entry.dir) mkdirSync(path, { recursive: true, mode: (mode & 0o777) || 0o755 })
    else {
      requireDiskSpace(directory)
      mkdirSync(dirname(path), { recursive: true })
      if ((mode & 0o170000) === 0o120000) {
        const target = await entry.async('string')
        const destination = posix.normalize(posix.join(posix.dirname(entry.name), target))
        if (posix.isAbsolute(target) || destination === '..' || destination.startsWith('../')) throw new Error('Electron 发行包包含越界的链接。')
        links.push({ path, target })
      } else {
        await pipeline(entry.nodeStream('nodebuffer'), watchDiskSpace(directory), createWriteStream(path, { flags: 'wx', mode: (mode & 0o777) || 0o644 }))
      }
    }
  }
  for (const { path, target } of links) symlinkSync(target, path)
}

async function nsisCompiler(scratch: string): Promise<string> {
  const name = 'nsis-bundle-3.13.tar.gz'
  const archive = await downloadArchive(scratch, 'https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis%402.0.4', name, {
    sha256: 'c18e9ad9684cf4c5bbd7b768cbf1b056d40771d7bd9ae1b513346452decf89d2',
  })
  execFileSync('tar', ['-xzf', archive, '-C', scratch], { stdio: 'inherit' })
  rmSync(archive)
  return join(scratch, 'nsis-bundle', process.platform === 'win32' ? 'makensis.cmd' : 'makensis')
}

async function macSigner(scratch: string): Promise<(bundle: string) => void> {
  if (process.platform === 'darwin') {
    return (bundle) => { execFileSync('codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'inherit' }) }
  }
  const arch = { x64: 'x86_64', arm64: 'aarch64' }[process.arch as 'x64' | 'arm64']
  if (process.platform !== 'linux' || !arch) throw new Error('请在 Linux x64 / arm64 或 macOS 上构建苹果版本。')

  const version = '0.29.0'
  const name = `apple-codesign-${version}-${arch}-unknown-linux-musl`
  const archive = await downloadArchive(scratch, `https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign/${version}`, `${name}.tar.gz`, { manifest: 'SHA256SUMS' })
  execFileSync('tar', ['-xzf', archive, '-C', scratch, `${name}/rcodesign`], { stdio: 'inherit' })
  rmSync(archive)
  return (bundle) => {
    // 重新封装后重建临时签名，Apple 芯片可校验机器码。这里没有开发者证书，也不公证。
    execFileSync(join(scratch, name, 'rcodesign'), ['sign', bundle], { stdio: ['ignore', 'ignore', 'pipe'] })
  }
}

async function buildTarget(scratch: string, target: Target, webDist: string, signMac?: (bundle: string) => void) {
  requireDiskSpace(scratch)
  const directory = mkdtempSync(join(scratch, `${target}-`))
  const stage = join(directory, 'stage')
  let output = ''
  const partial = join(directory, 'release.part')
  try {
    await extractElectron(directory, target)
    requireDiskSpace(scratch)
    if (target === 'win-x64') {
      rmSync(join(stage, 'resources', 'default_app.asar'), { force: true })
      stageApp(ROOT, target, webDist, join(stage, 'resources', 'app'))
      await smokeStart(join(stage, 'resources', 'app'))
      const icon = join(SHELL, 'icons', 'icon.ico')
      brandWindows(join(stage, 'electron.exe'), join(stage, `${PRODUCT_NAME}.exe`), icon)
      const payload = join(directory, 'inklamp.zip')
      await zipStagedApp(stage, PRODUCT_NAME, payload)
      rmSync(stage, { recursive: true, force: true })
      try {
        const makensis = await nsisCompiler(directory)
        makeInstaller(makensis, payload, partial, join(SHELL, 'installer.nsi'), icon)
        output = join(DIST, `${PRODUCT}-win-x64-setup.exe`)
      } catch (error) {
        requireDiskSpace(scratch)
        console.warn(`安装程序未生成，改为打包桌面版 ZIP。${error instanceof Error ? error.message : ''}`)
        renameSync(payload, partial)
        output = join(DIST, `${PRODUCT}-win-x64-app.zip`)
      }
    } else {
      const bundle = brandMac(stage, join(SHELL, 'icons', 'icon.icns'))
      const resources = join(bundle, 'Contents', 'Resources')
      rmSync(join(resources, 'default_app.asar'), { force: true })
      stageApp(ROOT, target, webDist, join(resources, 'app'))
      await smokeStart(join(resources, 'app'))
      // 保留 Electron 与 Chromium 的发行许可。
      for (const name of ['LICENSE', 'LICENSES.chromium.html']) {
        const license = join(stage, name)
        if (existsSync(license)) renameSync(license, join(resources, name))
      }
      signMac!(bundle)
      requireDiskSpace(scratch)
      await zipStagedApp(bundle, `${PRODUCT_NAME}.app`, partial)
      output = join(DIST, `${PRODUCT}-${target.replace(/^darwin-/, 'mac-')}.zip`)
    }
    renameSync(partial, output)
    console.log(`已生成 ${output}（${(statSync(output).size / 1024 / 1024).toFixed(2)} MiB）`)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  let scratch: string | undefined
  try {
    const [platform] = process.argv.slice(2)
    if (platform !== 'win' && platform !== 'mac') throw new Error('请用 npm run build:app:win 或 npm run build:app:mac。')
    mkdirSync(SCRATCH, { recursive: true })
    requireDiskSpace(SCRATCH)
    scratch = mkdtempSync(join(SCRATCH, 'app-'))
    mkdirSync(DIST, { recursive: true })
    const webDist = buildWeb(scratch)
    const signer = platform === 'mac' ? await macSigner(scratch) : undefined
    // 先做较大的 Intel 版，避免占用 Apple 芯片版压缩成品的空间时再展开它。
    const targets = platform === 'win' ? ['win-x64'] as const : ['darwin-x64', 'darwin-arm64'] as const
    for (const target of targets) await buildTarget(scratch, target, webDist, signer)
  } catch (error) {
    console.error(`桌面版构建失败。${error instanceof Error ? error.message : ''}`)
    process.exitCode = 1
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true })
  }
}
