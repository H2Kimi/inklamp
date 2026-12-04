import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkPublicBytes, makeReleaseFixture } from './make-release-fixture.ts'

test('固定样本不能被覆盖，版本参数不能逃出样本目录', async () => {
  await assert.rejects(makeReleaseFixture('0.1.0', '.'), /已有固定样本/)
  for (const name of ['../0.1.0', '0.1.0/其他', '', 'v0.1.0']) {
    await assert.rejects(makeReleaseFixture(name, '.'), /版本号/)
  }
})

test('发布检查能在二进制数据中发现凭证和本机路径，错误信息不泄露命中内容', () => {
  const marker = '本次生成的假会话'
  for (const value of [marker, '/home/student/name', 'D:\\Users\\学生', 'ecw_token=example', 'fixtures/private/原件']) {
    const bytes = Buffer.concat([Buffer.alloc(80), Buffer.from(value), Buffer.alloc(6)])
    assert.throws(() => checkPublicBytes(bytes, [marker]), { message: '样本中含设备路径或凭证，已停止生成。' })
  }
  assert.doesNotThrow(() => checkPublicBytes(Buffer.from('示例卷节选.txt'), [marker]))
})
