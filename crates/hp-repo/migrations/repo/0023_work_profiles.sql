-- 漫画/图书作品档案、阅读会话与自动标记取消记忆（2026-12）。
--
-- 1. work_profiles：作品级可编辑信息（显示名覆盖、简介）；父子 tag 走现有 tags + tag_relations + file_tags。
-- 2. reading_sessions：每次阅读会话的进度与时长留痕，支撑「继续阅读」与阅读统计计数。
-- 3. file_mark_dismissed：用户手动取消的自动标记（如取消文件夹/压缩包的默认 manga 标记），
--    重扫时若存在对应行则不再自动回填，防止取消后复活。

CREATE TABLE IF NOT EXISTS work_profiles (
    file_id TEXT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
    display_title TEXT,
    description TEXT,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reading_sessions (
    id TEXT PRIMARY KEY,
    file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    chapter_key TEXT,
    page_index INTEGER NOT NULL DEFAULT 0,
    page_count INTEGER,
    progress REAL NOT NULL DEFAULT 0.0,
    duration_sec INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reading_sessions_file_ended
    ON reading_sessions(file_id, ended_at DESC);

CREATE TABLE IF NOT EXISTS file_mark_dismissed (
    file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    mark TEXT NOT NULL,
    dismissed_at TEXT NOT NULL,
    PRIMARY KEY (file_id, mark)
);
