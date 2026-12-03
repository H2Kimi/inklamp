import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bigrams, containment, courseAliases, keywordIn, keywordMatch, normalize, relevance, stripNumbering, stripTags, topicConflict, topicContext } from './text.ts'
import { locateChapter, matchPages, meaningfulPart } from './match.ts'

const STOP = ['线性代数', '线代']

test('规范化：去标签、全角转半角、去标点和虚词', () => {
  assert.equal(stripTags('<em class="keyword">线性代数</em>入门 &amp; 习题'), '线性代数入门 & 习题')
  assert.equal(normalize('Ｎ阶行列式的定义（一）'), 'n阶行列式定义')
  // 括号里一两个字的补充说明去掉，前后连成词
  assert.equal(normalize('行列式按行（列）展开'), '行列式按行展开')
  assert.equal(normalize('矩阵（含分块矩阵）'), '矩阵 含分块矩阵')
  assert.equal(normalize('矩阵与向量，和  秩'), '矩阵向量 秩')
})

test('去编号：常见的分 P 编号写法', () => {
  assert.equal(stripNumbering('1.1-行列式的概念'), '行列式的概念')
  assert.equal(stripNumbering('2.8 逆矩阵1'), '逆矩阵1')
  assert.equal(stripNumbering('4.5～4.6 方程组解的结构和求解'), '方程组解的结构和求解')
  assert.equal(stripNumbering('第三节 n阶行列式'), 'n阶行列式')
  assert.equal(stripNumbering('P5 特征值'), '特征值')
  assert.equal(stripNumbering('（二）克拉默法则'), '克拉默法则')
  assert.equal(stripNumbering('1.3n阶行列式'), 'n阶行列式')
  // 不是编号的数字不动
  assert.equal(stripNumbering('2阶行列式'), '2阶行列式')
  assert.equal(stripNumbering('n阶行列式'), 'n阶行列式')
})

test('二元组与覆盖率', () => {
  const a = bigrams(normalize('行列式'))
  assert.deepEqual([...a].sort(), ['列|式', '行|列'])
  assert.deepEqual([...bigrams('秩')], ['秩'])
  assert.equal(containment(a, bigrams(normalize('行列式的性质'))), 1)
  assert.equal(containment(new Set(), a), 0)
})

test('关键词命中：子串或长词的二元组覆盖', () => {
  assert.ok(keywordIn('代数余子式', '按行展开与代数余子式'))
  assert.ok(!keywordIn('特征值', '矩阵的秩'))
  assert.equal(keywordMatch('特征值和特征向量', '5.1 特征值与特征向量的定义'), 'exact')
  assert.equal(keywordMatch('行列式的性质', '行列式性质'), 'exact')
  // 长词中间插了字也能命中（近似命中：打分算半个，不显示成命中词）
  assert.ok(keywordIn('行列式按行展开', '行列式按一行展开'))
  assert.equal(keywordMatch('行列式按行展开', '行列式按一行展开'), 'fuzzy')
  assert.equal(keywordMatch('代数余子式', '余子式与代数余子式'), 'exact')
  assert.equal(keywordMatch('代数余子式之和', '余子式与代数余子式'), 'fuzzy')
  const r = relevance({ title: '代数余子式的线性组合', keywords: ['代数余子式之和'] }, '余子式与代数余子式', { stop: STOP })
  assert.deepEqual(r.hits, [])
  assert.ok(r.keywordScore > 0)
})

test('课程名简称', () => {
  assert.deepEqual(courseAliases('线性代数'), ['线性代数', '线代'])
  assert.deepEqual(courseAliases('概率论与数理统计'), ['概率论与数理统计'])
})

test('相关度：对的标题明显高于不相关的', () => {
  const seg = { title: 'n 阶行列式的定义', keywords: ['n阶行列式', '逆序数', '排列'] }
  const good = relevance(seg, '1.3 n阶行列式', { stop: STOP })
  const mid = relevance(seg, '1.2 排列与逆序', { stop: STOP })
  const bad = relevance(seg, '5.1 特征值和特征向量的定义与关系', { stop: STOP })
  assert.ok(good.score > mid.score, `${good.score} > ${mid.score}`)
  assert.ok(mid.score > bad.score, `${mid.score} > ${bad.score}`)
  assert.ok(good.hits.includes('n阶行列式'))
  assert.ok(bad.score < 0.2)
})

test('相关度：课程名不算相似（每个视频标题都有）', () => {
  const seg = { title: '线性代数里的矩阵乘法', keywords: ['矩阵乘法'] }
  const r = relevance(seg, '【线性代数】特征值', { stop: STOP })
  assert.equal(r.hits.length, 0)
  assert.ok(r.score < 0.15, String(r.score))
})

test('分 P 匹配：在整套课里找到对应的那一集', () => {
  const pages = [
    { page: 1, part: '线性代数视频2.0版 说明', durationSec: 180 },
    { page: 2, part: '1.1 二三阶行列式', durationSec: 1620 },
    { page: 3, part: '1.2 排列与逆序', durationSec: 1740 },
    { page: 4, part: '1.3 n阶行列式', durationSec: 3000 },
    { page: 5, part: '1.4 行列式的性质', durationSec: 3780 },
    { page: 6, part: '1.5 行列式按一行（列）展开', durationSec: 2820 },
    { page: 20, part: '2.9 矩阵的初等变换', durationSec: 2880 },
    { page: 37, part: '5.1 特征值和特征向量的定义与关系', durationSec: 1380 },
  ]
  const top = (title: string, keywords: string[]) => matchPages({ title, keywords }, pages, { stop: STOP })[0]
  assert.equal(top('行列式的性质', ['行列式性质', '转置']).page, 5)
  assert.equal(top('按一行展开', ['代数余子式', '按行展开']).page, 6)
  assert.equal(top('初等行变换', ['初等变换', '行阶梯形']).page, 20)
  assert.equal(top('特征值的定义', ['特征值', '特征向量']).page, 37)
  // 说明页不该排在前面
  const all = matchPages({ title: '二阶和三阶行列式', keywords: ['对角线法则'] }, pages, { stop: STOP })
  assert.equal(all[0].page, 2)
})

test('分 P 名是文件名时没有信息', () => {
  assert.ok(!meaningfulPart('1647147166273.mp4'))
  assert.ok(!meaningfulPart('  '))
  assert.ok(meaningfulPart('1.1 行列式'))
  const r = matchPages({ title: '行列式', keywords: [] }, [{ page: 1, part: 'video.mp4', durationSec: 60 }])
  assert.equal(r[0].score, 0)
})

test('章节定位：找到最相关的一章，太弱时返回 null', () => {
  const vp = [
    { from: 0, to: 90, content: '二阶行列式的计算' },
    { from: 90, to: 999, content: '三角形法计算行列式' },
    { from: 999, to: 1465, content: '范德蒙德行列式' },
    { from: 1465, to: 1908, content: '爪形行列式' },
  ]
  const m = locateChapter({ title: '范德蒙德行列式', keywords: ['范德蒙德'] }, vp, { stop: STOP })
  assert.ok(m)
  assert.equal(m.from, 999)
  assert.equal(m.to, 1465)
  assert.equal(locateChapter({ title: '二次型的正定性', keywords: ['正定'] }, vp, { stop: STOP }), null)
  assert.equal(locateChapter({ title: '行列式', keywords: [] }, [], {}), null)
})

test('章节定位：相邻两章都相关且不长时合并', () => {
  const vp = [
    { from: 0, to: 33, content: '引言' },
    { from: 33, to: 300, content: '特征值与特征向量的定义' },
    { from: 300, to: 620, content: '特征值与特征向量的求法' },
    { from: 620, to: 1800, content: '相似对角化' },
  ]
  const m = locateChapter({ title: '特征值与特征向量', keywords: ['特征值', '特征向量'] }, vp, { stop: STOP })
  assert.ok(m)
  assert.equal(m.from, 33)
  assert.equal(m.to, 620)
})

test('数字修饰冲突：四阶对二阶减分，二阶对「二阶三阶」不减', () => {
  const seg = { title: '用性质计算四阶行列式', keywords: ['行列式的计算', '四阶行列式'] }
  const vp = [
    { from: 0, to: 90, content: '二阶行列式的计算' },
    { from: 90, to: 999, content: '三角形法计算行列式' },
    { from: 999, to: 1465, content: '范德蒙德行列式' },
  ]
  // 「二阶行列式的计算」减分后和「三角形法计算行列式」差不多：定位不确定，宁可只到集
  const m = locateChapter(seg, vp, { stop: STOP })
  assert.ok(m === null || m.content === '三角形法计算行列式', JSON.stringify(m))
  const ok = relevance({ title: '二阶行列式的定义', keywords: ['二阶行列式'] }, '1.1 二阶三阶行列式', { stop: STOP })
  const bad = relevance({ title: '用性质计算四阶行列式', keywords: ['四阶行列式'] }, '1.1 二阶三阶行列式', { stop: STOP })
  assert.ok(ok.score > 0.5)
  assert.ok(bad.score < ok.score / 2, `${bad.score} vs ${ok.score}`)
  assert.ok(relevance({ title: 'n 阶行列式的定义', keywords: [] }, '1.2 n阶行列式', { stop: STOP }).score > 0.5)
})

test('章节定位：别处有分数差不多的章时不给时间；太短的章不算', () => {
  const seg = { title: '线性相关性的证明', keywords: ['线性相关性'] }
  const vp = [
    { from: 0, to: 627, content: '数字型向量组的线性相关性' },
    { from: 627, to: 900, content: '线性表示' },
    { from: 900, to: 1500, content: '抽象型向量组的线性相关性' },
  ]
  assert.equal(locateChapter(seg, vp, { stop: STOP }), null)
  assert.equal(locateChapter({ title: '合同矩阵', keywords: ['合同'] }, [{ from: 0, to: 20, content: '合同矩阵' }, { from: 20, to: 600, content: '正定' }], { stop: STOP }), null)
  // 前一章接近时和前一章合并
  const m = locateChapter({ title: '特征值', keywords: ['特征值'] }, [
    { from: 0, to: 60, content: '开场' },
    { from: 60, to: 300, content: '特征值的定义' },
    { from: 300, to: 600, content: '特征值的计算' },
    { from: 600, to: 1200, content: '二次型' },
  ], { stop: STOP })
  assert.ok(m)
  assert.equal(m.from, 60)
  assert.equal(m.to, 600)
})

test('章节定位：缺 to 时用下一章的 from 或总时长', () => {
  const m = locateChapter({ title: '矩阵的秩', keywords: ['秩'] }, [
    { from: 0, to: Number.NaN, content: '开场' },
    { from: 60, to: Number.NaN, content: '矩阵的秩' },
  ], { durationSec: 600 })
  assert.ok(m)
  assert.equal(m.from, 60)
  assert.equal(m.to, 600)
})

test('别的课的话题：只命中几节课通用的词、又出现别的课的专有词才算冲突', () => {
  // 第 7 课「矩阵的秩」第 3 段；别的课有「初等变换求逆矩阵」「矩阵方程」「二次型」
  const seg = { title: '用初等变换求秩的步骤', keywords: ['初等行变换', '行阶梯形', '求秩步骤'] }
  const own = { texts: ['矩阵的秩', '从行阶梯形看矩阵的秩', '初等变换不改变秩'], keywords: ['矩阵的秩', '初等行变换', '行阶梯形'] }
  const others = ['初等变换求逆矩阵', '初等行变换', '逆矩阵', '求逆矩阵', '矩阵方程', '二次型', '矩阵的秩', '秩']
  const ctx = topicContext(seg, own, others, STOP)
  assert.ok(!ctx.distinctive.includes('初等行变换'), '别的课也用的词不算这一段独有的')
  assert.ok(ctx.distinctive.includes('行阶梯形'))
  assert.ok(!ctx.others.includes('矩阵的秩'), '这节课自己的词不算别的话题')
  assert.ok(!ctx.others.includes('秩'), '不到 3 个字的词不算')
  assert.equal(topicConflict(ctx, '2.4 初等行变换法求逆矩阵', STOP), '逆矩阵')
  assert.equal(topicConflict(ctx, '初等行变换求矩阵的秩', STOP), null)
  assert.equal(topicConflict(ctx, '用行阶梯形求逆矩阵和秩', STOP), null, '命中这一段独有的词就不算')
  // 别的课的词包含这节课的关键词时不算别的话题（讲逆矩阵的课，「求逆矩阵」是自己的）
  const inv = topicContext({ title: '用伴随矩阵求逆', keywords: ['伴随矩阵'] }, { texts: ['逆矩阵'], keywords: ['逆矩阵', '伴随矩阵'] }, ['伴随矩阵', '求逆矩阵'], STOP)
  assert.equal(topicConflict(inv, '伴随矩阵法求逆矩阵', STOP), null)
})
