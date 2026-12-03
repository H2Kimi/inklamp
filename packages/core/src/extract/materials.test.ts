import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ExamPoint, LlmClient, LlmJsonRequest, MaterialRef, SourcePage } from '../types.ts'
import { chapterNumber, materialChapters, materialChunks } from '../ingest/material.ts'
import { classifySource, sourceRoleFromContent, sourceRoleFromName } from './classify.ts'
import { extractExercises, extractMaterialPoints, materialTier, mergeMaterialPoints, outlineLevel, outlineSignal, weightMaterialPoints } from './materials.ts'

function page(text: string, number = 1, garbled = false): SourcePage {
  return { page: number, text, charCount: text.length, garbled, needsVision: garbled }
}

function fake(answer: (req: LlmJsonRequest<unknown>) => unknown): LlmClient {
  return {
    async chatJson<T>(req: LlmJsonRequest<T>) {
      return {
        data: req.validate(answer(req)), cached: false, costYuan: 0,
        usage: { promptTokens: 0, completionTokens: 0, model: '假模型' },
      }
    },
  }
}

test('类型判断：六种文件名信号及混合关键词', () => {
  assert.equal(sourceRoleFromName('2024期末真题.docx'), 'past_paper')
  assert.equal(sourceRoleFromName('期末复习提纲.pdf'), 'outline')
  assert.equal(sourceRoleFromName('老師劃的重點.jpg'), 'outline')
  assert.equal(sourceRoleFromName('第二章 二叉树.pdf'), 'slides')
  assert.equal(sourceRoleFromName('树.pptx'), 'slides')
  assert.equal(sourceRoleFromName('第 2 章作业.pdf'), 'exercises')
  assert.equal(sourceRoleFromName('Problem Set 2.pdf'), 'exercises')
  assert.equal(sourceRoleFromName('我的期末笔记.txt'), 'notes')
  assert.equal(sourceRoleFromName('離散數學講義.pdf'), 'textbook')
  assert.equal(sourceRoleFromName('材料1.pdf'), undefined)
})

test('类型判断：卷头与分数、题目密度、页数与版面', () => {
  const detect = (...pages: SourcePage[]) => sourceRoleFromContent({ fileName: '材料.pdf', kind: 'pdf', pages })
  assert.equal(detect(page('考 試 試 卷\n题号　得分\n一、计算题（共 20 分）')), 'past_paper')
  assert.equal(detect(page('得分栏\n一、计算题（共 20 分）\n1. 求秩\n2. 求迹')), 'past_paper')
  assert.equal(detect(page('集合\n1. 求交集？\n2. 求并集？\n3. 证明包含关系\n4. 给出反例')), 'exercises')
  assert.equal(detect(page('复习重点\n不考随机变量')), 'outline')
  assert.equal(detect(page('个人笔记\n怎么理解递归')), 'notes')
  assert.equal(detect(...Array.from({ length: 20 }, (_, i) => page(i ? '正文' : '离散数学\nISBN 978-7', i + 1))), 'textbook')
  assert.equal(detect(...Array.from({ length: 4 }, (_, i) => page(i ? '定义' : '第 3 章 二叉树', i + 1))), 'slides')
  assert.equal(detect(page('这是无法确定用途的片段')), undefined)
})

test('类型判断：规则优先，模糊时只把第一页给模型，读不出时落为笔记', async () => {
  const input = { fileName: '资料.pdf', kind: 'pdf' as const, pages: [page('课程材料'.repeat(600)), page('第二页不应发送', 2)] }
  let calls = 0
  const llm = fake((req) => {
    calls++
    assert.equal(req.step, 'classify_source')
    assert.equal(req.model, '轻量型号')
    const { firstPage, pages } = JSON.parse(String(req.user))
    assert.equal(pages, 2)
    assert.equal(firstPage.length, 1600)
    assert.doesNotMatch(firstPage, /第二页/)
    return { role: 'textbook' }
  })
  assert.equal(await classifySource({ ...input, fileName: '笔记.pdf' }, llm), 'notes')
  assert.equal(await classifySource(input, llm, '轻量型号'), 'textbook')
  assert.equal(calls, 1)
  assert.equal(await classifySource(input, fake(() => ({ role: null }))), 'notes')
  assert.equal(await classifySource(input, fake(() => { throw new Error('连接断开') })), 'notes')
  assert.equal(await classifySource({ ...input, pages: [page('乱码', 1, true)] }, llm), 'notes')
  assert.equal(calls, 1)
})

test('资料按标题和页切块，长段也能切开，章节保持页序', () => {
  const text = '# 第十一章 集合\n并集与交集。\n## 第十二章 映射\n' + '映射要定义域和值域。'.repeat(18)
  const first = {
    ...page(text, 3),
    blocks: ['第十一章 集合', '第十二章 映射'].map((text, i) => ({ id: `s:3:${i + 1}`, kind: 'heading', page: 3, order: i + 1, text, from: 'text' }) as const),
  }
  const pages = [first, page('乱码', 4, true), page('第十三章 关系\n等价关系', 5)]
  const chunks = materialChunks(pages, 90)
  const parts = chunks.flat()
  assert.ok(chunks.every((batch) => batch.reduce((n, p) => n + p.text.length, 0) <= 90))
  assert.deepEqual(parts.map((part) => part.page), [3, 3, 3, 3, 5])
  assert.equal(parts[0].heading, '第十一章 集合')
  assert.equal(parts[1].heading, '第十二章 映射')
  assert.deepEqual(materialChapters('教材.pdf', pages), [
    { title: '第十一章 集合', page: 3 }, { title: '第十二章 映射', page: 3 }, { title: '第十三章 关系', page: 5 },
  ])
  assert.deepEqual(materialChapters('上课资料.pdf', [page('映射概念', 3)]), [{ title: '上课资料', page: 3 }])
  assert.equal(chapterNumber('Lecture 06 - AVL Trees'), 6)
  assert.equal(chapterNumber('第两百零一章'), 201)
})

test('知识点提取：出处用原页码，重点和不考的原话需要能在原文里查到', async () => {
  const parts = [{ page: 7, text: '重点：链表的插入。\n不考跳表。\n顺序表用连续空间。' }]
  const model = fake(() => ({ points: [
    { name: '链表插入', aliases: ['链表的插入'], description: '改写相邻结点的指针。', refs: [{ part: 1, mark: '重点：链表的插入', developed: true }] },
    { name: '跳表', description: '用多级索引加速查找。', refs: [{ part: 1, mark: '不考跳表' }] },
    { name: '顺序表', description: '用连续空间储存。', refs: [{ part: 1, mark: '★顺序表', developed: true }] },
  ] }))
  const slides = await extractMaterialPoints(model, { id: '课件', role: 'slides' }, parts)
  assert.equal(slides[0].description, '改写相邻结点的指针。')
  assert.deepEqual(slides[0].refs, [{ sourceId: '课件', page: 7, role: 'slides', signal: 'emphasis', developedChars: Math.floor(parts[0].text.length / 2) }])
  assert.equal(slides[2].refs[0].signal, undefined)
  const outline = await extractMaterialPoints(model, { id: '范围', role: 'outline' }, parts)
  // 划重点写「重点」只算重点层（必考要老师明说必考或大题）；「不考」要对上原文
  assert.deepEqual(outline.map((p) => p.refs[0].signal), ['emphasis', 'exclude', 'emphasis'])
  await assert.rejects(() => extractMaterialPoints(fake(() => ({ points: [
    { name: '链表', description: '链式结构。', refs: [{ part: 2 }] },
  ] })), { id: '课件', role: 'slides' }, parts), /不存在的段落/)
})

test('知识点归并：旧点 id 稳定，合并别名、出处和题目；拒绝重复分组', async () => {
  const a = { name: 'AVL 树', aliases: ['高度平衡树'], refs: [{ sourceId: 's', page: 2, role: 'slides' as const }] }
  const b = { name: '高度平衡树', aliases: [], refs: [{ sourceId: 's', page: 4, role: 'slides' as const }] }
  const c = { name: '二叉树重平衡', aliases: [], refs: [{ sourceId: 'q', page: 1, role: 'exercises' as const }], exerciseIds: ['q1'] }
  const existing = [{ id: '旧点', name: '平衡二叉树', aliases: ['高度平衡树'] }]
  const result = await mergeMaterialPoints(fake((req) => {
    assert.deepEqual(JSON.parse(String(req.user)).candidates.map((p: { name: string }) => p.name), ['二叉树重平衡'])
    return { groups: [{ existing: 'P1', name: '新名字', members: ['C1'] }] }
  }), [a, b, c], existing)
  assert.equal(result.length, 1)
  assert.equal(result[0].id, '旧点')
  assert.equal(result[0].name, '平衡二叉树')
  assert.deepEqual(result[0].refs.map((r) => r.page), [2, 4, 1])
  assert.deepEqual(result[0].exerciseIds, ['q1'])
  await assert.rejects(() => mergeMaterialPoints(fake(() => ({ groups: [
    { existing: null, name: '甲', members: ['C1', 'C1'] },
  ] })), [a, c]), /重复或不存在/)
  const newPoint = await mergeMaterialPoints(fake(() => assert.fail('同名候选无需调用模型')), [a, { ...a, refs: b.refs }])
  assert.equal(newPoint.length, 1)
  assert.equal(newPoint[0].refs.length, 2)
})

test('跨资料的同义词先对齐，划重点和课件页合到同一个知识点', async () => {
  const candidates = [
    { name: '认知基模', aliases: ['基模', 'Schema'], refs: [{ sourceId: 's', page: 7, role: 'slides' as const }] },
    { name: '基模', aliases: ['schema'], refs: [{ sourceId: 't', page: 3, role: 'textbook' as const }] },
    { name: '基模', aliases: [], refs: [{ sourceId: 'o', page: 1, role: 'outline' as const, signal: 'must' as const }] },
  ]
  const [point] = await mergeMaterialPoints(fake(() => assert.fail('明确同义的候选不需要模型再分组')), candidates)
  assert.equal(point.name, '基模')
  assert.ok(point.aliases.includes('认知基模'))
  assert.equal(point.refs.length, 3)
  assert.equal(materialTier(point.refs, 0), 'must')
})

test('提纲单列的知识点保留各自名称和分层，课件补充范围一致的页', async () => {
  const outline: MaterialRef = { sourceId: 'o', page: 1, role: 'outline', signal: 'must' }
  const slide: MaterialRef = { sourceId: 's', page: 7, role: 'slides' }
  const result = await mergeMaterialPoints(fake((req) => {
    const { existing, candidates } = JSON.parse(String(req.user))
    assert.deepEqual(existing.map((p: { name: string }) => p.name), ['基模', '自我基模'])
    assert.deepEqual(candidates.map((p: { name: string }) => p.name), ['认知基模', '自我概念'])
    return { groups: [
      { existing: 'P1', name: '基模和自我基模', members: ['C1'] },
      { existing: null, name: '自我概念', members: ['C2'] },
    ] }
  }), [
    { name: '基模', aliases: ['自我基模'], refs: [outline] },
    { name: '自我基模', aliases: ['基模'], refs: [outline] },
    { name: '认知基模', aliases: [], refs: [slide] },
    { name: '自我概念', aliases: ['自我基模'], refs: [{ ...slide, page: 8 }] },
  ])
  assert.deepEqual(result.map((p) => [p.name, materialTier(p.refs, 0)]), [
    ['基模', 'must'], ['自我基模', 'must'], ['自我概念', 'low'],
  ])
  assert.deepEqual(result[0].refs.map((r) => r.page), [1, 7])
})

test('提习题：保留条件和原选项，归属有出处，缺选项时可继续分析', async () => {
  const parts = [{ page: 8, text: '给出 4 的倍数。\n下列哪些数能被 4 整除？A. 8 B. 6\n判断正误：12 能被 4 整除。' }]
  const result = await extractExercises(fake(() => ({ questions: [
    { part: 1, stem: '给出 4 的倍数。', response: 'choice_single', topic: '整除与倍数' },
    { part: 1, stem: '下列哪些数能被 4 整除？', response: 'choice_multi', options: ['A. 8', 'B. 6'], topic: '整除与倍数' },
    { part: 1, stem: '判断正误：12 能被 4 整除。', response: 'choice_single', options: ['对'], topic: '整除与倍数' },
  ] })), '习题', parts)
  assert.deepEqual(result.map((r) => r.question.response), ['short_text', 'choice_multi', 'true_false'])
  assert.deepEqual(result[1].question.options, ['8', '6'])
  assert.equal(result[0].question.score, 0)
  assert.equal(result[0].candidate.name, '整除与倍数')
  assert.deepEqual(result[0].candidate.exerciseIds, [result[0].question.id])
  assert.deepEqual(result[0].candidate.refs, [{ sourceId: '习题', page: 8, role: 'exercises' }])
})

test('按材料分层和权重：不考优先，其次点名、强调、反复练或展开较多', () => {
  const ref: MaterialRef = { sourceId: 's', page: 1, role: 'slides' }
  const must: MaterialRef = { ...ref, role: 'outline', signal: 'must' }
  assert.equal(materialTier([must, { ...must, page: 2, signal: 'exclude' }], 4), 'none')
  assert.equal(materialTier([must], 0), 'must')
  assert.equal(materialTier([{ ...ref, signal: 'emphasis' }], 0), 'key')
  assert.equal(materialTier([ref], 2), 'key')
  assert.equal(materialTier(Array.from({ length: 3 }, (_, i) => ({ ...ref, page: i + 1, developedChars: 75 })), 0), 'key')
  assert.equal(materialTier([{ ...ref, role: 'textbook', developedChars: 600 }], 0), 'key')
  assert.equal(materialTier([{ ...ref, role: 'notes', developedChars: 900 }], 1), 'low')
  assert.equal(materialTier(Array(3).fill({ ...ref, developedChars: 99 }), 0), 'low')
  const points = (['must', 'key', 'low', 'none'] as const).map((tier) => ({ tier } as ExamPoint))
  const weights = weightMaterialPoints(points).map((p) => p.priorityWeight!)
  assert.deepEqual(weights.map(Math.round), [50, 33, 17, 0])
  assert.ok(Math.abs(weights.reduce((a, b) => a + b, 0) - 100) < 1e-8)
  assert.equal(weightMaterialPoints([points[3]])[0].priorityWeight, 0)
})

test('划重点的层级：老师写的必考、大题 → 必考；重点、选择填空 → 重点；了解、不单独出题 → 了解；不考要对上原文', async () => {
  const text = [
    '期末复习重点',
    '1. 条件概率与乘法公式 —— 必考，大题',
    '2. 全概率公式、贝叶斯公式 —— 计算题',
    '3. 古典概型 —— 选择填空',
    '4. 事件的运算、德摩根律 —— 了解，不单独出题',
    '本章第三节内容不列入考试范围。',
    '必考：二项分布、泊松分布；了解：几何分布',
    '二、了解内容',
    '5. 概率的公理化定义',
  ].join('\n')
  const sig = (name: string, mark: string | null = null, aliases: string[] = []) => outlineSignal(text, { name, aliases }, mark)
  assert.equal(sig('条件概率与乘法公式'), 'must')
  assert.equal(sig('全概率公式'), 'must')
  assert.equal(sig('古典概型'), 'emphasis')
  assert.equal(sig('事件的运算与德摩根律', '4. 事件的运算、德摩根律 —— 了解，不单独出题'), 'low', '名字对不上时用逐字的 mark')
  assert.equal(sig('德摩根律'), 'low', '名字出现在那一句里')
  assert.equal(sig('泊松分布'), 'must')
  assert.equal(sig('几何分布'), 'low', '同一行里分号隔开的两句各算各的')
  assert.equal(sig('概率的公理化定义'), 'low', '没写层级时看上面的小标题')
  // 「不考」改写过、对不上原文：不给信号（不能反过来记成必考），等学生确认
  assert.equal(sig('第三节的内容', '第三节不列入考试范围'), undefined)
  assert.equal(sig('第三节的内容', '本章第三节内容不列入考试范围'), 'exclude')
  // 原文里找不到、模型的引用也不像不考：按重点
  assert.equal(sig('大数定律', null), 'emphasis')
  assert.deepEqual(['必考', '大题', '重点', '选择', '了解', '不单独出题', '不考', '随便看看'].map(outlineLevel),
    ['must', 'must', 'emphasis', 'emphasis', 'low', 'low', 'exclude', null])

  const refs = (signal: MaterialRef['signal']): MaterialRef[] => [{ sourceId: 'o', page: 1, role: 'outline', ...(signal ? { signal } : {}) }]
  const slides: MaterialRef[] = [1, 2, 3].map((page) => ({ sourceId: 's', page, role: 'slides', developedChars: 400, signal: 'emphasis' }))
  assert.equal(materialTier([...refs('low'), ...slides], 3), 'low', '老师说了解：课件讲得多、习题多也只排了解')
  assert.equal(materialTier(refs('emphasis'), 0), 'key')
  assert.equal(materialTier([...refs('low'), ...refs('must')], 0), 'must')
})
