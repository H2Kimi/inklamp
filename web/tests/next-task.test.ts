import assert from 'node:assert/strict'
import test from 'node:test'
import { nextPlanTask } from '../src/components/course/next-task.ts'

const sample = { courseId: 'sample', action: 'teach', lessonId: 'one' }
const practice = { courseId: 'own', action: 'practice' }
const lesson = { courseId: 'own', action: 'teach', lessonId: 'two' }

test('有自己的任务时，示例课让位给自己的下一节课', () => {
  assert.equal(nextPlanTask([sample, practice, lesson], new Set(['sample'])), lesson)
  assert.equal(nextPlanTask([sample, practice], new Set(['sample'])), practice)
})

test('只有示例课时仍可接着上，空计划没有当前行', () => {
  assert.equal(nextPlanTask([sample], new Set(['sample'])), sample)
  assert.equal(nextPlanTask([], new Set()), undefined)
})
