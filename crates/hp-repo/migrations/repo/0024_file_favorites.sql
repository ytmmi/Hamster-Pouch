-- 文件收藏表（仓库库迁移 0024）：与评分 / 标记 / 标签正交的独立收藏集合。
CREATE TABLE IF NOT EXISTS file_favorites (
    file_id    TEXT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_file_favorites_created_at
    ON file_favorites(created_at DESC);
