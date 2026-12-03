/**
 * 考后回忆与转补考（M2-H）的数据库迁移。合并时排在第 9 条（第 7 条是 M2-E，第 8 条留给 M2-D）；
 * 本分支单独开发时它跟在第 6 条后面。只建新表，不改已有表，和第 7、8 条谁先谁后都不冲突。
 */
export const AFTEREXAM_MIGRATION = `
  -- 考后回忆：一场考试一份（本机记的 origin = local；课程包带来的 origin = pack，只有公开层的字段）
  CREATE TABLE exam_recalls (
    id             TEXT PRIMARY KEY,
    course_id      TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    origin         TEXT NOT NULL DEFAULT 'local' CHECK (origin IN ('local', 'pack')),
    kind           TEXT NOT NULL DEFAULT 'final' CHECK (kind IN ('final', 'makeup')),
    exam_at        TEXT,
    month          TEXT,
    term           TEXT NOT NULL DEFAULT '',
    status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'done', 'skipped')),
    predicted_json TEXT NOT NULL DEFAULT '{}',
    marks_json     TEXT NOT NULL DEFAULT '[]',
    notes          TEXT NOT NULL DEFAULT '',
    items_json     TEXT NOT NULL DEFAULT '[]',
    added_json     TEXT NOT NULL DEFAULT '[]',
    extra          INTEGER NOT NULL DEFAULT 0,
    score          REAL,
    created_at     TEXT NOT NULL,
    updated_at     TEXT NOT NULL
  );
  CREATE INDEX exam_recalls_by_course ON exam_recalls (course_id, created_at);

  -- 转补考：每门课最多一条。课程上的考试日期改成补考日期、只求及格打开；这里记原来的期末日期和开关，「不转了」时恢复
  CREATE TABLE course_makeup (
    course_id        TEXT PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,
    final_exam_at    TEXT,
    assumed_at       TEXT,
    pass_only_before INTEGER NOT NULL DEFAULT 0,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
  );
`
