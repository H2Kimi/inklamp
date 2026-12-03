import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fakeLlm } from './fake-llm.ts'
import { extractPaper, validateExtract, resolveScores } from './paper.ts'
import { normalizeStem, questionIdFor, stripOptionLabel, stripSectionNo, normalizeYear, clipMiddle } from './normalize.ts'

const RAW = {
  header: { school: '某大学', term: '2024～2025学年度第一学期', title: '《线性代数》期末考试试卷', form: '闭卷笔试', minutes: 120, totalScore: null, paperCode: '1-B' },
  year: null,
  kind: 'final',
  sections: [
    {
      title: '一、单项选择题', note: '（每小题3分，共6分）', displayType: '单项选择题', perScore: 3, sectionTotal: 6,
      questions: [
        { no: 1, score: null, response: 'choice_single', stimulus: 'none', stem: '设$A$为$n$阶方阵，则（ ）', options: ['A. $|A|=0$', '(B) $|A|\\ne 0$'] },
        { no: 2, score: null, response: 'choice_single', stem: '下列说法正确的是（ ）', options: ['甲', '乙', '丙', '丁'] },
      ],
    },
    {
      title: '二、证明题', note: '（本大题共10分）', displayType: '证明题', perScore: null, sectionTotal: 10,
      questions: [{ no: 1, score: null, response: 'proof', stimulus: 'none', stem: '证明：$\\beta_1,\\cdots,\\beta_m$ 线性无关．' }],
    },
  ],
}

test('extractPaper：组装 Paper、补分值、核对总分、默认关思考', async () => {
  const { llm, reqs } = fakeLlm([RAW])
  const paper = await extractPaper(llm, { sourceId: 'src1', fileName: '线代.docx', text: '……' })
  assert.equal(reqs[0].step, 'extract_paper')
  assert.equal(reqs[0].thinking, 'disabled')
  assert.equal(reqs[0].temperature, 0)
  assert.match(reqs[0].promptVersion, /^extract-paper-v\d+$/)
  assert.doesNotMatch(String(reqs[0].user), /线代\.docx/, '提示词里不放文件名（缓存键不随文件名变）')
  assert.equal(paper.id, 'src1')
  assert.equal(paper.year, '2024-2025')
  assert.equal(paper.code, '1-B')
  assert.equal(paper.kind, 'final')
  assert.equal(paper.questions.length, 3)
  assert.deepEqual(paper.questions.map((q) => q.score), [3, 3, 10])
  assert.deepEqual(paper.questions.map((q) => q.no), [1, 2, 1])
  assert.equal(paper.questions[0].section, '一、单项选择题')
  assert.deepEqual(paper.questions[0].options, ['$|A|=0$', '$|A|\\ne 0$'])
  assert.equal(paper.questions[0].grading.strategy, 'exact')
  assert.equal(paper.questions[2].grading.strategy, 'step_rubric')
  assert.equal(paper.questions[0].stimulus, 'none')
  assert.equal(paper.questions[1].stimulus, 'none') // 缺省补 none
  assert.match(paper.questions[0].id, /^[0-9a-f]{16}$/)
  assert.equal(paper.questions[0].id, questionIdFor('设$A$为$n$阶方阵，则（ ）', ['$|A|=0$', '$|A|\\ne 0$']))
  // 卷头没写总分 → 用各大题「共 x 分」之和
  assert.deepEqual(paper.scoreCheck, { expected: 16, actual: 16, ok: true })
})

test('extractPaper：ingest 读到的卷头优先；stepSuffix', async () => {
  const { llm, reqs } = fakeLlm([RAW])
  const paper = await extractPaper(
    llm,
    { sourceId: 's', fileName: 'x.docx', text: 't', header: { totalScore: 100, school: '真学校' } },
    { stepSuffix: 'run2', thinking: 'low' },
  )
  assert.equal(reqs[0].step, 'extract_paper:run2')
  assert.equal(reqs[0].thinking, 'low')
  assert.equal(paper.header.school, '真学校')
  assert.deepEqual(paper.scoreCheck, { expected: 100, actual: 16, ok: false })
})

test('同一卷里题干相同的题 id 不冲突', async () => {
  const raw = structuredClone(RAW) as any
  raw.sections[1].questions.push({ ...raw.sections[1].questions[0] })
  const { llm } = fakeLlm([raw])
  const paper = await extractPaper(llm, { sourceId: 's', fileName: 'x', text: 't' })
  const ids = paper.questions.map((q) => q.id)
  assert.equal(new Set(ids).size, ids.length)
  assert.deepEqual(paper.questions.slice(2).map((q) => q.score), [5, 5]) // 共 10 分平均
})

test('validateExtract：给出具体原因', () => {
  assert.throws(() => validateExtract([]), /顶层必须是 JSON 对象/)
  assert.throws(() => validateExtract({ sections: [] }), /非空数组/)
  const bad = structuredClone(RAW) as any
  bad.sections[0].questions[0].response = 'single_choice'
  bad.sections[0].questions[1].options = ['只有一个']
  bad.sections[1].questions[0].stem = ''
  assert.throws(() => validateExtract(bad), (e: Error) => {
    assert.match(e.message, /sections\[0\]\.questions\[0\]\.response「single_choice」/)
    assert.match(e.message, /sections\[0\]\.questions\[1\] 是选择题但 options 少于 2 个/)
    assert.match(e.message, /sections\[1\]\.questions\[0\]\.stem 为空/)
    return true
  })
})

test('resolveScores：题目自标 > 每小题 > 大题平均', () => {
  const base = { title: 't', note: '', displayType: 'x' }
  const q = (score: number | null) => ({ score, response: 'blank' as const, stimulus: 'none' as const, stem: 's' })
  assert.deepEqual(resolveScores({ ...base, perScore: 3, sectionTotal: 9, questions: [q(null), q(4), q(null)] }), [3, 4, 3])
  assert.deepEqual(resolveScores({ ...base, perScore: null, sectionTotal: 30, questions: [q(null), q(null)] }), [15, 15])
  assert.deepEqual(resolveScores({ ...base, perScore: null, sectionTotal: 30, questions: [q(12), q(null)] }), [12, 18])
  assert.deepEqual(resolveScores({ ...base, perScore: null, sectionTotal: null, questions: [q(null)] }), [0])
})

test('normalizeStem：空白、全角、LaTeX 写法差异、填空横线都不影响 id', () => {
  const a = '设$A=\\begin{pmatrix}a&2\\\\-1&4\\end{pmatrix}$，若$|AB|=18$，则$a=${paren}'
  const b = '设 $A = \\begin{pmatrix} a & 2 \\\\ -1 & 4 \\end{pmatrix}$ ，若 $|AB| = 18$，则 $a =$（        ）．'
  assert.equal(normalizeStem(a), normalizeStem(b))
  assert.equal(normalizeStem('则$a$的值为{blank}．'), normalizeStem('则 $a$ 的值为 ______'))
  assert.equal(normalizeStem('$X^{\\mathrm{T}}AX$，$\\alpha_1,\\cdots,\\alpha_m$'), normalizeStem('$X^{T}AX$，$\\alpha_1,\\ldots,\\alpha_m$'))
  assert.notEqual(questionIdFor('下列正确的是', ['甲', '乙']), questionIdFor('下列正确的是', ['丙', '丁']))
  assert.equal(questionIdFor('下列正确的是', ['A. 甲', '(B) 乙']), questionIdFor('下列正确的是', ['甲', '乙']))
})

test('小工具', () => {
  assert.equal(stripOptionLabel('（A）$k\\alpha_1$'), '$k\\alpha_1$')
  assert.equal(stripOptionLabel('Ｃ．相似'), '相似')
  assert.equal(stripOptionLabel('Ab 矩阵'), 'Ab 矩阵')
  assert.equal(stripSectionNo('一、单项选择题（每小题3分）'), '单项选择题')
  assert.equal(stripSectionNo('第二部分 计算题'), '计算题')
  assert.equal(normalizeYear('2024～2025学年度第一学期'), '2024-2025')
  assert.equal(normalizeYear('2024-25'), '2024-2025')
  assert.equal(normalizeYear('没有年份'), undefined)
  const s = '设' + 'x'.repeat(300) + '，求矩阵X．'
  const c = clipMiddle(s, 200)
  assert.equal(c.length, 200)
  assert.ok(c.endsWith('求矩阵X．'))
})

test('extractPaper：同一份卷子换个文件名，提示词完全相同（缓存能命中）', async () => {
  const a = fakeLlm([RAW])
  const b = fakeLlm([RAW])
  await extractPaper(a.llm, { sourceId: 's', fileName: '2024-25线代A卷.docx', text: '一、选择题' })
  await extractPaper(b.llm, { sourceId: 's', fileName: '线代期末.docx', text: '一、选择题' })
  assert.equal(a.reqs[0].user, b.reqs[0].user)
})
