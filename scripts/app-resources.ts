import { execFileSync } from 'node:child_process'
import { copyFileSync, createWriteStream, existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, renameSync, writeFileSync } from 'node:fs'
import { readFile, unlink } from 'node:fs/promises'
import { basename, join, posix } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { build, parse, type PlistValue } from 'plist'
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit'
import yazl from 'yazl'
import { DESKTOP_ID, DESKTOP_PROFILE, PACKAGE_VERSION, PRODUCT_NAME } from '../packaging/product.ts'

/** 改 Electron 主程序的 PE 资源。安装程序自己的资源由 NSIS 在编译时写入。 */
export function brandWindows(source: string, output: string, icon: string): void {
  const exe = NtExecutable.from(readFileSync(source), { ignoreCert: true })
  const resources = NtExecutableResource.from(exe)
  const images = Data.IconFile.from(readFileSync(icon)).icons.map(({ data }) => data)
  const groups = Resource.IconGroupEntry.fromEntries(resources.entries)
  if (!groups.length) throw new Error('Electron 主程序缺少图标资源。')
  for (const group of groups) Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, images)
  const versions = Resource.VersionInfo.fromEntries(resources.entries)
  if (!versions.length) throw new Error('Electron 主程序缺少版本资源。')
  for (const info of versions) {
    const languages = info.getAllLanguagesForStringValues()
    const version = `${PACKAGE_VERSION}.0`
    for (const language of languages) {
      info.setStringValues(language, {
        CompanyName: PRODUCT_NAME,
        FileDescription: PRODUCT_NAME,
        FileVersion: version,
        InternalName: PRODUCT_NAME,
        OriginalFilename: `${PRODUCT_NAME}.exe`,
        ProductName: PRODUCT_NAME,
        ProductVersion: version,
      })
    }
    info.setFileVersion(version)
    info.setProductVersion(version)
    info.outputToResourceEntries(resources.entries)
  }
  resources.outputResource(exe)
  // 暂存目录已独占。原位更新可以避免在低磁盘空间下同时保留两个大 exe。
  writeFileSync(source, Buffer.from(exe.generate()))
  renameSync(source, output)
}

function brandMacBundle(bundle: string, previousName: string, main: boolean) {
  const contents = join(bundle, 'Contents')
  const path = join(contents, 'Info.plist')
  const info = parse(readFileSync(path, 'utf8')) as Record<string, PlistValue>
  if (typeof info?.CFBundleIdentifier !== 'string') throw new Error(`Electron 的应用信息不完整：${path}`)
  // 辅助程序的发行包可以省略 CFBundleExecutable，系统此时使用包名。
  const previousExecutable = typeof info.CFBundleExecutable === 'string' ? info.CFBundleExecutable : previousName
  const name = previousName.replace(/^Electron/, PRODUCT_NAME)
  renameSync(join(contents, 'MacOS', previousExecutable), join(contents, 'MacOS', name))
  info.CFBundleExecutable = name
  info.CFBundleDisplayName = name
  info.CFBundleName = name
  info.CFBundleIdentifier = main ? DESKTOP_ID : info.CFBundleIdentifier.replace(/^com\.github\.Electron/i, DESKTOP_ID)
  info.CFBundleVersion = PACKAGE_VERSION
  info.CFBundleShortVersionString = PACKAGE_VERSION
  if (main) {
    info.CFBundleIconFile = `${PRODUCT_NAME}.icns`
    info.LSApplicationCategoryType = 'public.app-category.education'
  }
  writeFileSync(path, build(info))
}

export function brandMac(stage: string, icon: string): string {
  const bundle = join(stage, `${PRODUCT_NAME}.app`)
  renameSync(join(stage, 'Electron.app'), bundle)
  brandMacBundle(bundle, 'Electron', true)
  const frameworks = join(bundle, 'Contents', 'Frameworks')
  for (const entry of readdirSync(frameworks)) {
    if (!/^Electron Helper.*\.app$/.test(entry)) continue
    const helper = join(frameworks, entry.replace(/^Electron/, PRODUCT_NAME))
    renameSync(join(frameworks, entry), helper)
    brandMacBundle(helper, basename(entry, '.app'), false)
  }
  copyFileSync(icon, join(bundle, 'Contents', 'Resources', `${PRODUCT_NAME}.icns`))
  return bundle
}

export function makeInstaller(makensis: string, payload: string, output: string, script: string, icon: string): void {
  const prefix = process.platform === 'win32' ? '/' : '-'
  execFileSync(makensis, [
    `${prefix}INPUTCHARSET`, 'UTF8', `${prefix}NOCD`, `${prefix}V2`, `${prefix}WX`,
    ...Object.entries({ PRODUCT_NAME, DESKTOP_ID, DESKTOP_PROFILE, PACKAGE_VERSION, PAYLOAD: payload, OUTPUT: output, ICON: icon })
      .map(([key, value]) => `${prefix}D${key}=${value}`),
    script,
  ], { stdio: 'inherit' })
  if (!existsSync(output)) throw new Error('NSIS 未生成安装程序。')
}

/** 逐个文件写入 ZIP，保留权限和相对符号链接。读完即删除暂存文件，降低磁盘峰值。 */
export async function zipStagedApp(stage: string, name: string, output: string): Promise<void> {
  const zip = new yazl.ZipFile()
  function add(directory: string, prefix: string) {
    zip.addEmptyDirectory(prefix, { mode: lstatSync(directory).mode })
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const source = join(directory, entry.name)
      const target = posix.join(prefix, entry.name)
      if (entry.isSymbolicLink()) zip.addBuffer(Buffer.from(readlinkSync(source)), target, { mode: 0o120777, compress: false })
      else if (entry.isDirectory()) add(source, target)
      else if (entry.isFile()) {
        const { mode, mtime, size } = lstatSync(source)
        zip.addReadStreamLazy(target, { mode, mtime, size }, (callback) => {
          void (async () => {
            const file = await readFile(source)
            await unlink(source)
            return Readable.from(file)
          })().then((stream) => callback(null, stream), (error: Error) => callback(error, Readable.from([])))
        })
      }
    }
  }
  add(stage, name)
  const stream = zip.outputStream as Readable
  const completed = pipeline(stream, createWriteStream(output, { flags: 'wx' }))
  zip.on('error', (error) => stream.destroy(error))
  zip.end()
  await completed
}
