import assert from 'node:assert/strict'
import { test } from 'node:test'
import { beginMark, endMark, markSource } from '../src/components/tutor/verifiedText.ts'
import { parseBlocks } from '../src/components/tutor/blocks.ts'

test('同一公式只标指定的一次，经过标题、列表和独立公式分块仍保留边界', () => {
  const s = '# 😀$u=1$\n- 再算 $u=1$\n\n\\[v=2\\]'
  const second = s.lastIndexOf('$u=1$'), block = s.indexOf('\\[')
  const blocks = parseBlocks(markSource(s, [
    { start: second, end: second + 5, reason: '例题' }, { start: block, end: s.length, reason: '原题' },
  ]))
  assert.deepEqual(blocks, [
    { t: 'p', lines: ['**😀$u=1$**'] }, { t: 'ul', items: ['再算 ' + beginMark + '$u=1$' + endMark] },
    { t: 'math', tex: beginMark + 'v=2' + endMark },
  ])
})

test('无区间、越界和正文自带的排版记号均按原文显示', () => {
  const s = '$x=1$'
  assert.equal(markSource(s), s)
  assert.equal(markSource(s, [{ start: -1, end: 3, reason: '无效' }]), s)
  assert.equal(markSource(beginMark + s, [{ start: 1, end: 6, reason: '例题' }]), beginMark + s)
})
