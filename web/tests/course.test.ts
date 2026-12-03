// 建课 / 资料页的纯函数：识别文字里的表格、上传中的占位行。运行：web/ 下 npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseTable, splitTables } from '../src/lib/md-table.ts'
import { uploadRowNames } from '../src/lib/vision-images.ts'

test('splitTables：卷头分数表排成表格，前后文字照常', () => {
  const text = '专业班级：____\n\n| 题号 | 一 | 二 |\n| --- | --- | --- |\n| 得分 | | |\n\n一、单项选择题'
  assert.deepEqual(splitTables(text), [
    { t: 'text', text: '专业班级：____\n' },
    { t: 'table', rows: [['题号', '一', '二'], ['得分', '', '']] },
    { t: 'text', text: '一、单项选择题' },
  ])
})

test('splitTables：没有分隔行的竖线行、单独一行，都不当表格', () => {
  assert.deepEqual(splitTables('| a | b |\n| c | d |'), [{ t: 'text', text: '| a | b |\n| c | d |' }])
  assert.deepEqual(splitTables('|x| 的绝对值'), [{ t: 'text', text: '|x| 的绝对值' }])
  assert.deepEqual(splitTables(''), [{ t: 'text', text: '' }])
})

test('splitTables：表格在最后、文字在最后都不丢', () => {
  assert.deepEqual(splitTables('前\n| a |\n| - |\n'), [
    { t: 'text', text: '前' },
    { t: 'table', rows: [['a']] },
    { t: 'text', text: '' },
  ])
})

test('parseTable：去掉首尾竖线和分隔行', () => {
  assert.deepEqual(parseTable('| 得分 | |\n| --- | --- |'), [['得分', '']])
})

test('uploadRowNames：合并上传时，非照片文件逐个一行，照片合成一行', () => {
  const files = [{ name: '1.jpg' }, { name: '卷子.pdf' }, { name: '2.png' }, { name: '3.heic' }]
  assert.deepEqual(uploadRowNames(files, '期末 A 卷 照片'), ['卷子.pdf', '期末 A 卷 照片'])
  assert.deepEqual(uploadRowNames(files), ['1.jpg', '卷子.pdf', '2.png', '3.heic'])
  assert.deepEqual(uploadRowNames([{ name: '卷子.pdf' }], '照片'), ['卷子.pdf'])
})

/* ---------------- M2-B：建课与资料给学生看的文字（components/course/student.ts） ---------------- */
import type { Course, ForecastPayload, Job, Source } from '../src/api/types.ts'
import { masteryCopy, usesMaterialBasis } from '../src/components/course/progress.ts'
import {
  courseNameFromFile, courseNameFromSources, courseNameFromTitle, etaText, isUsablePaper, remainingSeconds, studentWarning, yuanText,
} from '../src/components/course/student.ts'

const src = (p: Partial<Source>): Source => ({
  id: 'x', courseId: 'c', fileName: 'a.docx', kind: 'docx', role: 'past_paper', size: 1, warnings: [], converted: false,
  pageCount: 1, charCount: 100, visionPages: 0, createdAt: '', ...p,
})

test('课程名：卷子标题和文件名里读，读不出来不瞎猜', () => {
  assert.equal(courseNameFromTitle('《线性代数》期末考试试卷'), '线性代数')
  assert.equal(courseNameFromTitle('2023-2024学年第一学期大学物理期末试卷'), '大学物理')
  assert.equal(courseNameFromTitle('期末考试试卷'), undefined)
  assert.equal(courseNameFromFile('线性代数期末试卷_2023-2024学年第一学期(1-A).docx'), '线性代数')
  assert.equal(courseNameFromFile('概率论与数理统计 期末考试.docx'), '概率论与数理统计')
  assert.equal(courseNameFromFile('2023-2024 期末 A 卷 照片'), undefined)
  assert.equal(courseNameFromFile('IMG_2025B-1.jpg'), undefined)
  const sources = [src({ header: { title: '《线性代数》期末考试试卷' } }), src({ header: { title: '《线性代数》期末考试试卷' } }), src({ role: 'notes', header: { title: '《高数》期末试卷' } })]
  assert.equal(courseNameFromSources(sources), '线性代数')
})

test('往年卷套数：读不了的旧版 .doc、0 页的不算', () => {
  assert.equal(isUsablePaper(src({})), true)
  assert.equal(isUsablePaper(src({ kind: 'legacy_office', pageCount: 0 })), false)
  assert.equal(isUsablePaper(src({ pageCount: 0 })), false)
  assert.equal(isUsablePaper(src({ role: 'notes' })), false)
  // 还没识别的照片有页，算一套（点「开始分析」时先识别）
  assert.equal(isUsablePaper(src({ kind: 'image', charCount: 0, visionPages: 2, pageCount: 2 })), true)
})

test('资料提示换成人话：不出现函数名、LibreOffice、文字层', () => {
  const doc = studentWarning('.doc 是老格式，不能直接解析：请用 Word/WPS/PowerPoint 另存为 .docx，或在装了 LibreOffice 的电脑上自动转换（convertLegacyOffice）', src({ kind: 'legacy_office' }))
  assert.match(doc!, /旧版 Word 文件.*另存为.*\.docx/)
  assert.doesNotMatch(doc!, /LibreOffice|convertLegacyOffice/)
  const ppt = studentWarning('.ppt 是老格式，不能直接解析：请用 Word/WPS/PowerPoint 另存为 .pptx，或在装了 LibreOffice 的电脑上自动转换（convertLegacyOffice）', src({ kind: 'legacy_office' }))
  assert.match(ppt!, /旧版 PPT/)
  assert.doesNotMatch(studentWarning('原件是老格式（.doc），已用本机 LibreOffice 转成 .docx 后解析，版式和公式可能有出入', src({}))!, /LibreOffice/)
  // 公式多的 PDF：还有页要识别时一句话说为什么，识别完不再提
  const heavy = '第 1、2、3 页公式较多：PDF 文字层的公式结构可能不完整'
  assert.equal(studentWarning(heavy, src({ kind: 'pdf', visionPages: 3 })), '公式多，直接读可能读错，建议识别')
  assert.equal(studentWarning(heavy, src({ kind: 'pdf', visionPages: 0 })), null)
  assert.equal(studentWarning('图片需要视觉识别', src({ kind: 'image', visionPages: 1 })), null)
  assert.equal(studentWarning('文件不是 UTF-8，已按 GBK/GB18030 解码', src({ kind: 'txt' })), null)
  for (const w of [heavy, 'PDF 没有可用的文字层（可能是扫描件），需要视觉识别', '文字层有乱码：私用区字符']) {
    const out = studentWarning(w, src({ kind: 'pdf', visionPages: 2 }))
    assert.ok(out === null || !/文字层|视觉识别/.test(out), `${w} → ${out}`)
  }
})

test('报价和时长的写法', () => {
  assert.equal(yuanText(0), '不花钱')
  assert.equal(yuanText(0.0041), '约 ¥0.01')
  assert.equal(yuanText(0.0523), '约 ¥0.06')
  assert.equal(etaText(35), '不到 1 分钟')
  assert.equal(etaText(61), '约 2 分钟')
  const job = { steps: [
    { key: 'extract:a', status: 'done' }, { key: 'extract:b', status: 'running' }, { key: 'extract:c', status: 'pending' },
    { key: 'merge', status: 'pending' }, { key: 'stats', status: 'pending' },
  ] } as unknown as Job
  assert.equal(remainingSeconds(job), 6 + 12 + 8 + 1)
})

test('预计分开关：按资料估计只看掌握进度，往年卷和旧数据保留预计分', () => {
  const course = { id: 'c' } as Course
  assert.equal(usesMaterialBasis(course), false)
  assert.equal(usesMaterialBasis({ ...course, basis: 'papers' } as Course), false)
  assert.equal(usesMaterialBasis({ ...course, basis: 'materials' } as Course), true)
  assert.equal(usesMaterialBasis({ ...course, basis: null } as Course), false)
  const point = { name: '集合', pAtExam: 0.6, phase: 'unseen' } as const
  const progress: (ForecastPayload['points'][number] & { memory?: 'fading' | 'solid' })[] = [
    { ...point, pointId: '1', w: 40, memory: 'solid' },
    { ...point, pointId: '2', w: 30, phase: 'review', memory: 'fading' },
    { ...point, pointId: '3', w: 30, phase: 'review' },
    { ...point, pointId: '4', w: 0, memory: 'solid' },
  ]
  assert.equal(masteryCopy(progress), '3 个知识点里，掌握了 2 个')
})
