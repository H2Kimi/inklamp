/** 成对走正式课堂入口。对照组只从发给老师的消息中移除稿件，两组例题种子一致。 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tutor, type llm } from '@exam/core'
import { importLessons } from '../sim/adapter.ts'
import { openClassroom } from '../sim/host.ts'
import { walkLesson } from '../walk/classroom.ts'
import { auditLive, work } from './live.ts'

const [course, arm] = process.argv.slice(2)
if (course !== 'probability' && course !== 'modern-history' || arm !== 'with' && arm !== 'without') throw new Error('请选择对照课程及有稿或无稿组')
const dir = join(work, 'classes', `${course}-${arm}`)
await mkdir(dir, { recursive: true })
const teacher = auditLive('teacher')
let sentScripts = 0
const classroomModel = { ...teacher, async chatStream(req: llm.ChatStreamRequest) {
  const messages = req.messages.map(m => {
    if (!m.content.includes(' 的审定稿\n')) return m
    sentScripts++
    return arm === 'with' ? m : { ...m, content: m.content.replace(/^# 审定稿\n[\s\S]*?(?=^# 程序算好的例题$)/m, '') }
  })
  if (arm === 'without' && messages.some(m => m.content.includes(' 的审定稿\n'))) throw new Error('对照组仍含审定稿')
  return teacher.chatStream({ ...req, messages })
} }
const host = await openClassroom(dir, classroomModel, fetch)
try {
  const { prefix, lessons } = await importLessons(host, '审稿课堂/' + course, course, 'zero')
  for (const lesson of lessons.slice(0, 3)) {
    const path = join(dir, `${lesson.no}.json`)
    const saved = await readFile(path, 'utf8').catch(() => '')
    if (saved && JSON.parse(saved).completed) continue
    sentScripts = 0
    const row = await walkLesson(host, prefix, lesson, course, 'serious', teacher, {
      begin() {}, raw: () => undefined, warnings: () => [], blocked: () => '', trace() {},
    })
    await writeFile(path, JSON.stringify({ ...row, sentScripts, version: tutor.TURN_VERSION }))
    console.log(course, arm, lesson.no, row.outcome, row.completed, sentScripts)
    if (!row.completed || !sentScripts) throw new Error(`第 ${lesson.no} 课待复核：${row.issues.at(-1)?.reason ?? '课堂上下文缺稿'}`)
  }
} finally { await host.close() }
