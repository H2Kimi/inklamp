/**
 * SQLite（node:sqlite）：打开数据库、建表迁移、几个小工具。
 * 迁移按顺序执行，已执行到第几条记在 PRAGMA user_version 里。迁移只追加、不修改已发布的条目。
 */
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import { chmodSync, closeSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { AFTEREXAM_MIGRATION } from './afterexam/migration.ts'
import { PHOTO_GRADE_MIGRATION } from './photo-grade/migration.ts'

export type Db = DatabaseSync

/** 建表迁移。第 1 条是初始结构 */
export const MIGRATIONS: string[] = [
  `
  -- 键值设置（会话 token 等）
  CREATE TABLE meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- 课程：只需课程名、考试日期（可空）、基础
  CREATE TABLE courses (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    exam_at    TEXT,
    base       TEXT NOT NULL CHECK (base IN ('zero', 'some', 'reviewed')),
    pass_only  INTEGER NOT NULL DEFAULT 0,
    weight     REAL NOT NULL DEFAULT 1,
    origin     TEXT NOT NULL DEFAULT 'local',
    pack_json  TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- 资料：id = 原件 sha256；原件存在 files/ 下，文件名只存库、不拼路径
  CREATE TABLE sources (
    course_id     TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    id            TEXT NOT NULL,
    file_name     TEXT NOT NULL,
    kind          TEXT NOT NULL,
    role          TEXT,
    size          INTEGER NOT NULL,
    header_json   TEXT,
    warnings_json TEXT NOT NULL DEFAULT '[]',
    converted     INTEGER NOT NULL DEFAULT 0,
    ord           INTEGER NOT NULL,
    created_at    TEXT NOT NULL,
    PRIMARY KEY (course_id, id)
  );

  -- 页面：每页文字和该页的块
  CREATE TABLE pages (
    course_id    TEXT NOT NULL,
    source_id    TEXT NOT NULL,
    page         INTEGER NOT NULL,
    text         TEXT NOT NULL,
    char_count   INTEGER NOT NULL,
    garbled      INTEGER NOT NULL,
    needs_vision INTEGER NOT NULL,
    blocks_json  TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (course_id, source_id, page),
    FOREIGN KEY (course_id, source_id) REFERENCES sources(course_id, id) ON DELETE CASCADE
  );

  -- 试卷：id = 来源资料的 sha256（课程包导入的卷子没有本地资料）
  CREATE TABLE papers (
    course_id        TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    id               TEXT NOT NULL,
    source_id        TEXT NOT NULL,
    year             TEXT,
    code             TEXT,
    kind             TEXT NOT NULL,
    header_json      TEXT NOT NULL,
    score_check_json TEXT NOT NULL,
    created_at       TEXT NOT NULL,
    PRIMARY KEY (course_id, id)
  );

  -- 题目：同一道题（同 id）可以出现在多套卷里
  CREATE TABLE questions (
    course_id TEXT NOT NULL,
    paper_id  TEXT NOT NULL,
    id        TEXT NOT NULL,
    ord       INTEGER NOT NULL,
    section   TEXT NOT NULL,
    no        INTEGER NOT NULL,
    score     REAL NOT NULL,
    response  TEXT NOT NULL,
    data_json TEXT NOT NULL,
    PRIMARY KEY (course_id, paper_id, id),
    FOREIGN KEY (course_id, paper_id) REFERENCES papers(course_id, id) ON DELETE CASCADE
  );
  CREATE INDEX questions_by_id ON questions (course_id, id);

  -- 考点（基础层：模型或课程包给的结果，不含学生修正）
  CREATE TABLE points (
    course_id  TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    id         TEXT NOT NULL,
    ord        INTEGER NOT NULL,
    name       TEXT NOT NULL,
    data_json  TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (course_id, id)
  );

  -- 题目归属（基础层）：questionId → pointId
  CREATE TABLE assignments (
    course_id   TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    question_id TEXT NOT NULL,
    point_id    TEXT NOT NULL,
    PRIMARY KEY (course_id, question_id)
  );

  -- 学生修正（覆盖层，按 seq 顺序应用，重跑分析不会冲掉）
  CREATE TABLE overrides (
    seq        INTEGER PRIMARY KEY AUTOINCREMENT,
    course_id  TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    op_json    TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX overrides_by_course ON overrides (course_id, seq);

  -- 作答
  CREATE TABLE attempts (
    id          TEXT PRIMARY KEY,
    course_id   TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    point_id    TEXT NOT NULL,
    question_id TEXT NOT NULL,
    at          TEXT NOT NULL,
    correct     INTEGER NOT NULL,
    data_json   TEXT NOT NULL
  );
  CREATE INDEX attempts_by_course ON attempts (course_id, at);

  -- 掌握度：整个 LearnerState 原样存（含 learner 的扩展字段）
  CREATE TABLE mastery (
    course_id  TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    point_id   TEXT NOT NULL,
    state_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (course_id, point_id)
  );

  -- 后台任务与步骤（每步结果落库，失败从第一个没完成的步骤续跑）
  CREATE TABLE jobs (
    id           TEXT PRIMARY KEY,
    course_id    TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    kind         TEXT NOT NULL,
    status       TEXT NOT NULL,
    options_json TEXT NOT NULL DEFAULT '{}',
    error        TEXT,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL,
    started_at   TEXT,
    finished_at  TEXT
  );
  CREATE INDEX jobs_by_course ON jobs (course_id, created_at);

  CREATE TABLE job_steps (
    job_id      TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    ord         INTEGER NOT NULL,
    key         TEXT NOT NULL,
    label       TEXT NOT NULL,
    status      TEXT NOT NULL,
    result_json TEXT,
    error       TEXT,
    runs        INTEGER NOT NULL DEFAULT 0,
    started_at  TEXT,
    finished_at TEXT,
    PRIMARY KEY (job_id, key)
  );

  -- 模型调用记录（课程删了也保留，用来算花费）
  CREATE TABLE llm_calls (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    at                   TEXT NOT NULL,
    course_id            TEXT,
    job_id               TEXT,
    step                 TEXT NOT NULL,
    model                TEXT,
    cached               INTEGER NOT NULL,
    ok                   INTEGER NOT NULL,
    prompt_tokens        INTEGER NOT NULL DEFAULT 0,
    completion_tokens    INTEGER NOT NULL DEFAULT 0,
    cached_prompt_tokens INTEGER NOT NULL DEFAULT 0,
    cost_yuan            REAL NOT NULL DEFAULT 0,
    ms                   INTEGER NOT NULL DEFAULT 0,
    error                TEXT
  );
  `,
  `
  -- 一次性登录码：只存 sha256（十六进制）和过期时间，用过即删
  CREATE TABLE login_codes (
    hash       TEXT PRIMARY KEY,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  `,
  `
  -- 作答时学生写的答案（错题本里显示「我的答案」），可空
  ALTER TABLE attempts ADD COLUMN input TEXT;
  CREATE INDEX attempts_by_question ON attempts (course_id, question_id, at);
  `,
  // 第 4 条：课堂、记忆、错题本助教（M1-B，归课堂后端；本轮发布前可以就地改）
  `
  -- 课程表：每门课一份；chapters/lessons 存在 json 里
  CREATE TABLE syllabus (
    course_id   TEXT PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,
    json        TEXT NOT NULL,
    points_hash TEXT NOT NULL,      -- 排课时生效考点的指纹；考点变了就提示重排
    origin      TEXT NOT NULL,      -- model | pack
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );

  -- 每节课的分段计划：每节课生成一次存起来（不随记忆变），B 站片段按这里的分段找
  CREATE TABLE lesson_plans (
    course_id  TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    lesson_id  TEXT NOT NULL,
    json       TEXT NOT NULL,
    origin     TEXT NOT NULL,       -- model | pack
    created_at TEXT NOT NULL,
    PRIMARY KEY (course_id, lesson_id)
  );

  -- 每节课的状态：todo | doing | done | skip
  CREATE TABLE lesson_status (
    course_id  TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    lesson_id  TEXT NOT NULL,
    status     TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (course_id, lesson_id)
  );

  -- 一次上课
  CREATE TABLE lesson_sessions (
    id          TEXT PRIMARY KEY,
    course_id   TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    lesson_id   TEXT NOT NULL,
    status      TEXT NOT NULL,      -- open | finished | abandoned
    segment     INTEGER NOT NULL DEFAULT 0,
    state_json  TEXT NOT NULL,      -- 计划快照、例题与检查题的 seed、开课时选中的记忆（m1..mN 的映射）、开场回顾
    started_at  TEXT NOT NULL,
    finished_at TEXT
  );
  CREATE INDEX lesson_sessions_by_lesson ON lesson_sessions (course_id, lesson_id, started_at);

  CREATE TABLE lesson_turns (
    session_id TEXT NOT NULL REFERENCES lesson_sessions(id) ON DELETE CASCADE,
    seq        INTEGER NOT NULL,
    role       TEXT NOT NULL,       -- tutor | student
    action     TEXT,
    text       TEXT NOT NULL,
    meta_json  TEXT NOT NULL DEFAULT '{}',
    cost_yuan  REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    PRIMARY KEY (session_id, seq)
  );

  -- 记忆 1：课堂记录（每节课下课写一条，学生能改能删）
  CREATE TABLE lesson_log (
    id          TEXT PRIMARY KEY,
    course_id   TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    lesson_id   TEXT NOT NULL,
    session_id  TEXT,
    summary     TEXT NOT NULL,
    performance TEXT,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );
  CREATE INDEX lesson_log_by_lesson ON lesson_log (course_id, lesson_id, created_at);

  -- 记忆 2：偏好、记号、易错点、笔记
  CREATE TABLE memory_fact (
    id         TEXT PRIMARY KEY,
    course_id  TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,       -- preference | notation | misconception | note
    text       TEXT NOT NULL,
    source     TEXT NOT NULL,       -- lesson:<sessionId> | tutor:<threadId> | student
    lesson_id  TEXT,
    point_ids  TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX memory_fact_by_course ON memory_fact (course_id, kind, updated_at);

  -- 记忆 3：问过、当时没讲透的问题
  CREATE TABLE open_question (
    id          TEXT PRIMARY KEY,
    course_id   TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    text        TEXT NOT NULL,
    lesson_id   TEXT,
    point_ids   TEXT NOT NULL DEFAULT '[]',
    status      TEXT NOT NULL,      -- open | answered
    answer      TEXT,
    created_at  TEXT NOT NULL,
    answered_at TEXT
  );
  CREATE INDEX open_question_by_course ON open_question (course_id, status, created_at);

  -- 课堂里模型出的题（换数题仍用 variant:<family>:<seed>，不进这张表）
  CREATE TABLE lesson_questions (
    id         TEXT PRIMARY KEY,    -- lesson:<随机>
    course_id  TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    lesson_id  TEXT NOT NULL,
    session_id TEXT,
    point_id   TEXT NOT NULL,
    stem       TEXT NOT NULL,
    reference  TEXT,                -- 模型给的参考答案，显示时标明来自模型
    created_at TEXT NOT NULL
  );

  -- 错题本助教：一道题一个对话
  CREATE TABLE tutor_threads (
    id          TEXT PRIMARY KEY,
    course_id   TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    question_id TEXT NOT NULL,
    point_id    TEXT,
    state_json  TEXT NOT NULL DEFAULT '{}',
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );
  CREATE INDEX tutor_threads_by_question ON tutor_threads (course_id, question_id, updated_at);

  CREATE TABLE tutor_messages (
    thread_id  TEXT NOT NULL REFERENCES tutor_threads(id) ON DELETE CASCADE,
    seq        INTEGER NOT NULL,
    role       TEXT NOT NULL,       -- tutor | student
    mode       TEXT,                -- guide | explain
    text       TEXT NOT NULL,
    meta_json  TEXT NOT NULL DEFAULT '{}',
    cost_yuan  REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    PRIMARY KEY (thread_id, seq)
  );
  `,
  // 第 5 条：B 站视频片段（M1-B，归视频模块；本轮发布前可以就地改）
  `
  -- B 站接口响应缓存（可删可重建）
  CREATE TABLE bili_cache (
    key        TEXT PRIMARY KEY,
    json       TEXT NOT NULL,
    fetched_at TEXT NOT NULL
  );

  -- 课堂每一段配的片段
  CREATE TABLE clips (
    id            TEXT PRIMARY KEY,
    course_id     TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    lesson_id     TEXT NOT NULL,
    segment_key   TEXT NOT NULL,
    segment_title TEXT NOT NULL,
    rank          INTEGER NOT NULL,
    bvid          TEXT NOT NULL,
    page          INTEGER NOT NULL,
    cid           INTEGER,
    start_sec     INTEGER,
    end_sec       INTEGER,
    precision     TEXT NOT NULL,    -- subtitle | chapter | page
    data_json     TEXT NOT NULL,    -- 视频标题、UP 主、分 P 标题、命中词、推荐理由、字幕摘录
    origin        TEXT NOT NULL,    -- search | pack
    hidden        INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL
  );
  CREATE INDEX clips_by_lesson ON clips (course_id, lesson_id, segment_key, rank);

  -- 看过哪个片段（和之后的作答一起算效果）。片段重新搜索时会被替换，所以这里自带算效果要的字段，不随片段删除
  CREATE TABLE clip_views (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    clip_id     TEXT NOT NULL,
    course_id   TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    lesson_id   TEXT NOT NULL,
    segment_key TEXT NOT NULL,
    bvid        TEXT NOT NULL,
    page        INTEGER NOT NULL,
    up_mid      INTEGER,
    up_name     TEXT NOT NULL DEFAULT '',
    label       TEXT NOT NULL DEFAULT '',   -- 显示用：分 P 标题或视频标题
    point_ids   TEXT NOT NULL DEFAULT '[]', -- 这一段对应的考点，2 小时内这些考点的作答算到这次观看上
    at          TEXT NOT NULL,
    seconds     INTEGER
  );
  CREATE INDEX clip_views_by_course ON clip_views (course_id, at);

  -- 每节课找片段的进度
  CREATE TABLE clip_searches (
    course_id  TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    lesson_id  TEXT NOT NULL,
    status     TEXT NOT NULL,       -- running | done | failed
    error      TEXT,
    plan_hash  TEXT,                -- 找片段时用的分段计划的指纹；计划变了就重找
    stats_json TEXT NOT NULL DEFAULT '{}',  -- 请求数、缓存命中、候选数、各精度片段数、耗时
    started_at TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (course_id, lesson_id)
  );
  `,
  // 第 6 条：照片与扫描件（M1-D）
  `
  ALTER TABLE pages ADD COLUMN math_heavy INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sources ADD COLUMN vision_dirty INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sources ADD COLUMN vision_text_only INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sources ADD COLUMN text_header_json TEXT;
  UPDATE sources SET text_header_json = header_json;
  -- 旧版只把公式密集页记在提示文字里，沿用已判断过的页。
  UPDATE pages AS p SET math_heavy = 1
  WHERE EXISTS (
    SELECT 1 FROM sources s, json_each(s.warnings_json) w
    WHERE s.course_id = p.course_id AND s.id = p.source_id AND s.kind = 'pdf'
      AND w.value LIKE '第 % 页公式较多：%'
      AND instr('、' || substr(w.value, 3, instr(w.value, ' 页公式较多：') - 3) || '、', '、' || p.page || '、') > 0
  );

  CREATE TABLE vision_pages (
    course_id     TEXT NOT NULL,
    source_id     TEXT NOT NULL,
    page          INTEGER NOT NULL,
    original_sha  TEXT,
    image_sha     TEXT,
    jpeg          BLOB,
    width         INTEGER,
    height        INTEGER,
    result_json   TEXT,
    revision      INTEGER NOT NULL DEFAULT 0,
    override_text TEXT,
    confirmed     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (course_id, source_id, page),
    FOREIGN KEY (course_id, source_id, page) REFERENCES pages(course_id, source_id, page) ON DELETE CASCADE
  );
  CREATE INDEX vision_original_file ON vision_pages (original_sha) WHERE original_sha IS NOT NULL;
  `,
  // 第 7 条：模拟冲刺（M2-E）
  `
  -- AI 出的题：按考点存，同一考点下次先复用（id = gen:<题干哈希>）
  CREATE TABLE qgen_questions (
    course_id      TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    id             TEXT NOT NULL,
    point_id       TEXT NOT NULL,
    response       TEXT NOT NULL,
    data_json      TEXT NOT NULL,
    verified       INTEGER NOT NULL DEFAULT 0,
    origin         TEXT NOT NULL DEFAULT 'model',
    model          TEXT,
    prompt_version TEXT,
    cost_yuan      REAL NOT NULL DEFAULT 0,
    created_at     TEXT NOT NULL,
    PRIMARY KEY (course_id, id)
  );
  CREATE INDEX qgen_by_point ON qgen_questions (course_id, point_id);

  -- AI 给往年原题、习题配的参考答案（选择填空的答案、大题的评分要点），同一道题只配一次
  CREATE TABLE qgen_keys (
    course_id      TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    question_id    TEXT NOT NULL,
    data_json      TEXT NOT NULL,
    model          TEXT,
    prompt_version TEXT,
    cost_yuan      REAL NOT NULL DEFAULT 0,
    created_at     TEXT NOT NULL,
    PRIMARY KEY (course_id, question_id)
  );

  -- 模拟卷：draft 刚组好 → doing / paused 考试中 → submitted 交了卷（成绩在 mock_items 里，report_json 是汇总）
  CREATE TABLE mock_papers (
    id             TEXT PRIMARY KEY,
    course_id      TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    length         TEXT NOT NULL,
    status         TEXT NOT NULL,
    seed           INTEGER NOT NULL,
    blueprint_json TEXT NOT NULL,
    clock_json     TEXT NOT NULL,
    options_json   TEXT NOT NULL DEFAULT '{}',
    report_json    TEXT,
    submit_reason  TEXT,
    created_at     TEXT NOT NULL,
    started_at     TEXT,
    submitted_at   TEXT,
    updated_at     TEXT NOT NULL
  );
  CREATE INDEX mock_by_course ON mock_papers (course_id, created_at);

  -- 卷内题目、作答（自动保存）和成绩
  CREATE TABLE mock_items (
    mock_id     TEXT NOT NULL REFERENCES mock_papers(id) ON DELETE CASCADE,
    ord         INTEGER NOT NULL,
    section     INTEGER NOT NULL,
    no          INTEGER NOT NULL,
    score       REAL NOT NULL,
    point_id    TEXT NOT NULL,
    source      TEXT NOT NULL,
    question_id TEXT,
    data_json   TEXT NOT NULL,
    answer_json TEXT,
    flagged     INTEGER NOT NULL DEFAULT 0,
    grade_json  TEXT,
    attempt_id  TEXT,
    PRIMARY KEY (mock_id, ord)
  );
  CREATE INDEX mock_items_by_question ON mock_items (question_id);
  `,
  // 第 8 条：考后回忆与转补考（M2-H，SQL 在 afterexam/migration.ts）。M2-D 没有加迁移
  AFTEREXAM_MIGRATION,
  // 第 9 条：拍照作答判分（M2-L，SQL 在 photo-grade/migration.ts）
  PHOTO_GRADE_MIGRATION,
  // 第 10 条：复习路线里学生点了「要学」的课（M3-K）
  `
  -- 学生在复习路线里明确想学的课，课程包之间的同名课互不影响。
  CREATE TABLE IF NOT EXISTS route_wanted (
    course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    lesson_id TEXT NOT NULL,
    PRIMARY KEY (course_id, lesson_id)
  );
  `,
  // 第 11 条：学生记下的讲解问题（M3-N），保留第一次标记时的原文和出处。
  `
  CREATE TABLE explanation_flags (
    course_id       TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL CHECK (kind IN ('lesson', 'tutor')),
    conversation_id TEXT NOT NULL,
    seq             INTEGER NOT NULL,
    course_name     TEXT NOT NULL,
    lesson_id       TEXT,
    lesson_title    TEXT,
    segment_key     TEXT,
    segment_title   TEXT,
    question_id     TEXT,
    reply           TEXT NOT NULL,
    note            TEXT NOT NULL,
    origin          TEXT NOT NULL,
    prompt_version  TEXT,
    provider        TEXT,
    model           TEXT,
    reply_at        TEXT,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    PRIMARY KEY (course_id, kind, conversation_id, seq)
  );
  `,
  // M3-T：核对结论属于原标记，审定稿随公共课一起删除。
  `
  ALTER TABLE explanation_flags ADD COLUMN audit_json TEXT;
  ALTER TABLE explanation_flags ADD COLUMN audit_ticket TEXT;
  CREATE TABLE lesson_scripts (
    course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    lesson_id TEXT NOT NULL, segment_key TEXT NOT NULL, target TEXT NOT NULL,
    script_json TEXT NOT NULL, PRIMARY KEY (course_id, lesson_id, segment_key)
  );
  `,
]

export function openDb(file: string): Db {
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: true, timeout: 5000 })
  try {
    migrate(db)
    if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA synchronous = NORMAL')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function schemaVersion(db: Db): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number }
  return Number(row.user_version)
}

export class DatabaseUpgradeError extends Error {}

function checkVersion(version: number): void {
  if (version > MIGRATIONS.length) {
    throw new DatabaseUpgradeError('这个数据目录用新版 Inklamp 打开过。请换回原来的新版，或下载更新的版本再启动。')
  }
}

function backupBeforeMigration(file: string, version: number): string {
  const dir = join(dirname(file), 'backups')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') chmodSync(dir, 0o700)
  const time = new Date().toISOString().replaceAll(':', '-')
  const backup = join(dir, `app-v${version}-${time}-${randomBytes(4).toString('hex')}.db`)
  const partial = `${backup}.tmp`
  closeSync(openSync(partial, 'wx', 0o600))
  try {
    // 写连接持有事务，另开只读连接取得迁移前的一致快照，包含已提交的 WAL 内容。
    const reader = new DatabaseSync(file, { readOnly: true, timeout: 5000 })
    try {
      reader.prepare('VACUUM INTO ?').run(partial)
    } finally {
      reader.close()
    }
    renameSync(partial, backup)
    return backup
  } finally {
    rmSync(partial, { force: true })
  }
}

function keepLatestBackups(backup: string): void {
  const dir = dirname(backup)
  const previous = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^app-v\d+-.+\.db$/.test(entry.name) && entry.name !== basename(backup))
    .map((entry) => {
      const path = join(dir, entry.name)
      return { path, time: statSync(path).mtimeMs }
    })
    .sort((a, b) => b.time - a.time || b.path.localeCompare(a.path))
  for (const { path } of previous.slice(4)) rmSync(path, { force: true })
}

/** 一次事务应用所有待执行的迁移，任一步失败都回滚。 */
export function migrate(db: Db): number {
  const version = schemaVersion(db)
  checkVersion(version)
  if (version === MIGRATIONS.length) return 0

  let backup: string | undefined
  let backingUp = false
  try {
    return tx(db, () => {
      // 拿到写锁后再读版本，防止两个进程同时尝试升级同一份库。
      const from = schemaVersion(db)
      checkVersion(from)
      if (from === MIGRATIONS.length) return 0
      const file = db.location()
      if (file && (from > 0 || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())) {
        backingUp = true
        backup = backupBeforeMigration(file, from)
        keepLatestBackups(backup)
        backingUp = false
      }
      for (let i = from; i < MIGRATIONS.length; i++) {
        db.exec(MIGRATIONS[i])
        db.exec(`PRAGMA user_version = ${i + 1}`)
      }
      return MIGRATIONS.length - from
    })
  } catch (error) {
    if (error instanceof DatabaseUpgradeError) throw error
    const where = backup ? `备份位置：${backup}。` : ''
    const message = backingUp
      ? '升级前无法备份数据。请检查数据目录权限和剩余磁盘空间，再重新启动。'
      : '数据升级失败，已有数据未改动。请保留数据目录，使用原版本或联系维护者。'
    throw new DatabaseUpgradeError(`${message}${where}`, { cause: error })
  }
}

/* ============================== 查询小工具 ============================== */

const stmtCache = new WeakMap<Db, Map<string, StatementSync>>()

function stmt(db: Db, sql: string): StatementSync {
  let m = stmtCache.get(db)
  if (!m) {
    m = new Map()
    stmtCache.set(db, m)
  }
  let s = m.get(sql)
  if (!s) {
    s = db.prepare(sql)
    m.set(sql, s)
  }
  return s
}

export function all<T>(db: Db, sql: string, ...params: SQLInputValue[]): T[] {
  return stmt(db, sql).all(...params) as T[]
}

export function get<T>(db: Db, sql: string, ...params: SQLInputValue[]): T | undefined {
  return stmt(db, sql).get(...params) as T | undefined
}

export function run(db: Db, sql: string, ...params: SQLInputValue[]): { changes: number; lastInsertRowid: number } {
  const r = stmt(db, sql).run(...params)
  return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }
}

let spSeq = 0

/** 事务；嵌套时用 SAVEPOINT。fn 必须是同步的（node:sqlite 是同步接口） */
export function tx<T>(db: Db, fn: () => T): T {
  if (db.isTransaction) {
    const sp = `sp_${++spSeq}`
    db.exec(`SAVEPOINT ${sp}`)
    try {
      const r = fn()
      db.exec(`RELEASE ${sp}`)
      return r
    } catch (e) {
      db.exec(`ROLLBACK TO ${sp}`)
      db.exec(`RELEASE ${sp}`)
      throw e
    }
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    const r = fn()
    db.exec('COMMIT')
    return r
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

export function toJson(x: unknown): string {
  return JSON.stringify(x ?? null)
}

export function fromJson<T>(s: unknown, fallback: T): T {
  if (typeof s !== 'string' || s === '') return fallback
  try {
    return JSON.parse(s) as T
  } catch {
    return fallback
  }
}
