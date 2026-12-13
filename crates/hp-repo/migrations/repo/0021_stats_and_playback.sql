-- 仓库库迁移 0021：数据统计支撑（首次导入时间 `files.imported_at` + 音视频播放会话 `media_play_sessions`）。
-- forward-only：本文件发布后禁止修改。

-- 1. `files.imported_at`：首次导入时间。
--    `scan_time` 在每次重扫时都会更新为最新扫描时刻，无法稳定反映“哪天导入”；
--    因此新增 `imported_at` 并在重扫冲突更新时保留既有值。
ALTER TABLE files ADD COLUMN imported_at TEXT;

UPDATE files
SET imported_at = COALESCE(scan_time, mtime, datetime('now'))
WHERE imported_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_files_imported_at ON files(imported_at);

-- 2. 音视频播放会话表：记录音乐播放器 / 媒体播放器的实际播放时长与日期。
CREATE TABLE IF NOT EXISTS media_play_sessions (
  id               TEXT PRIMARY KEY,
  file_id          TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  media_type       TEXT NOT NULL DEFAULT 'audio', -- 'audio' | 'video'
  started_at       TEXT NOT NULL,                 -- ISO-8601
  ended_at         TEXT NOT NULL,                 -- ISO-8601
  duration_seconds INTEGER NOT NULL DEFAULT 0,    -- 实际播放秒数（不含暂停）
  completed        INTEGER NOT NULL DEFAULT 0     -- 1 = 完整播完
);

CREATE INDEX IF NOT EXISTS idx_media_play_sessions_started ON media_play_sessions(started_at);
CREATE INDEX IF NOT EXISTS idx_media_play_sessions_file ON media_play_sessions(file_id, started_at);
