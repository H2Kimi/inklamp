import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toPlainMatrix } from './matrix.ts'
import { extractLatexMatrices, parseMatrixInput, parseVectorList } from './parse.ts'
import { qs } from './rational.ts'

const P = (s: string): string => toPlainMatrix(parseMatrixInput(s))

test('parseMatrixInput：分号逗号、多行、空格', () => {
  assert.equal(P('1,0;0,0;2,1'), '1,0;0,0;2,1')
  assert.equal(P('1 0\n0 0\n2 1'), '1,0;0,0;2,1')
  assert.equal(P('1, 0\n0, 0\n2, 1\n'), '1,0;0,0;2,1')
  assert.equal(P('  1\t0\n  0\t0  '), '1,0;0,0')
  assert.equal(P('1 -2\n3 - 4'), '1,-2;3,-4')
  assert.equal(P('1;2;3'), '1;2;3')
  assert.equal(P('1,2,3'), '1,2,3')
})

test('parseMatrixInput：中文标点、分数、Unicode 减号', () => {
  assert.equal(P('1，0；0，0；2，1'), '1,0;0,0;2,1')
  assert.equal(P('1、0；0、1'), '1,0;0,1')
  assert.equal(P('１／２，−３'), '1/2,-3')
  assert.equal(P('1/2, −1/3\n−2, 0.5'), '1/2,-1/3;-2,1/2')
  assert.equal(P('X = 1,7;0,11;1,−8'), '1,7;0,11;1,-8')
  assert.equal(P('答：1,0;0,1。'), '1,0;0,1')
})

test('parseMatrixInput：LaTeX 矩阵', () => {
  assert.equal(P('\\begin{pmatrix}1&7\\\\0&11\\\\1&-8\\end{pmatrix}'), '1,7;0,11;1,-8')
  assert.equal(P('$X=\\begin{bmatrix} 1 & \\frac{1}{2} \\\\ -\\frac{3}{4} & 0 \\end{bmatrix}$'), '1,1/2;-3/4,0')
  assert.equal(P('\\left(\\begin{array}{cc}1&2\\\\3&4\\end{array}\\right)'), '1,2;3,4')
  assert.equal(P('\\begin{vmatrix}1&2\\\\3&4\\\\\\end{vmatrix}'), '1,2;3,4')
  assert.equal(P('\\begin{matrix}1&2\\\\3&4\\end{matrix}'), '1,2;3,4')
})

test('parseMatrixInput：括号写法', () => {
  assert.equal(P('[[1,0],[0,0],[2,1]]'), '1,0;0,0;2,1')
  assert.equal(P('((1,2),(3,4))'), '1,2;3,4')
  assert.equal(P('[1 2; 3 4]'), '1,2;3,4')
  assert.equal(P('(1,2,3)'), '1,2,3')
})

test('parseMatrixInput：错误输入给出中文原因', () => {
  assert.throws(() => parseMatrixInput(''), /没有/)
  assert.throws(() => parseMatrixInput('1,2;3'), /个数不一致/)
  assert.throws(() => parseMatrixInput('1,x;3,4'), /第 1 行第 2 列/)
  assert.throws(() => parseMatrixInput('1,,2'), /空的/)
})

test('extractLatexMatrices：从题干里依次取矩阵', () => {
  const stem =
    '设$A=\\begin{pmatrix}2&-1&-1\\\\1&3&1\\\\0&2&3\\end{pmatrix}$，$B=\\begin{pmatrix}5&-3\\\\-1&1\\\\-8&7\\end{pmatrix}$，且满足矩阵方程$AX=B+2X$，求矩阵$X$．'
  const ms = extractLatexMatrices(stem)
  assert.equal(ms.length, 2)
  assert.equal(ms[0].env, 'pmatrix')
  assert.equal(toPlainMatrix(ms[0].rows), '2,-1,-1;1,3,1;0,2,3')
  assert.equal(toPlainMatrix(ms[1].rows), '5,-3;-1,1;-8,7')
  assert.ok(ms[1].index > ms[0].index)
})

test('parseVectorList：各种写法', () => {
  const V = (s: string, dim?: number): string[] => parseVectorList(s, dim).map((v) => v.map(qs).join(','))
  assert.deepEqual(V('(1,0,2)^T,(0,1,1)^T'), ['1,0,2', '0,1,1'])
  assert.deepEqual(V('ξ1=(1, −2, 1, 0)，ξ2=(2, −3, 0, 1)'), ['1,-2,1,0', '2,-3,0,1'])
  assert.deepEqual(V('1,0,2;0,1,1'), ['1,0,2', '0,1,1'])
  assert.deepEqual(V('1,0;0,1;2,1', 3), ['1,0,2', '0,1,1']) // 3 行 2 列：按列取向量
  assert.deepEqual(V('$\\xi_1=\\begin{pmatrix}1\\\\0\\\\2\\end{pmatrix},\\xi_2=\\begin{pmatrix}0\\\\1\\\\1\\end{pmatrix}$'), ['1,0,2', '0,1,1'])
  assert.deepEqual(V('\\begin{pmatrix}1&0\\\\0&1\\\\2&1\\end{pmatrix}', 3), ['1,0,2', '0,1,1'])
  assert.deepEqual(V('[[1,0,2],[0,1,1]]', 3), ['1,0,2', '0,1,1'])
})
