/**
 * 拍照作答判分（M2-L）的数据库迁移：第 9 条（第 7 条 M2-E 模拟冲刺、第 8 条 M2-H 考后回忆）。
 * 只建新表，不改已有表。照片只存在本机这两张表里，不进课程包、不进日志；学生删照片时 jpeg 置空。
 * 模拟卷里的照片跟着模拟卷删（放弃的卷子），全部跟着课程删。
 */
export const PHOTO_GRADE_MIGRATION = `
  -- 一次拍照判分：练习页、错题本按题目（mock_id 为空）；模拟冲刺按卷内第几题（mock_id + mock_ord）
  CREATE TABLE photo_grades (
    id           TEXT PRIMARY KEY,
    course_id    TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    question_id  TEXT NOT NULL,
    point_id     TEXT,
    mock_id      TEXT REFERENCES mock_papers(id) ON DELETE CASCADE,
    mock_ord     INTEGER,
    status       TEXT NOT NULL CHECK (status IN ('draft', 'graded', 'confirmed')),
    recognized   TEXT,                 -- 照片转出来的文字（几张拼在一起）
    transcript   TEXT,                 -- 判分用的文字（学生改过就是改过的）
    result_json  TEXT,                 -- 判分结果（core photo-grade 的 PhotoGradeResult）
    score        REAL,                 -- 学生确认的分
    attempt_id   TEXT,                 -- 记下的作答（练习、错题本；模拟卷的记在 mock_items.attempt_id）
    seconds      INTEGER,              -- 做这道题用了多久（练习页从打开题目算起，浏览器带来的）
    cost_yuan    REAL NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL,
    graded_at    TEXT,
    confirmed_at TEXT,
    updated_at   TEXT NOT NULL
  );
  CREATE INDEX photo_grades_by_question ON photo_grades (course_id, question_id);
  CREATE INDEX photo_grades_by_mock ON photo_grades (mock_id, mock_ord);

  -- 照片（浏览器处理过的 JPEG，长边 ≤ 2048、≤ 2 MB），一次最多 3 张
  CREATE TABLE photo_grade_images (
    grade_id TEXT NOT NULL REFERENCES photo_grades(id) ON DELETE CASCADE,
    ord      INTEGER NOT NULL,
    sha      TEXT NOT NULL,
    width    INTEGER NOT NULL,
    height   INTEGER NOT NULL,
    jpeg     BLOB,                     -- 学生删掉照片后为 NULL
    PRIMARY KEY (grade_id, ord)
  );
`
