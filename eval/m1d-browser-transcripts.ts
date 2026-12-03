/** 从自己的 Chromium 验收目录复用实际调用结果与耗时。 */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { llm, vision } from '@exam/core'
import { ROOT_DIR } from '../server/src/config.ts'

const [browserDir, evalDir] = process.argv.slice(2).map((p) => resolve(p))
for (const dir of [browserDir, evalDir]) {
  assert.ok(dir?.startsWith(join(ROOT_DIR, '.data', 'm1d-')) && !dir.endsWith('m1d-base'))
}
const { phoneId, scanId, courseId } = JSON.parse(readFileSync(join(browserDir, 'browser-course.json'), 'utf8'))
const db = new DatabaseSync(join(browserDir, 'app.db'), { readOnly: true })
const cache = new llm.FileCache(join(browserDir, 'cache', 'llm'))
const detail = join(evalDir, 'transcripts')
mkdirSync(detail, { recursive: true, mode: 0o700 })
try {
  for (const [id, paper, variant, passes] of [[phoneId, 1, 'phone-a', [1, 2]], [scanId, 2, 'browser-scan', [1]]] as const) {
    const job = db.prepare(`SELECT id FROM jobs WHERE course_id = ? AND kind = 'vision'
      AND json_extract(options_json, '$.vision.sourceId') = ? AND status = 'done' ORDER BY created_at LIMIT 1`).get(courseId, id)
    assert.ok(job)
    const calls = db.prepare('SELECT step, ms, cached, cost_yuan FROM llm_calls WHERE job_id = ? AND ok = 1 ORDER BY id').all(job.id)
    const rows = db.prepare('SELECT page, jpeg FROM vision_pages WHERE course_id = ? AND source_id = ? ORDER BY page').all(courseId, id)
    assert.equal(rows.length, 3)
    let i = 0
    for (const row of rows) {
      const jpeg = row.jpeg as Uint8Array
      for (const pass of passes) {
        const req = vision.visionRequest(jpeg, pass)
        const recorded = calls[i++]
        assert.equal(recorded.step, req.step)
        const hit = await cache.get(vision.visionCacheKey(req))
        assert.ok(hit)
        const result = { data: req.validate(hit.raw), usage: hit.usage, costYuan: recorded.cost_yuan, cached: !!recorded.cached }
        const { width, height } = vision.jpegSize(jpeg)
        const name = `${paper}-${row.page}-${variant}-${pass}`
        writeFileSync(join(detail, name + '.json'), JSON.stringify({ paper, page: row.page, variant, pass, width, height, result, ms: recorded.ms }), { mode: 0o600 })
      }
    }
    assert.equal(i, calls.length)
    console.log(variant, '导入识别次数', i)
  }
} finally {
  db.close()
}
