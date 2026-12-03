import { test } from 'node:test'
import assert from 'node:assert/strict'
import { invert, moved, parseMs, transition, flip, motionMs } from '../src/lib/motion.ts'

test('时长换算：ms 和 s 都认，读不出来给 null', () => {
  assert.equal(parseMs('280ms'), 280)
  assert.equal(parseMs(' 0.36s '), 360)
  assert.equal(parseMs(''), null)
  assert.equal(parseMs('var(--x)'), null)
  // 没有 DOM 时用默认值（桌面时长）
  assert.equal(motionMs('pill'), 280)
})

test('FLIP 反推：位移和缩放从终点算回起点；几乎没动就不做动画', () => {
  const t = invert({ left: 10, top: 100, width: 200, height: 40 }, { left: 10, top: 40, width: 100, height: 40 })
  assert.deepEqual(t, { dx: 0, dy: 60, sx: 2, sy: 1 })
  assert.equal(moved(t), true)
  assert.equal(moved(invert({ left: 0, top: 0, width: 50, height: 20 }, { left: 0.2, top: 0.3, width: 50, height: 20 })), false)
  // 终点宽高为 0 时不除零
  assert.deepEqual(invert({ left: 0, top: 0, width: 10, height: 10 }, { left: 0, top: 0, width: 0, height: 0 }), { dx: 0, dy: 0, sx: 1, sy: 1 })
})

test('不支持 View Transitions 时直接更新；支持时交给浏览器，新过渡会先跳过旧的', async () => {
  let n = 0
  await transition(() => { n++ }, {})
  assert.equal(n, 1)
  const skipped: string[] = []
  const fake = {
    startViewTransition(update: () => void) {
      update()
      const id = `vt${n}`
      return { finished: Promise.resolve(), skipTransition: () => skipped.push(id) }
    },
  }
  await transition(() => { n++ }, fake)
  assert.equal(n, 2)
  assert.deepEqual(skipped, [])
})

test('flip：没有可量的根节点时照样执行更新', () => {
  let done = false
  flip(null, () => { done = true })
  assert.equal(done, true)
})

test('选中胶囊：中间一帧从起点拉到终点、另一方向压缩约 15%，最后落到终点', async () => {
  const { pillFrames } = await import('../src/lib/motion.ts')
  const from = { left: 0, top: 0, width: 60, height: 28 }
  const to = { left: 120, top: 0, width: 80, height: 28 }
  const f = pillFrames(from, to, 'x')
  assert.equal(f.length, 3)
  assert.equal(f[0].transform, 'translate(-120px, 0px) scale(0.75, 1)')
  // 中间：左边从 0 起，宽到 200（0~200），高 28*0.85
  assert.equal(f[1].transform, 'translate(-120px, 2.1px) scale(2.5, 0.85)')
  assert.equal(f[2].transform, 'none')
  const v = pillFrames({ left: 0, top: 100, width: 200, height: 32 }, { left: 0, top: 20, width: 200, height: 32 }, 'y')
  assert.match(v[1].transform, /scale\(0\.85, 3\.5\)$/)
})
