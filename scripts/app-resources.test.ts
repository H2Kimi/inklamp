import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import JSZip from 'jszip'
import { build, parse } from 'plist'
import { DESKTOP_ID, PACKAGE_VERSION, PRODUCT_NAME } from '../packaging/product.ts'
import { brandMac, zipStagedApp } from './app-resources.ts'

test('Mac 应用包重命名主程序和辅助进程，保留系统版本要求、执行位与框架链接', { skip: process.platform === 'win32' }, async (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'inklamp-app-test-'))
  t.after(() => rmSync(scratch, { recursive: true, force: true }))
  const original = join(scratch, 'Electron.app', 'Contents')
  const helper = join(original, 'Frameworks', 'Electron Helper (GPU).app', 'Contents')
  function createBundle(contents: string, name: string, id: string, main: boolean) {
    const exe = join(contents, 'MacOS', name)
    mkdirSync(dirname(exe), { recursive: true })
    writeFileSync(exe, '测试用可执行文件', { mode: 0o755 })
    writeFileSync(join(contents, 'Info.plist'), build({
      ...main && { CFBundleExecutable: name }, CFBundleIdentifier: id, LSMinimumSystemVersion: '13.0',
    }))
  }
  createBundle(original, 'Electron', 'com.github.Electron', true)
  createBundle(helper, 'Electron Helper (GPU)', 'com.github.Electron.helper.GPU', false)
  mkdirSync(join(original, 'Resources'))
  const icon = join(scratch, 'icon.icns')
  writeFileSync(icon, '测试用图标')
  const framework = join(original, 'Frameworks', 'Electron Framework.framework')
  mkdirSync(join(framework, 'Versions', 'A'), { recursive: true })
  symlinkSync('A', join(framework, 'Versions', 'Current'))

  const bundle = brandMac(scratch, icon)
  const zipPath = join(scratch, 'app.zip')
  await zipStagedApp(bundle, `${PRODUCT_NAME}.app`, zipPath)
  assert.equal(existsSync(join(bundle, 'Contents', 'MacOS', PRODUCT_NAME)), false)
  const zip = await JSZip.loadAsync(readFileSync(zipPath), { checkCRC32: true })
  const prefix = `${PRODUCT_NAME}.app/Contents/`
  const info = parse(await zip.file(`${prefix}Info.plist`)!.async('string'))
  assert.deepEqual(info, {
    CFBundleExecutable: PRODUCT_NAME, CFBundleIdentifier: DESKTOP_ID, CFBundleDisplayName: PRODUCT_NAME,
    CFBundleName: PRODUCT_NAME, CFBundleVersion: PACKAGE_VERSION, CFBundleShortVersionString: PACKAGE_VERSION,
    CFBundleIconFile: `${PRODUCT_NAME}.icns`, LSApplicationCategoryType: 'public.app-category.education', LSMinimumSystemVersion: '13.0',
  })
  assert.equal(zip.file(`${prefix}MacOS/${PRODUCT_NAME}`)?.unixPermissions, 0o100755)
  assert.equal(await zip.file(`${prefix}Resources/${PRODUCT_NAME}.icns`)?.async('string'), '测试用图标')
  const helperPath = `${prefix}Frameworks/${PRODUCT_NAME} Helper (GPU).app/Contents/`
  assert.equal(zip.file(`${helperPath}MacOS/${PRODUCT_NAME} Helper (GPU)`)?.unixPermissions, 0o100755)
  assert.match(await zip.file(`${helperPath}Info.plist`)!.async('string'), new RegExp(`${DESKTOP_ID}\\.helper\\.GPU`))
  const link = zip.file(`${prefix}Frameworks/Electron Framework.framework/Versions/Current`)
  assert.equal(link?.unixPermissions, 0o120777)
  assert.equal(await link?.async('string'), 'A')
})
