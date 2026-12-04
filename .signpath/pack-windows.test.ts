import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import JSZip from 'jszip'
import { PACKAGE_VERSION, PRODUCT_NAME } from '../packaging/product.ts'
import { packWindowsPayload } from '../scripts/build-app.ts'

function staged(t: TestContext) {
  const work = mkdtempSync(join(tmpdir(), 'inklamp-sign-'))
  t.after(() => rmSync(work, { recursive: true, force: true }))
  const app = join(work, 'stage/resources/app')
  mkdirSync(app, { recursive: true })
  writeFileSync(join(app, 'package.json'), JSON.stringify({ version: PACKAGE_VERSION, productName: PRODUCT_NAME }))
  for (const dir of ['signed', 'unsigned']) {
    mkdirSync(join(work, dir))
    for (const name of ['Inklamp.exe', '卸载.exe']) writeFileSync(join(work, dir, name), `${dir}/${name}`)
  }
  return work
}

for (const mode of ['signed', 'unsigned'] as const) {
  test(`${mode} 模式按选择封装两个原件，重试沿用同一对文件`, async t => {
    const work = staged(t)
    const files = await packWindowsPayload(work, mode)
    const archive = await JSZip.loadAsync(readFileSync(files.payload), { checkCRC32: true })
    assert.equal(await archive.file('Inklamp/Inklamp.exe')?.async('string'), `${mode}/Inklamp.exe`)
    assert.ok(archive.file('Inklamp/resources/app/package.json'))
    assert.equal(readFileSync(files.uninstaller, 'utf8'), `${mode}/卸载.exe`)

    writeFileSync(join(work, mode, '卸载.exe'), '另一批次')
    assert.deepEqual(await packWindowsPayload(work, mode), files)
    assert.equal(readFileSync(files.uninstaller, 'utf8'), `${mode}/卸载.exe`)
  })
}

for (const name of ['Inklamp.exe', '卸载.exe']) {
  test(`签名回包缺少 ${name} 时停止，保留暂存程序供补齐后重试`, async t => {
    const work = staged(t)
    rmSync(join(work, 'signed', name))
    await assert.rejects(packWindowsPayload(work, 'signed'), /缺少本次封装的文件/)
    assert.ok(existsSync(join(work, 'stage/resources/app/package.json')))
  })
}

test('拒绝用另一版本的程序继续打包', async t => {
  const work = staged(t)
  writeFileSync(join(work, 'stage/resources/app/package.json'), JSON.stringify({ version: '0.0.0', productName: PRODUCT_NAME }))
  await assert.rejects(packWindowsPayload(work, 'unsigned'), /源码版本不一致/)
})

test('同一提交生成的压缩内容和 NSIS 读取的文件时间都可复现', async t => {
  const epoch = '1700000000'
  const previous = process.env.SOURCE_DATE_EPOCH
  process.env.SOURCE_DATE_EPOCH = epoch
  t.after(() => {
    if (previous === undefined) delete process.env.SOURCE_DATE_EPOCH
    else process.env.SOURCE_DATE_EPOCH = previous
  })
  const first = staged(t), second = staged(t)
  utimesSync(join(first, 'unsigned/Inklamp.exe'), 1600000000, 1600000000)
  const a = await packWindowsPayload(first, 'unsigned')
  const b = await packWindowsPayload(second, 'unsigned')
  assert.deepEqual(readFileSync(a.payload), readFileSync(b.payload))
  assert.equal(statSync(b.payload).mtimeMs, Number(epoch) * 1000)
})
