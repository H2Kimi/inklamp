// M2 合并后补：接 AI、花费上限、输入法回车、识别价钱、视频片段去重、「联系前面」指向这节课。运行：web/ 下 npm test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { modelKeyRequired, modelVisionRequired } from '../src/api/model-errors.ts'
import { recognizeLabel, visionHint } from '../src/components/course/student.ts'
import { clipHeadline, pickSegmentClips, refText } from '../src/components/lesson/labels.ts'
import { shouldSaveBudget, suggestBudget, usageRows } from '../src/components/settings/usage.ts'
import { imeComposing } from '../src/lib/ime.ts'
import type { LessonClip } from '../src/api/lesson.ts'

test('imeComposing：组字中、或 Safari 确认组字（keyCode 229）的回车都不算发送', () => {
  assert.equal(imeComposing({ nativeEvent: { isComposing: true, keyCode: 13 } }), true)
  assert.equal(imeComposing({ nativeEvent: { isComposing: false, keyCode: 229 } }), true)
  assert.equal(imeComposing({ nativeEvent: { isComposing: false, keyCode: 13 } }), false)
  assert.equal(imeComposing({ nativeEvent: {} }), false)
})

test('modelKeyRequired：任务失败的原因前面带着步骤名也认得出来', () => {
  assert.equal(modelKeyRequired('读卷子：线代A.docx失败：Key 无效或没有权限，请核对来源后重新复制。'), true)
  assert.equal(modelKeyRequired('识别第 1 页失败：模型 Key 无效（401）：到设置页重新填写'), true)
  assert.equal(modelKeyRequired('没有模型 Key：到设置页填写后再分析往年卷'), true)
  assert.equal(modelKeyRequired(new Error('需要模型 Key：到设置页填写')), true)
  assert.equal(modelKeyRequired('花费上限已到：已花约 ¥0.03，上限 ¥0.15'), false)
  assert.equal(modelKeyRequired(undefined), false)
  // 错误响应里带 needKey 字段
  const e = Object.assign(new Error('随便什么'), { data: { needKey: true } })
  assert.equal(modelKeyRequired(e), true)
})

test('modelVisionRequired：看不了图片的模型', () => {
  assert.equal(modelVisionRequired('识别第 1 页失败：当前模型不能识别图片，可以在设置里换成 glm-4.6v-flash。'), true)
  assert.equal(modelVisionRequired(Object.assign(new Error('x'), { data: { needVision: true } })), true)
  assert.equal(modelVisionRequired('读卷子失败：Key 无效或没有权限'), false)
})

test('usageRows：步骤名归成分析资料 / 上课 / 助教 / 照片识别 / 看答案，不认识的算其他', () => {
  const rows = usageRows({
    bySteps: [
      { step: 'extract_paper:abc', calls: 3, costYuan: 0.05 },
      { step: 'merge_points', calls: 1, costYuan: 0.004 },
      { step: 'merge_split#s2', calls: 1, costYuan: 0.001 },
      { step: 'syllabus', calls: 1, costYuan: 0.016 },
      { step: 'lesson_turn', calls: 6, costYuan: 0.016 },
      { step: 'lesson_plan', calls: 2, costYuan: 0.007 },
      { step: 'past_solution', calls: 1, costYuan: 0.017 },
      { step: 'tutor_turn', calls: 2, costYuan: 0.009 },
      { step: '连接测试', calls: 1, costYuan: 0 },
    ],
  })
  assert.deepEqual(rows.map((r) => r.label), ['分析资料', '上课', '助教', '看答案'])
  assert.ok(Math.abs(rows[0].costYuan - 0.071) < 1e-9)
  assert.ok(Math.abs(rows[1].costYuan - 0.023) < 1e-9)
  // 「其他」花了钱才列
  assert.deepEqual(usageRows({ bySteps: [{ step: 'other', calls: 1, costYuan: 0.02 }] }).map((r) => r.label), ['其他'])
})

test('usageRows：资料分析、模拟卷、自测单和一页纸、考后回忆各归一类，不算进「其他」', () => {
  const rows = usageRows({
    bySteps: [
      { step: 'classify_source', calls: 1, costYuan: 0.001 },
      { step: 'extract_material:s1', calls: 2, costYuan: 0.02 },
      { step: 'extract_exercises:s2', calls: 1, costYuan: 0.01 },
      { step: 'merge_material', calls: 1, costYuan: 0.005 },
      { step: 'syllabus', calls: 1, costYuan: 0.004 },
      { step: 'mock_question', calls: 3, costYuan: 0.006 },
      { step: 'mock_key', calls: 2, costYuan: 0.003 },
      { step: 'mock_grade', calls: 1, costYuan: 0.002 },
      { step: 'self_test', calls: 1, costYuan: 0.004 },
      { step: 'one_page', calls: 1, costYuan: 0.003 },
      ...['photo_grade', 'photo_rubric#2', 'public_draft:a', 'public_cross:b', 'public_judge', 'public_facts'].map((step) => ({ step, calls: 1, costYuan: 0.002 })),
      { step: 'recall_match', calls: 1, costYuan: 0.001 },
    ],
  })
  assert.deepEqual(rows.map((r) => r.label), ['分析资料', '模拟冲刺', '自测单', '一页纸', '照片识别', '考后回忆', '公共课'])
  assert.ok(Math.abs(rows[0].costYuan - 0.04) < 1e-9)
  assert.ok(Math.abs(rows[1].costYuan - 0.011) < 1e-9)
  assert.deepEqual(rows.slice(2).map((r) => r.costYuan), [0.004, 0.003, 0.004, 0.001, 0.008])
})

test('金额框只在普通回车、金额有效且没有正在保存时提交', () => {
  const enter = { key: 'Enter', nativeEvent: { isComposing: false, keyCode: 13 } }
  assert.equal(shouldSaveBudget({ ...enter, nativeEvent: { isComposing: true, keyCode: 13 } }, true, false), false)
  assert.equal(shouldSaveBudget({ ...enter, nativeEvent: { isComposing: false, keyCode: 229 } }, true, false), false)
  assert.equal(shouldSaveBudget(enter, true, false), true)
  assert.equal(shouldSaveBudget(enter, false, false), false)
  assert.equal(shouldSaveBudget(enter, true, true), false)
  assert.equal(shouldSaveBudget({ ...enter, key: 'Tab' }, true, false), false)
})

test('suggestBudget：调高上限默认填一个够用的整数，最少 ¥5，不超过最大值', () => {
  assert.equal(suggestBudget(0.25, 0.12), 5)
  assert.equal(suggestBudget(2, 1.9, 0.3), 5)
  assert.equal(suggestBudget(5, 4.9, 1), 10)
  assert.equal(suggestBudget(400, 399, 0, 500), 500)
})

test('recognizeLabel：每页价钱按后端给的看图模型价算，没给就不写价钱（不再用固定 ¥0.008）', () => {
  assert.equal(recognizeLabel(3, 0.004), '识别这 3 页（约 ¥0.02）')
  assert.equal(recognizeLabel(2, null), '识别这 2 页')
  assert.equal(recognizeLabel(2, undefined), '识别这 2 页')
  assert.match(visionHint('glm-4.6v-flash'), /换成 glm-4\.6v-flash/)
  assert.match(visionHint(null), /选一个能看图的模型/)
})

test('refText：正文的「联系前面」指向这节课自己以前记下的，写「接着上次这节课」', () => {
  assert.equal(refText('lesson_log', 1, 1), '接着上次这节课')
  assert.equal(refText('lesson_log', 1, 3), '联系前面：第 1 课')
  assert.equal(refText('lesson_log', undefined, 3), '联系前面')
  assert.equal(refText('misconception', 1, 1), '上次你在这里卡住过')
})

const clip = (id: string, over: Partial<LessonClip> = {}): LessonClip => ({
  id, courseId: 'c', lessonId: 'l', segmentKey: 's', segmentTitle: '', rank: 0, bvid: 'BV1xx', page: 1, cid: null,
  startSec: null, endSec: null, precision: 'page', title: '线性代数基础与解法全集|长期更新', upName: '一高数', upMid: null,
  partTitle: '1-4 行列式的性质', pageCount: 22, durationSec: 1500, playCount: null, series: true, seasonTitle: null, chapterTitle: null,
  hits: [], reason: '', reasonBy: 'template', excerpt: null, pointIds: [], origin: 'search', hidden: false, views: 0, lastViewedAt: null,
  playerUrl: '', webUrl: '', createdAt: '', ...over,
})

test('clipHeadline：「UP 主 · 这一集的标题」，只有一集时用视频标题', () => {
  assert.equal(clipHeadline(clip('a')), '一高数 · 1-4 行列式的性质')
  assert.equal(clipHeadline(clip('b', { pageCount: 1, partTitle: null, title: '行列式性质讲解', upName: '宋浩' })), '宋浩 · 行列式性质讲解')
})

test('pickSegmentClips：同一集整集视频不在几段里重复推荐', () => {
  const same = clip('x', { page: 5 })
  const alt = clip('y', { bvid: 'BV1yy' })
  const picked = pickSegmentClips(['s1', 's2', 's3', 's4'], {
    s1: [clip('a', { bvid: 'BV1song' })],
    s2: [same],
    s3: [{ ...same, id: 'x2' }, alt],
    s4: [{ ...same, id: 'x3' }],
  })
  assert.equal(picked.s1.clip?.id, 'a')
  assert.equal(picked.s2.clip?.id, 'x')
  assert.equal(picked.s3.clip?.id, 'y', '第 3 段换成下一个候选')
  assert.equal(picked.s4.clip, null)
  assert.equal(picked.s4.sameAs, 2, '和第 2 段是同一集')
  // 同一集里定位到不同时间的片段不算重复
  const timed = pickSegmentClips(['a', 'b'], { a: [clip('t1', { startSec: 10, endSec: 60 })], b: [clip('t2', { startSec: 120, endSec: 200 })] })
  assert.equal(timed.b.clip?.id, 't2')
  // 没有候选
  assert.deepEqual(pickSegmentClips(['z'], {}), { z: { clip: null } })
})
