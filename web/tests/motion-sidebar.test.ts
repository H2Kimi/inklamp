import assert from 'node:assert/strict'
import { test } from 'node:test'
import { currentBox, pillFrames, type Box } from '../src/lib/motion.ts'

const row = (top: number, width = 215, height = 36): Box => ({ left: 8, top, width, height })

test('今天到设置及原路返回，最长处由旧项后缘一直伸到新项前缘', () => {
  const first = row(56)
  const last = row(852)
  const down = pillFrames(first, last, 'y')
  const up = pillFrames(last, first, 'y')
  assert.deepEqual(down.map(frame => frame.offset), [0, 0.45, 1])
  assert.equal(down[0].transform, 'translate(0px, -796px) scale(1, 1)')
  assert.equal(up[0].transform, 'translate(0px, 796px) scale(1, 1)')
  assert.equal(down[1].transform, 'translate(16.125px, -796px) scale(0.85, 23.111)')
  assert.equal(up[1].transform, 'translate(16.125px, 0px) scale(0.85, 23.111)')
  assert.equal(down[2].transform, 'none')
  assert.equal(up[2].transform, 'none')
})

test('窄栏用滚动后的屏幕坐标，首帧、最长处和落位都与课程名的长度无关', () => {
  const frames = pillFrames(row(109.5, 32, 32), row(558, 32, 32), 'y')
  assert.equal(frames[0].transform, 'translate(0px, -448.5px) scale(1, 1)')
  assert.equal(frames[1].transform, 'translate(2.4px, -448.5px) scale(0.85, 15.016)')
  assert.equal(frames[2].transform, 'none')
})

test('拉长时反向，下一次的首帧保留当前宽高和位置', () => {
  const visual = { left: 20.9, top: 96, width: 189.2, height: 252 }
  const from = currentBox({ getBoundingClientRect: () => visual } as Element)
  assert.ok(from)
  const frames = pillFrames(from, row(56), 'y')
  assert.equal(frames[0].transform, 'translate(12.9px, 40px) scale(0.88, 7)')
  assert.equal(frames[1].transform, 'translate(16.125px, 0px) scale(0.85, 8.111)')
  assert.equal(frames[2].transform, 'none')
})
