import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pillFrames, type Box } from '../src/lib/motion.ts'

// 按浏览器的左上角变换原点还原可见矩形。这里检验边缘的位置，而非关键帧字符串的拼法。
function paintedBox(target: Box, transform: string): Box {
  if (transform === 'none') return target
  const values = transform.match(/-?[\d.]+/g)!.map(Number)
  assert.equal(values.length, 4)
  const [x, y, sx, sy] = values
  return { left: target.left + x, top: target.top + y, width: target.width * sx, height: target.height * sy }
}

function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 0.15, `${actual} 和 ${expected} 应在亚像素误差内`)
}

const short = { left: 12.25, top: 9, width: 44, height: 30 }
const long = { left: 160.75, top: 9, width: 156, height: 30 }

for (const [name, from, to] of [['首项到末项', short, long], ['末项回首项', long, short]] as const) {
  test(`横排长短标签${name}，前缘先抵达，后缘再跟上`, () => {
    const frames = pillFrames(from, to, 'x')
    assert.deepEqual(frames.map(f => f.offset), [0, 0.45, 1])
    const [start, middle, end] = frames.map(f => paintedBox(to, f.transform))
    near(start.left, from.left)
    near(start.width, from.width)
    near(middle.left, short.left)
    near(middle.left + middle.width, long.left + long.width)
    near(middle.height, to.height * 0.85)
    near(middle.top + middle.height / 2, to.top + to.height / 2)
    assert.deepEqual(end, to)
  })
}

test('竖向下划线向上切换，拉长时仍对准原来的中心线', () => {
  const a = { left: 107, top: 84, width: 2, height: 42 }
  const b = { left: 107, top: 22, width: 2, height: 24 }
  const frames = pillFrames(a, b, 'y')
  const mid = paintedBox(b, frames[1].transform)
  near(mid.top, b.top)
  near(mid.top + mid.height, a.top + a.height)
  near(mid.width, 1.7)
  near(mid.left + mid.width / 2, 108)
})

test('从正拉长的胶囊反向时，第一帧接住当前四条边', () => {
  const stretched = paintedBox(long, pillFrames(short, long, 'x')[1].transform)
  const first = paintedBox(short, pillFrames(stretched, short, 'x')[0].transform)
  for (const edge of ['left', 'top', 'width', 'height'] as const) near(first[edge], stretched[edge])
})

test('横向滚动和页面滚动后，移动量仍只取两项的相对位置', () => {
  const scrolled = (r: Box): Box => ({ ...r, left: r.left - 121, top: r.top - 650 })
  assert.deepEqual(pillFrames(scrolled(short), scrolled(long), 'x'), pillFrames(short, long, 'x'))
})
