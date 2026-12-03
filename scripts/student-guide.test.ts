// 学生看到的启动文字：包里的「使用说明.txt」、安装文档的便携版说明和便携版终端提示。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { startupMessage } from '../packaging/portable.ts'
import { PRODUCT_NAME } from '../packaging/product.ts'
import { studentGuide } from './build-portable.ts'

const ROOT = resolve(import.meta.dirname, '..')
/** 前 5 步里不该出现的开发词 */
const JARGON = /npm|Node|运行时|环境变量|LOCALAPPDATA|secrets\.json|API|隔离记录|只能用一次|@PRODUCT_NAME@/

const steps = (text: string) => text.split(/\r?\n/).filter((line) => /^[1-5]\. /.test(line))

test('使用说明：开头 5 步给学生，开发内容放在「其他」后面；Windows 记事本要 BOM 和 CRLF', () => {
  for (const platform of ['win32', 'darwin', 'linux'] as const) {
    const guide = studentGuide(ROOT, platform)
    const body = guide.replace(/^﻿/, '')
    assert.ok(body.startsWith(`${PRODUCT_NAME} · 使用说明`), platform)
    const top = body.split(/\r?\n其他/)[0]
    assert.equal(steps(top).length, 5, platform)
    assert.doesNotMatch(top, JARGON, platform)
    assert.match(top, /别关/)
    assert.match(top, /下次复习/)
    assert.doesNotMatch(guide, /@PRODUCT_NAME@/)
    if (platform === 'win32') {
      assert.ok(guide.startsWith('﻿'))
      assert.doesNotMatch(guide, /[^\r]\n/)
    } else {
      assert.doesNotMatch(guide, /\r/)
    }
  }
})

test('安装文档先介绍桌面 App，便携版 5 步和包里的说明一字不差', () => {
  for (const [platform, doc] of [['win32', 'INSTALL-WINDOWS.md'], ['darwin', 'INSTALL-MACOS.md']] as const) {
    const md = readFileSync(join(ROOT, 'docs', doc), 'utf8')
    const [app, portable] = md.split('\n## 备用：便携版\n')
    const short = app.split(/\n## /)[0]
    assert.match(short, platform === 'win32' ? /-win-x64-setup\.exe/ : /-mac-arm64\.zip.*-mac-x64\.zip/)
    assert.doesNotMatch(short, JARGON)
    assert.deepEqual(steps(portable.split(/\n### /)[0]), steps(studentGuide(ROOT, platform)), doc)
  }
})

test('便携版终端：先说别关窗口、下次再双击「启动」，链接放最后一行；不说「只能用一次」', () => {
  const link = 'http://127.0.0.1:3170/login?code=abc'
  const started = startupMessage('started', link)
  assert.match(started, /别关这个窗口/)
  assert.match(started, /下次复习：再双击「启动」/)
  assert.match(started, /复制到浏览器地址栏/)
  assert.equal(started.trim().split('\n').at(-1)?.trim(), link)
  assert.doesNotMatch(started, /只能用一次|终端|npm/)
  const running = startupMessage('running', link)
  assert.match(running, /已经在运行/)
  assert.equal(running.trim().split('\n').at(-1)?.trim(), link)
})

test('Windows 启动脚本：在压缩包里直接双击时认得出来；给学生的 echo 里没有 cmd 的特殊字符', () => {
  const cmd = readFileSync(join(ROOT, 'packaging', 'start-windows.cmd'), 'utf8')
  // 资源管理器在 zip 里双击，只把这一个文件放到 %TEMP%\Temp1_xxx.zip\… 下运行；7-Zip、WinRAR 也在 AppData\Local\Temp 下
  assert.match(cmd, /%HERE:\.zip\\=%/)
  assert.match(cmd, /%HERE:\\AppData\\Local\\Temp\\=%/)
  assert.match(cmd, /你是在压缩包里直接打开的/)
  const echoes = cmd.split('\n').filter((line) => line.startsWith('echo '))
  assert.ok(echoes.length >= 8)
  for (const line of echoes) assert.doesNotMatch(line.slice(5), /[&|<>^%()"]|Node|运行时|隔离记录/, line)
})
