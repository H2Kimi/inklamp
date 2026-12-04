import { execFileSync } from 'node:child_process'
import { copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, posix, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import JSZip from 'jszip'
import { connectModel, publicLesson, startBackend, Student } from '../e2e/host.ts'
import { startModel } from '../e2e/fake-model.ts'
import { PACKAGE_VERSION, PRODUCT_NAME } from '../packaging/product.ts'
import { brandMac, brandWindows, makeInstaller, zipStagedApp, type NsisCompiler } from './app-resources.ts'
import { buildWeb, runtimeFiles, runtimeManifest, webLicenses } from './build-portable.ts'
import { filesUnder, isRuntimeSource, missingImports, TARGET_PLATFORMS, type Target } from './package-files.ts'
import { downloadArchive, requireDiskSpace, watchDiskSpace } from './runtime-download.ts'

const ROOT = resolve(import.meta.dirname, '..')
const SCRATCH = resolve(process.env.INKLAMP_BUILD_TEMP || join(ROOT, '.data', 'packaging'))
const DIST = resolve(process.env.INKLAMP_BUILD_OUTPUT || join(ROOT, 'dist', 'app'))
const SHELL = join(ROOT, 'packaging', 'app')
const PRODUCT = `${PRODUCT_NAME}-${PACKAGE_VERSION}`
const ICON = join(SHELL, 'icons', 'icon.ico')
const INSTALL_SCRIPT = join(SHELL, 'installer.nsi')
const SETUP = `${PRODUCT}-win-x64-setup.exe`
const MAIN_EXE = `${PRODUCT_NAME}.exe`
const UNINSTALLER = '卸载.exe'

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
  mkdirSync(SCRATCH, { recursive: true })
  const data = mkdtempSync(join(SCRATCH, 'e2e-app-'))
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

async function nsisCompiler(scratch: string): Promise<NsisCompiler> {
  const name = 'nsis-bundle-3.13.tar.gz'
  const archive = await downloadArchive(scratch, 'https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis%402.0.4', name, {
    sha256: 'c18e9ad9684cf4c5bbd7b768cbf1b056d40771d7bd9ae1b513346452decf89d2',
  })
  const plugins = 'nsis-bundle/windows/Plugins/x86-unicode'
  const systemCompiler = process.env.MAKENSIS
  // 发行机用 apt 的编译器。发行版没有 nsisunz，只从已校验的工具包取这一枚 Unicode 插件。
  execFileSync('tar', ['-xzf', archive, '-C', scratch, ...(systemCompiler ? [`${plugins}/nsisunz.dll`] : [])], { stdio: 'inherit' })
  rmSync(archive)
  if (systemCompiler) return { executable: systemCompiler, pluginDirectory: join(scratch, plugins) }
  return { executable: join(scratch, 'nsis-bundle', process.platform === 'win32' ? 'makensis.cmd' : 'makensis') }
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

async function stageWindows(directory: string, webDist: string, executable: string): Promise<void> {
  const app = join(directory, 'app')
  stageApp(ROOT, 'win-x64', webDist, app)
  await smokeStart(app)
  await extractElectron(directory, 'win-x64')
  const stage = join(directory, 'stage')
  rmSync(join(stage, 'resources', 'default_app.asar'), { force: true })
  renameSync(app, join(stage, 'resources', 'app'))
  brandWindows(join(stage, 'electron.exe'), executable, ICON)
}

async function prepareWindows(work: string, scratch: string): Promise<void> {
  // 独占新目录，防止混用上次签名或清除使用者已有的文件。
  mkdirSync(work)
  try {
    const unsigned = join(work, 'unsigned')
    mkdirSync(unsigned)
    const compiler = await nsisCompiler(scratch)
    const file = join(unsigned, UNINSTALLER)
    makeInstaller(compiler, '', join(scratch, 'export.exe'), INSTALL_SCRIPT, ICON, { mode: 'export', file })
    if (!statSync(file).isFile()) throw new Error('NSIS 未交出卸载程序。')
    await stageWindows(work, buildWeb(scratch), join(unsigned, MAIN_EXE))
  } catch (error) {
    rmSync(work, { recursive: true, force: true })
    throw error
  }
}

export async function packWindowsPayload(work: string, source: 'unsigned' | 'signed') {
  const ready = join(work, `${PRODUCT}-${source}`)
  const files = { payload: join(ready, 'inklamp.zip'), uninstaller: join(ready, UNINSTALLER) }
  if (existsSync(ready)) return files

  const stage = join(work, 'stage')
  const manifest = JSON.parse(readFileSync(join(stage, 'resources/app/package.json'), 'utf8'))
  if (manifest.version !== PACKAGE_VERSION || manifest.productName !== PRODUCT_NAME) throw new Error('打程序和打安装器的源码版本不一致。')
  const inputs = join(work, source)
  for (const name of [MAIN_EXE, UNINSTALLER]) {
    if (!existsSync(join(inputs, name)) || !statSync(join(inputs, name)).isFile()) throw new Error(`缺少本次封装的文件：${name}`)
  }

  const partial = mkdtempSync(join(work, 'pack-'))
  try {
    copyFileSync(join(inputs, UNINSTALLER), join(partial, UNINSTALLER))
    const packing = join(partial, 'stage')
    // 压缩会逐个释放暂存文件。先独占整棵目录，压缩失败后须重新 prepare，避免重试打出缺文件的包。
    renameSync(stage, packing)
    renameSync(join(inputs, MAIN_EXE), join(packing, MAIN_EXE))
    await zipStagedApp(packing, PRODUCT_NAME, join(partial, 'inklamp.zip'))
    rmSync(packing, { recursive: true, force: true })
    // 两份原件一起就绪。NSIS 失败后重试仍用同一对文件。
    renameSync(partial, ready)
    return files
  } finally {
    rmSync(partial, { recursive: true, force: true })
  }
}

async function assembleWindows(work: string, scratch: string, source: 'unsigned' | 'signed'): Promise<void> {
  const compiler = await nsisCompiler(scratch)
  const { payload, uninstaller } = await packWindowsPayload(work, source)
  const destination = mkdtempSync(join(DIST, 'setup-'))
  try {
    const partial = join(destination, SETUP)
    makeInstaller(compiler, payload, partial, INSTALL_SCRIPT, ICON, { mode: 'embed', file: uninstaller })
    renameSync(partial, join(DIST, SETUP))
    console.log(`已生成 ${join(DIST, SETUP)}`)
  } finally {
    rmSync(destination, { recursive: true, force: true })
  }
}

async function buildTarget(scratch: string, target: Target, webDist: string, signMac?: (bundle: string) => void) {
  requireDiskSpace(scratch)
  const directory = mkdtempSync(join(scratch, `${target}-`))
  const stage = join(directory, 'stage')
  let output = ''
  const partial = join(directory, 'release.part')
  try {
    if (target === 'win-x64') {
      await stageWindows(directory, webDist, join(stage, MAIN_EXE))
      const payload = join(directory, 'inklamp.zip')
      await zipStagedApp(stage, PRODUCT_NAME, payload)
      rmSync(stage, { recursive: true, force: true })
      try {
        const makensis = await nsisCompiler(directory)
        makeInstaller(makensis, payload, partial, INSTALL_SCRIPT, ICON)
        output = join(DIST, SETUP)
      } catch (error) {
        requireDiskSpace(scratch)
        console.warn(`安装程序未生成，改为打包桌面版 ZIP。${error instanceof Error ? error.message : ''}`)
        renameSync(payload, partial)
        output = join(DIST, `${PRODUCT}-win-x64-app.zip`)
      }
    } else {
      await extractElectron(directory, target)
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
    const [platform, phase, directory, mode, ...extra] = process.argv.slice(2)
    if (platform !== 'win' && platform !== 'mac') throw new Error('请用 npm run build:app:win 或 npm run build:app:mac。')
    mkdirSync(SCRATCH, { recursive: true })
    requireDiskSpace(SCRATCH)
    scratch = mkdtempSync(join(SCRATCH, 'app-'))
    mkdirSync(DIST, { recursive: true })
    if (platform === 'win' && phase === 'prepare' && directory && !mode && !extra.length) {
      await prepareWindows(resolve(directory), scratch)
    } else if (platform === 'win' && phase === 'installer' && directory && (mode === 'signed' || mode === 'unsigned') && !extra.length) {
      await assembleWindows(resolve(directory), scratch, mode)
    } else if (!phase || (platform === 'mac' && (phase === 'x64' || phase === 'arm64') && !directory)) {
      const webDist = buildWeb(scratch)
      if (platform === 'win') await buildTarget(scratch, 'win-x64', webDist)
      else {
        const signer = await macSigner(scratch)
        if (phase !== 'arm64') await buildTarget(scratch, 'darwin-x64', webDist, signer)
        if (phase !== 'x64') await buildTarget(scratch, 'darwin-arm64', webDist, signer)
      }
    } else {
      throw new Error('分阶段用 win prepare 新目录、win installer 同一目录 signed 或 unsigned。Mac 可指定 x64 或 arm64。')
    }
  } catch (error) {
    console.error(`桌面版构建失败。${error instanceof Error ? error.message : ''}`)
    process.exitCode = 1
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true })
  }
}
