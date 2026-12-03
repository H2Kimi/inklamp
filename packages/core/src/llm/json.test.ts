import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extractJson, JsonExtractError } from './json.ts'

test('纯 JSON', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 })
  assert.deepEqual(extractJson('  [1,2]\n'), [1, 2])
})

test('```json 代码块包裹', () => {
  assert.deepEqual(extractJson('好的，结果如下：\n```json\n{"a": "x"}\n```\n以上。'), { a: 'x' })
  assert.deepEqual(extractJson('```\n{"b":2}\n```'), { b: 2 })
})

test('代码块没闭合（截断）也能取', () => {
  assert.deepEqual(extractJson('```json\n{"a":[1,2]}'), { a: [1, 2] })
})

test('前后有说明文字，字符串里有括号', () => {
  const s = '分析：题目里有 {大括号}。\n结果 {"stem":"设$A=\\\\begin{pmatrix}1\\\\end{pmatrix}$，求 }{","n":3} 完'
  assert.deepEqual(extractJson(s), { stem: '设$A=\\begin{pmatrix}1\\end{pmatrix}$，求 }{', n: 3 })
})

test('没有 JSON 抛 JsonExtractError', () => {
  assert.throws(() => extractJson(''), JsonExtractError)
  assert.throws(() => extractJson('没有任何 json'), JsonExtractError)
  assert.throws(() => extractJson('{"a":1'), JsonExtractError)
})
