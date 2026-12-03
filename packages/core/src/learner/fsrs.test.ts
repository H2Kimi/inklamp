import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AGAIN,
  EASY,
  FSRS5_DEFAULT_W as W,
  GOOD,
  HARD,
  forgettingCurve,
  initDifficulty,
  initStability,
  intervalForRetention,
  nextDifficulty,
  nextForgetStability,
  nextMemory,
  nextRecallStability,
  nextShortTermStability,
} from './fsrs.ts'

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`)

test('FSRS-5 默认参数是 19 个，和 ts-fsrs v4.7.1 一致', () => {
  assert.equal(W.length, 19)
  assert.deepEqual(
    [...W],
    [
      0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192, 1.01925, 1.9395, 0.11,
      0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621,
    ],
  )
})

test('遗忘曲线：t = S 时 R = 0.9；t = 0 时 R = 1；随时间单调下降', () => {
  for (const s of [0.4, 3.173, 10, 100]) close(forgettingCurve(s, s), 0.9, 1e-12)
  assert.equal(forgettingCurve(0, 5), 1)
  assert.ok(forgettingCurve(1, 5) > forgettingCurve(2, 5))
  assert.equal(forgettingCurve(3, 0), 0) // 没有记忆
  close(intervalForRetention(7.5, 0.9), 7.5, 1e-9)
  assert.ok(intervalForRetention(7.5, 0.8) > 7.5)
})

test('初始稳定性和难度', () => {
  close(initStability(AGAIN), 0.40255)
  close(initStability(GOOD), 3.173)
  close(initStability(EASY), 15.69105)
  close(initDifficulty(AGAIN), 7.1949) // w4 − e^0 + 1
  close(initDifficulty(GOOD), 7.1949 - Math.exp(2 * 0.5345) + 1)
  assert.ok(initDifficulty(EASY) < initDifficulty(GOOD) && initDifficulty(GOOD) < initDifficulty(HARD))
})

test('难度更新：Good 只做均值回归；Again 变难、Easy 变易；截断在 1–10', () => {
  const d0e = initDifficulty(EASY)
  close(nextDifficulty(6, GOOD), 0.0046 * d0e + (1 - 0.0046) * 6)
  assert.ok(nextDifficulty(6, AGAIN) > 6)
  assert.ok(nextDifficulty(6, EASY) < 6)
  assert.ok(nextDifficulty(10, AGAIN) <= 10)
  assert.ok(nextDifficulty(1, EASY) >= 1)
})

test('记住 / 遗忘 / 同日短期稳定性公式', () => {
  const d = 5
  const s = 4
  const r = 0.85
  const base = Math.exp(1.54575) * (11 - d) * Math.pow(s, -0.1192) * (Math.exp((1 - r) * 1.01925) - 1)
  close(nextRecallStability(d, s, r, GOOD), s * (1 + base))
  close(nextRecallStability(d, s, r, HARD), s * (1 + base * 0.2315))
  close(nextRecallStability(d, s, r, EASY), s * (1 + base * 2.9898))
  close(nextForgetStability(d, s, r), 1.9395 * Math.pow(d, -0.11) * (Math.pow(s + 1, 0.29605) - 1) * Math.exp((1 - r) * 2.2698))
  close(nextShortTermStability(s, GOOD), s * Math.exp(0.51655 * 0.6621))
})

test('nextMemory：首次按评分初始化；隔天走长期公式；同一天走短期公式；Again 不超过 S/e^{w17·w18}', () => {
  assert.deepEqual(nextMemory(null, 0, false, GOOD), { d: initDifficulty(GOOD), s: initStability(GOOD) })
  const mem = { d: 5, s: 4 }
  const r = forgettingCurve(3, 4)
  const good = nextMemory(mem, 3, false, GOOD)
  close(good.s, nextRecallStability(5, 4, r, GOOD))
  close(good.d, nextDifficulty(5, GOOD)) // 稳定性用更新前的难度
  const again = nextMemory(mem, 3, false, AGAIN)
  close(again.s, Math.min(4 / Math.exp(0.51655 * 0.6621), nextForgetStability(5, 4, r)))
  assert.ok(again.s < 4)
  const same = nextMemory(mem, 0.1, true, GOOD)
  close(same.s, nextShortTermStability(4, GOOD))
  const hard = nextMemory(mem, 3, false, HARD)
  assert.ok(hard.s > 4, 'Hard 不重置：稳定性仍上升')
})
