import assert from 'node:assert/strict'
import { test } from 'node:test'
import { currentBox, EASE_STANDARD, flip, motionMs } from '../src/lib/motion.ts'

// 用可控制的当前帧代替浏览器时钟，检查课程表使用的 FLIP 契约。真实按钮、淡出和滚动另做浏览器验收。
function row(id: string, top: number) {
  const animations: {
    id: string
    frames: Keyframe[]
    options: KeyframeAnimationOptions
    cancel: () => void
    onfinish?: () => void
  }[] = []
  const el = {
    top, visualTop: top, style: { position: 'absolute', zIndex: '' }, animations,
    getAttribute: () => id,
    getBoundingClientRect: () => ({ left: 8, top: el.visualTop, width: 300, height: 40 }),
    getAnimations: () => animations,
    animate(frames: Keyframe[], options: KeyframeAnimationOptions) {
      const a = { id: '', frames, options, cancel: () => { el.visualTop = el.top } }
      animations.push(a)
      return a
    },
  }
  return el
}

function list(...rows: ReturnType<typeof row>[]) {
  return { querySelectorAll: (selector: string) => {
    assert.equal(selector, '[data-route-track]')
    return rows
  }, rows }
}

const options = { attribute: 'data-route-track', translateOnly: true, duration: motionMs('list'), easing: EASE_STANDARD }

test('滚动后跨分组换位，按课对应到新节点，首末项只平移，结束时恢复层级', () => {
  const first = row('甲', -84), last = row('乙', 216)
  const scroll = list(first, last)
  const newFirst = row('乙', -84), newLast = row('甲', 196)
  flip(scroll as unknown as Element, () => scroll.rows.splice(0, 2, newFirst, newLast), options)
  for (const [item, dy] of [[newFirst, 300], [newLast, -280]] as const) {
    const [a] = item.animations
    assert.equal(a.frames[0].transform, `translate(0px, ${dy}px)`)
    assert.equal(a.options.duration, motionMs('list'))
    assert.equal(a.options.easing, EASE_STANDARD)
    assert.equal(item.style.zIndex, '1')
    a.onfinish?.()
    assert.equal(item.style.zIndex, '')
  }
})

test('中途反向先量当前帧，取消动画后仍从屏幕上看到的位置出发', () => {
  const lesson = row('甲', 20), scroll = list(lesson)
  flip(scroll as unknown as Element, () => { lesson.top = lesson.visualTop = 200 }, options)
  lesson.visualTop = 78
  const visual = currentBox(lesson as unknown as Element)!
  const next = row('甲', 20)
  flip(scroll as unknown as Element, () => scroll.rows.splice(0, 1, next), options)
  assert.equal(lesson.visualTop, 200)
  assert.equal(next.animations[0].frames[0].transform, `translate(0px, ${visual.top - next.top}px)`)
})

test('空章节切回路线，两天的复测在半程后按共用间隔依次淡入', () => {
  const scroll = list(), first = row('复测/今晚', 40), last = row('复测/明天', 120)
  flip(scroll as unknown as Element, () => scroll.rows.push(first, last), options)
  for (const [i, item] of [first, last].entries()) {
    const [a] = item.animations
    assert.deepEqual(a.frames, [{ opacity: 0 }, { opacity: 1 }])
    assert.equal(a.options.delay, motionMs('list') / 2 + i * motionMs('stagger'))
    assert.equal(a.options.fill, 'backwards')
  }
  flip(scroll as unknown as Element, () => scroll.rows.splice(0), options)
  assert.equal(scroll.rows.length, 0)
})
