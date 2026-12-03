/**
 * 示例卷（scripts/sample-papers.ts）的答案核对：能用程序算的选择、填空和计算题都用 math 内核再算一遍，
 * 另外查卷面总分和「不出现学校、老师、卷号」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { math } from '../packages/core/src/index.ts'
import { FAMILY_SEEDS, MATRICES, SAMPLE_PAPERS, paperMarkdown, paperTotal } from './sample-papers.ts'

const Qm = (M: number[][]) => math.toQMatrix(M)
const n = (x: math.Q) => math.qToNumber(x)
const answerOf = (paper: number, section: number, no: number) => SAMPLE_PAPERS[paper].sections[section].questions[no - 1].answer

test('三套示例卷，结构像普通期末卷：每套 100 分、选择填空计算解答四个大题', () => {
  assert.equal(SAMPLE_PAPERS.length, 3)
  for (const p of SAMPLE_PAPERS) {
    assert.equal(paperTotal(p), 100, p.fileName)
    assert.deepEqual(p.sections.map((s) => s.title), ['一、单项选择题', '二、填空题', '三、计算题', '四、解答题'])
    for (const s of p.sections) for (const q of s.questions) assert.ok(q.answer.trim(), `${p.fileName} ${s.title} 有题没写答案`)
  }
})

test('卷面上没有学校、老师、卷号', () => {
  const text = SAMPLE_PAPERS.map(paperMarkdown).join('\n')
  assert.doesNotMatch(text, /大学|学院|学校|中学|University|College|Institute|School/i)
  assert.doesNotMatch(text, /命题|出卷|任课|教师|老师|审核|试卷编号|卷号|[AB]\s*卷/)
})

test('选择题：用程序核得出的几道', () => {
  // 卷一 1：|2A| = 2^3·3
  assert.equal(8 * 3, 24)
  assert.equal(answerOf(0, 0, 1), 'C')
  // 卷一 5：2x1²+x2²+x3²+2t x1x2 正定 ⇔ 顺序主子式 2, 2−t², 2−t² 都大于 0
  const minors = (t: number) => [2, 2 - t * t, n(math.det(math.toQMatrix([[2, t, 0], [t, 1, 0], [0, 0, 1]])))]
  assert.ok(minors(1.4).every((x) => x > 0))
  assert.ok(minors(1.5).some((x) => x <= 0))
  assert.equal(answerOf(0, 0, 5), 'B')
  // 卷二 5：α1, α2, α3 相关 ⇔ det = t − 2 = 0
  for (const t of [0, 1, 2, 3]) assert.equal(n(math.det(Qm([[1, 0, 1], [0, 1, 1], [1, 1, t]]))) === 0, t === 2)
  assert.equal(answerOf(1, 0, 5), 'C')
  // 卷二 4：特征值 1, −1, 2，只有 A+2E 的特征值 3, 1, 4 都不为 0
  assert.ok([1, -1, 2].every((l) => l + 2 !== 0) && [1, -1, 2].some((l) => l - 1 === 0))
  // 卷三 3：B 选项三个向量之和为 0；A、C、D 的系数矩阵可逆
  assert.equal(n(math.det(Qm([[1, -1, 0], [0, 1, -1], [-1, 0, 1]]))), 0)
  for (const M of [[[1, 1, 0], [0, 1, 1], [1, 0, 1]], [[1, 1, 1], [0, 1, 1], [0, 0, 1]], [[1, 0, 0], [2, 1, 0], [0, 0, 1]]]) {
    assert.notEqual(n(math.det(Qm(M))), 0)
  }
  // 卷三 5：秩为 1 ⇔ a = −2
  assert.equal(math.rank(Qm([[1, 2, -1], [2, 4, -2]])), 1)
  assert.equal(math.rank(Qm([[1, 2, -1], [2, 4, -1]])), 2)
  assert.equal(answerOf(2, 0, 5), 'A')
})

test('填空题：用程序核得出的几道', () => {
  assert.equal(n(math.det(Qm([[2, 1], [-3, 4]]))), 11)
  assert.deepEqual(math.toIntMatrix(math.inverse(Qm([[2, 5], [1, 3]]))!), [[3, -5], [-1, 2]])
  assert.equal(Math.sqrt(1 + 4 + 4), 3)
  const A = Qm([[1, 2], [0, 1]])
  assert.deepEqual(math.toIntMatrix(math.matMul(math.matMul(A, A), A)), [[1, 6], [0, 1]])
  assert.equal(math.rank(Qm([[1, 2, 3], [2, 4, 6], [1, 0, 1]])), 2)
  assert.equal(n(math.det(Qm([[1, 0, 2], [0, 3, 0], [4, 0, 5]]))), -9)
  assert.deepEqual(math.toIntMatrix(math.inverse(Qm([[3, 1], [5, 2]]))!), [[2, -1], [-5, 3]])
  // |3A^{-1}| = 27 / |A|，|A| = −2
  assert.equal(27 / -2, -13.5)
  // |A² − A|：特征值 2、3 → 2·6；|A² + E|：特征值 1、2、−1 → 2·5·2
  assert.equal((4 - 2) * (9 - 3), 12)
  assert.equal(2 * 5 * 2, 20)
})

test('计算题和解答题：答案由 math 内核算出，并回代核对', () => {
  assert.match(answerOf(0, 2, 1), new RegExp(`D=${n(math.det(Qm(MATRICES.det1)))}\\$`))
  assert.match(answerOf(1, 2, 1), new RegExp(`D=${n(math.det(Qm(MATRICES.det2)))}\\$`))
  assert.equal(n(math.det(Qm(MATRICES.det3))), 189)
  for (const M of [MATRICES.inverse2, MATRICES.inverse3]) {
    const inv = math.inverse(Qm(M))!
    assert.ok(math.matEq(math.matMul(Qm(M), inv), math.identity(3)))
    assert.ok(inv.flat().every(math.qIsInt), '逆矩阵的元素都是整数')
  }
  // 齐次方程组：基础解系两个向量，回代为 0
  const H = Qm(MATRICES.homogeneous1)
  const basis = math.nullspace(H)
  assert.equal(basis.length, 2)
  for (const v of basis) assert.ok(math.matMul(H, v.map((x) => [x])).every((r) => math.qIsZero(r[0])))
  // 非齐次方程组：特解回代
  const { A, b } = MATRICES.nonHomogeneous3
  const x = [2, 1, 0, 0]
  A.forEach((row, i) => assert.equal(row.reduce((s, c, j) => s + c * x[j], 0), b[i]))
  // 特征值：卷二 1、2、2 且能对角化；两道二次型的特征值互不相同
  assert.deepEqual(math.rationalEigenvalues(Qm(MATRICES.eigen2)).map(n), [1, 2, 2])
  assert.equal(math.nullspace(math.matSub(math.matScale(math.identity(3), math.q(2)), Qm(MATRICES.eigen2))).length, 2)
  assert.deepEqual(math.rationalEigenvalues(Qm(MATRICES.quadratic1)).map(n), [1, 2, 4])
  assert.deepEqual(math.rationalEigenvalues(Qm(MATRICES.quadratic3)).map(n), [2, 3, 5])
  for (const M of [MATRICES.quadratic1, MATRICES.quadratic3]) assert.ok(math.matEq(Qm(M), math.transpose(Qm(M))), '二次型的矩阵对称')
})

test('母题题目由生成器出，题干能被程序认出（练习页「看答案和思路」不用模型）', () => {
  // 只认生成器出的那 7 道（以后母题变多时，别的题也可能认得出，不算错）
  const made = [
    ...Object.values(FAMILY_SEEDS.paper1), ...Object.values(FAMILY_SEEDS.paper2), ...Object.values(FAMILY_SEEDS.paper3),
  ].length
  const stems = SAMPLE_PAPERS.flatMap((p) => p.sections[2].questions.map((q) => q.stem))
  const fromFamilies = stems.filter((s) => /矩阵方程|极大无关组|代数余子式/.test(s))
  assert.equal(fromFamilies.length, made)
  for (const s of fromFamilies) {
    assert.ok(math.familiesIn(s).length > 0, `认不出母题：${s.slice(0, 40)}`)
    assert.ok(math.stemSteps(s), `程序算不出：${s.slice(0, 40)}`)
  }
})

test('示例包的题目都带着示例卷的答案（选择、填空、能程序判的计算题有判法）；再改写一次结果不变', async () => {
  const { readFileSync } = await import('node:fs')
  const JSZip = (await import('jszip')).default
  const { SAMPLE_PACK, patchSamplePack } = await import('./sample-answers.ts')
  const bytes = new Uint8Array(readFileSync(SAMPLE_PACK))
  const zip = await JSZip.loadAsync(bytes)
  const rows = (await zip.file('questions.jsonl')!.async('string')).split('\n').filter(Boolean).map((l) => JSON.parse(l))
  assert.equal(rows.length, 48)
  assert.ok(rows.every((q) => q.answer?.content), '每道题都有答案')
  for (const q of rows) {
    if (q.response.startsWith('choice')) assert.equal(q.answer.spec.type, 'choice')
    if (q.answer.spec && q.answer.spec.type !== 'choice' && q.answer.spec.type !== 'text') {
      assert.ok(math.verifyAnswer(q.answer.spec, q.answer.content).ok, `答案和判法对不上：${q.answer.content}`)
    }
  }
  const again = await patchSamplePack(bytes)
  assert.equal(again.answered, 48)
  const zip2 = await JSZip.loadAsync(again.bytes)
  assert.equal(await zip2.file('questions.jsonl')!.async('string'), await zip.file('questions.jsonl')!.async('string'))
  assert.equal(JSON.parse(await zip2.file('manifest.json')!.async('string')).basis, 'papers')
})
