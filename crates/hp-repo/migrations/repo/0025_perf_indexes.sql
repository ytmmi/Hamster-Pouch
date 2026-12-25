-- 0025_perf_indexes.sql：高频查询复合与覆盖索引（只增不改表结构、不动存量数据）。
-- 1. file.query 键集游标默认排序键（missing_status = 0 局部索引，避免每页 TEMP B-TREE）。
CREATE INDEX IF NOT EXISTS idx_files_query_order
  ON files(relative_path, source_id, id) WHERE missing_status = 0;

-- 2. tag 计数 / 反查 / 排行（PK 为 (file_id, tag_id)，缺少以 tag_id 为前导的索引）。
CREATE INDEX IF NOT EXISTS idx_file_tags_tag ON file_tags(tag_id);
CREATE INDEX IF NOT EXISTS idx_file_auto_tags_tag ON file_auto_tags(tag_id);

-- 3. 相册子树递归 CTE 与子相册查询（缺少 parent_album_id 前导索引）。
CREATE INDEX IF NOT EXISTS idx_albums_parent ON albums(parent_album_id);

-- 4. 相册成员分页排序键 (added_at, file_id)。
CREATE INDEX IF NOT EXISTS idx_album_member_page
  ON album_member(album_id, added_at, file_id);

-- 5. 删除文件清理 album_sync_exclusion 时按 file_id 反查。
CREATE INDEX IF NOT EXISTS idx_album_sync_exclusion_file
  ON album_sync_exclusion(file_id);

-- 6. 统计查询按时间范围扫描 program_runs / reader_annotations。
CREATE INDEX IF NOT EXISTS idx_program_runs_started
  ON program_runs(started_at);
CREATE INDEX IF NOT EXISTS idx_reader_annotations_created
  ON reader_annotations(created_at);
