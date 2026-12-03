import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import { pipeline } from 'node:stream/promises'
import { test } from 'node:test'
import JSZip from 'jszip'
import { NODE_VERSION, PACKAGE_VERSION, PRODUCT_NAME } from '../packaging/product.ts'
import { portableZip, runtimeFiles } from './build-portable.ts'
import { filesUnder, isDependencyFile, isRuntimeSource, productionPackages } from './package-files.ts'
import { verifyRuntimeChecksum } from './runtime-download.ts'

const ROOT = join(import.meta.dirname, '..')

test('便携包只收运行文件，跳过源码测试、假模型、私有材料和依赖里的测试', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ecw-zip-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const subdir of ['routes', 'fixtures', 'docs', 'tests', '.data', 'node_modules']) mkdirSync(join(dir, subdir))
  for (const path of ['main.ts', 'routes/key.ts', 'routes/key.test.ts', 'routes/data.json', 'routes/model.d.ts', 'test-helpers.ts', 'fake-llm.ts', 'test-fixtures.ts',
    '.env', '.data/key.json', 'docs/internal.ts', 'tests/factory.ts', 'fixtures/sample.ts', 'node_modules/local.ts']) writeFileSync(join(dir, path), '')
  assert.deepEqual(filesUnder(dir, isRuntimeSource).sort(), ['main.ts', 'routes/data.json', 'routes/key.ts'])
  assert.equal(isRuntimeSource('routes\\key.ts'), true)
  assert.equal(isRuntimeSource('routes\\tests\\key.ts'), false)
  assert.equal(isDependencyFile('dist/index.mjs'), true)
  assert.equal(isDependencyFile('LICENSE.md'), true)
  assert.equal(isDependencyFile('dist/index.d.mts'), false)
  assert.equal(isDependencyFile('index.spec.cjs'), false)
})

test('按 lockfile 取生产依赖、嵌套版本、必需 peer 和目标平台的可选项', () => {
  const lock = { packages: {
    server: { dependencies: { lib: '1', plugin: '1' }, optionalDependencies: { win: '1', arm: '1', intel: '1', absent: '1' } },
    'node_modules/lib': { version: '2' },
    'server/node_modules/lib': { version: '1', dependencies: { dep: '1' } },
    'node_modules/dep': { version: '1' },
    'node_modules/plugin': { peerDependencies: { lib: '2', optional: '*' }, peerDependenciesMeta: { optional: { optional: true } } },
    'node_modules/win': { os: ['win32'], cpu: ['x64'] },
    'node_modules/arm': { os: ['darwin'], cpu: ['arm64'] },
    'node_modules/intel': { os: ['darwin'], cpu: ['x64'] },
    'node_modules/shell-test': { dev: true },
  } }
  const regular = ['node_modules/dep', 'node_modules/lib', 'node_modules/plugin', 'server/node_modules/lib']
  assert.deepEqual(productionPackages(lock, ['server'], 'linux-x64'), regular)
  assert.deepEqual(productionPackages(lock, ['server'], 'win-x64'), [...regular.slice(0, 3), 'node_modules/win', regular[3]])
  assert.deepEqual(productionPackages(lock, ['server'], 'darwin-arm64'), ['node_modules/arm', ...regular])
  assert.deepEqual(productionPackages(lock, ['server'], 'darwin-x64'), [regular[0], 'node_modules/intel', ...regular.slice(1)])
  assert.throws(() => productionPackages({ packages: { server: { dependencies: { missing: '1' } } } }, ['server'], 'win-x64'), /缺少.*missing/)
})

test('两个 macOS ZIP 的完整文件清单及 node、启动脚本的 Unix 权限', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ecw-mac-zip-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const files = {
    'package-lock.json': JSON.stringify({ packages: {
      server: { dependencies: { hono: '1' } }, 'packages/core': {}, 'node_modules/hono': { version: '1' },
    } }),
    'web/package-lock.json': JSON.stringify({ packages: { '': {} } }),
    'packages/core/package.json': JSON.stringify({ name: '@exam/core', exports: { '.': './src/index.ts' } }),
    'node_modules/hono/package.json': JSON.stringify({ version: '1' }),
    'node_modules/hono/dist/index.js': '',
    'node_modules/hono/tests/index.spec.js': '',
    'server/src/main.ts': '',
    'server/src/main.test.ts': '',
    'server/src/.env': '',
    'packages/core/src/index.ts': '',
    'packages/core/src/fixtures/sample.json': '',
    'packaging/portable.ts': '',
    'packaging/.data/private.json': '',
    'web/dist/index.html': '',
    'web/dist/assets/app.js': '',
    'web/dist/assets/app.js.map': '',
    'web/dist/fixtures/sample.json': '',
  }
  for (const [path, contents] of Object.entries(files)) {
    const file = join(dir, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, contents)
  }
  for (const name of ['start-macos.command', 'guide-macos.txt']) {
    copyFileSync(join(import.meta.dirname, '..', 'packaging', name), join(dir, 'packaging', name))
  }
  const root = `${PRODUCT_NAME}-${PACKAGE_VERSION}/`
  const expected = [
    'LICENSE', 'node', 'package.json', '第三方许可.txt', '使用说明.txt', '启动.command',
    'node_modules/hono/dist/index.js', 'node_modules/hono/package.json', 'packaging/portable.ts',
    'packages/core/src/index.ts', 'server/src/main.ts', 'web/dist/assets/app.js', 'web/dist/index.html',
  ].map((path) => root + path).sort()
  const runtime = { node: Buffer.from('测试运行时'), license: Buffer.from('测试许可') }
  for (const target of ['darwin-arm64', 'darwin-x64'] as const) {
    const output = new PassThrough()
    const [archive] = await Promise.all([buffer(output), pipeline(portableZip(dir, target, runtime, join(dir, 'web', 'dist')), output)])
    const zip = await JSZip.loadAsync(archive, { checkCRC32: true })
    assert.deepEqual(Object.values(zip.files).filter((entry) => !entry.dir).map((entry) => entry.name).sort(), expected)
    for (const name of ['node', '启动.command']) assert.equal(zip.file(root + name)?.unixPermissions, 0o100755)
    assert.deepEqual(await zip.file(root + 'node')?.async('nodebuffer'), runtime.node)
    const launcher = await zip.file(root + '启动.command')!.async('string')
    assert.ok(launcher.startsWith('#!/bin/sh\n') && launcher.includes(NODE_VERSION))
    assert.doesNotMatch(launcher, /\r|@NODE_VERSION@/)
  }
})

test('下载文件只有匹配清单中的 SHA-256 才通过，篡改或缺少记录时中止', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ecw-sha-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const name = 'node-win-x64.zip'
  const file = join(dir, name)
  const original = '下载内容'
  const hash = createHash('sha256').update(original).digest('hex')
  const manifest = `${hash}  ${name}\r\n${hash}  other.zip\r\n`
  writeFileSync(file, original)
  await verifyRuntimeChecksum(file, manifest)
  await assert.rejects(verifyRuntimeChecksum(file, `${hash}  other.zip\n`), /校验记录/)
  await assert.rejects(verifyRuntimeChecksum(file, manifest.repeat(2)), /校验记录/)
  writeFileSync(file, '错误内容')
  await assert.rejects(verifyRuntimeChecksum(file, manifest), /SHA-256 校验失败/)
})

test('便携包和 App 都带上 server/assets/ 里的示例课程包（和 server/src/ 同级）', (t) => {
  const web = mkdtempSync(join(tmpdir(), 'ecw-web-dist-'))
  t.after(() => rmSync(web, { recursive: true, force: true }))
  const files = [...runtimeFiles(ROOT, 'win-x64', web)].map((f) => f.to)
  assert.ok(files.includes('server/assets/sample-linear-algebra.cpack'), '示例课程包要进包')
  assert.ok(files.includes('server/src/sample/index.ts'))
  assert.ok(!files.some((f) => f.startsWith('server/assets/') && f.endsWith('.test.ts')))
})


test('前端构建目录链接了前端引用到的仓库目录', async () => {
  const { readFileSync, readdirSync, statSync } = await import('node:fs')
  const { join } = await import('node:path')
  const root = join(import.meta.dirname, '..')
  const used = new Set<string>()
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (/\.(ts|tsx)$/.test(name)) for (const m of readFileSync(path, 'utf8').matchAll(/(?:from |import\(|import )'((?:\.\.\/)+[^'?]+)/g)) {
        const target = join(dir, m[1])
        if (!target.startsWith(join(root, 'web') + '/')) used.add(target.slice(root.length + 1).split('/')[0])
      }
    }
  }
  walk(join(root, 'web', 'src'))
  walk(join(root, 'web', 'offline'))
  const script = readFileSync(join(root, 'scripts', 'build-portable.ts'), 'utf8')
  for (const name of used) assert.ok(script.includes(`'${name}'`), `构建脚本没有链接 ${name}/，前端却引用了它`)
})

test('打包过滤：只排除真正的测试文件，spec.ts 这类正经源码要打进去', async () => {
  const { isRuntimeSource } = await import('./package-files.ts')
  assert.equal(isRuntimeSource('packages/core/src/plot/spec.ts'), true)
  assert.equal(isRuntimeSource('packages/core/src/plot/plot.test.ts'), false)
  assert.equal(isRuntimeSource('packages/core/src/x/foo.spec.ts'), false)
  assert.equal(isRuntimeSource('server/src/test-helpers.ts'), false)
  assert.equal(isRuntimeSource('packages/core/src/extract/fake-llm.ts'), false)
  assert.equal(isRuntimeSource('packages/core/src/ingest/testing/docx.ts'), false)
})

test('打进包的后端和核心代码，相对路径引用的文件都在包里', async () => {
  const { filesUnder, isRuntimeSource, missingImports } = await import('./package-files.ts')
  const { join } = await import('node:path')
  const root = join(import.meta.dirname, '..')
  const files = ['server/src', 'packages/core/src', 'packaging'].flatMap((dir) =>
    filesUnder(join(root, dir), isRuntimeSource).map((path) => ({ from: join(root, dir, path), to: `${dir}/${path}` })))
  assert.ok(files.length > 300)
  assert.deepEqual(missingImports(files), [])
  // 能抓到漏掉的文件
  const withoutSpec = files.filter((f) => f.to !== 'packages/core/src/plot/spec.ts')
  assert.ok(missingImports(withoutSpec).some((m) => m.includes('./spec.ts')))
})

test('桌面版启动报错写日志前打码', async () => {
  const { redactStartupError } = await import('../packaging/app/redact.ts')
  const out = redactStartupError('Error: boom\n  key sk-abcdef123456 used\nhttp://127.0.0.1:5/login?code=SECRET123\nAuthorization: Bearer xyz.abc')
  assert.match(out, /Error: boom/)
  assert.doesNotMatch(out, /abcdef123456|SECRET123|xyz\.abc/)
})
