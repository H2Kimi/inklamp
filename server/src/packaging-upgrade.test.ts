import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, win32 } from 'node:path'
import { test } from 'node:test'
import { resolvePortableDataDir } from '../../packaging/data-dir.ts'
import { tmpDataDir } from './test-helpers.ts'

const installer = readFileSync(new URL('../../packaging/app/installer.nsi', import.meta.url), 'utf8')
const sample = new URL('../test-fixtures/releases/0.1.0/data/', import.meta.url)

test('macOS 新目录只有外壳文件时仍打开旧资料，两份库并存时优先打开 Inklamp', t => {
  const home = tmpDataDir()
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const parent = join(home, 'Library', 'Application Support')
  const old = join(parent, '复习台'), target = join(parent, 'Inklamp')
  cpSync(sample, old, { recursive: true })
  mkdirSync(target)
  writeFileSync(join(target, 'window.json'), '{}')
  assert.deepEqual(resolvePortableDataDir('darwin', {}, home), { dataDir: old, legacy: true })
  assert.deepEqual(readFileSync(join(old, 'app.db')), readFileSync(new URL('app.db', sample)))
  assert.equal(readFileSync(join(target, 'window.json'), 'utf8'), '{}')
  assert.ok(!existsSync(join(target, 'app.db')))
  cpSync(sample, target, { recursive: true })
  assert.deepEqual(resolvePortableDataDir('darwin', {}, home), { dataDir: target })
  assert.ok(existsSync(join(old, 'app.db')))
})

test('Windows 遇到旧资料可整体改名、回退和复用；显式目录始终优先', () => {
  const home = 'C:\\Users\\学生'
  const env = { LOCALAPPDATA: win32.join(home, 'AppData', 'Local') }
  const old = win32.join(env.LOCALAPPDATA, '复习台'), target = win32.join(env.LOCALAPPDATA, 'Inklamp')
  const files = new Set([old, win32.join(old, 'app.db'), target])
  const fs = { exists: (p: string) => files.has(p), rename: () => assert.fail('两个目录都应保留') }
  assert.deepEqual(resolvePortableDataDir('win32', env, home, fs), { dataDir: old, legacy: true })
  assert.deepEqual(resolvePortableDataDir('win32', { ...env, DATA_DIR: target }, home, fs), { dataDir: target })
  files.delete(target)
  const raced = { ...fs, rename: () => {
    files.delete(old); files.delete(win32.join(old, 'app.db'))
    files.add(target); files.add(win32.join(target, 'app.db'))
    throw new Error('另一启动器已改名')
  } }
  assert.deepEqual(resolvePortableDataDir('win32', env, home, raced), { dataDir: target })
})

test('Windows 覆盖安装写程序目录；旧离线阅读器在解压前移开，解压失败可放回', () => {
  const install = installer.split('\nSection\n')[1].split('SectionEnd')[0]
  assert.match(installer, /InstallDir "\$LOCALAPPDATA\\Programs\\\$\{PRODUCT_NAME\}"/)
  assert.match(install, /nsisunz::Unzip "[^"]+" "\$LOCALAPPDATA\\Programs"/)
  assert.doesNotMatch(install, /RMDir \/r|Delete "\$LOCALAPPDATA/)
  const save = install.indexOf('CopyFiles /SILENT "${WEB_ASSETS}\\inklamp-reader-*.js"')
  const clear = install.indexOf('Delete "${WEB_ASSETS}\\inklamp-reader-*.js"')
  const unzip = install.indexOf('nsisunz::Unzip')
  const partial = install.lastIndexOf('Delete "${WEB_ASSETS}\\inklamp-reader-*.js"')
  const recover = install.indexOf('CopyFiles /SILENT "$PLUGINSDIR\\readers\\*.js" "${WEB_ASSETS}"')
  assert.ok(save >= 0 && save < clear && clear < unzip && unzip < partial && partial < recover)
  assert.match(install, /StrCmp \$0 "success" installed/)
})

test('Windows 卸载先确认安装位置，默认及静默均保留新旧资料和桌面设置', () => {
  assert.match(installer, /Function un\.onInit[^]*?StrCmp \$INSTDIR "\$LOCALAPPDATA\\Programs\\\$\{PRODUCT_NAME\}" valid[^]*?Abort[^]*?valid:/)
  const uninstall = installer.split('Section "Uninstall"')[1].split('SectionEnd')[0]
  const question = /MessageBox MB_YESNO\|MB_DEFBUTTON2[^\n]+\/SD IDNO IDNO keep/.exec(uninstall)!
  assert.ok(question)
  const before = uninstall.slice(0, question.index)
  assert.doesNotMatch(before, /RMDir/)
  const [erase, keep] = uninstall.slice(question.index + question[0].length).split('keep:')
  assert.match(erase, /RMDir \/r "\$LOCALAPPDATA\\\$\{PRODUCT_NAME\}"/)
  assert.match(erase, /IfFileExists "\$LOCALAPPDATA\\复习台\\app\.db" 0 \+2\s+RMDir \/r "\$LOCALAPPDATA\\复习台"/)
  assert.match(erase, /RMDir \/r "\$APPDATA\\\$\{DESKTOP_PROFILE\}"/)
  assert.match(erase, /Goto remove_program/)
  assert.match(keep, /\$\{un\.Locate\} "\$INSTDIR" "\/L=F \/M=app\.db" "un\.FoundStudyData"\s+IfErrors preserve_tree\s+StrCmp \$hasStudyData 1 preserve_tree/)
  assert.match(installer, /Function un\.FoundStudyData\s+StrCpy \$hasStudyData 1\s+Push "StopLocate"/)
  assert.match(keep, /remove_program:\s+RMDir \/r "\$INSTDIR"\s+Goto done/)
  const preserve = keep.split('preserve_tree:')[1]
  assert.doesNotMatch(preserve, /RMDir/)
  assert.deepEqual(preserve.match(/Delete [^\n]+/g), ['Delete "$INSTDIR\\${PRODUCT_NAME}.exe"', 'Delete "$INSTDIR\\卸载.exe"'])
})
