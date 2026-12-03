import test from 'node:test'
import assert from 'node:assert/strict'
import { calibrate, samples } from './calibration.ts'

test('核对器的公开校准集按真实请求指纹离线重放', async t => {
  t.mock.method(globalThis, 'fetch', () => { throw new Error('校准回放不能联网') })
  const rows = await calibrate('replay')
  assert.equal(rows.length, samples.length)
  assert.deepEqual(rows.filter(r => r.actual !== r.expected), [])
})
