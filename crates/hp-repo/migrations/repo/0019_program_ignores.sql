-- 程序忽略清单：用户显式「取消登记并忽略」的目录。
-- 全自动扫描遇到命中程序特征但在此表中的目录时，不再自动登记为程序，按普通目录处理。
CREATE TABLE IF NOT EXISTS program_ignores (
  source_id         TEXT NOT NULL,
  dir_relative_path TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  PRIMARY KEY (source_id, dir_relative_path),
  FOREIGN KEY (source_id) REFERENCES sources(id) ON DELETE CASCADE
);
