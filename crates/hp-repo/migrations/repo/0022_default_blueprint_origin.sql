-- 仓库库迁移 0022：蓝图 origin 字段（'user' | 'seeded'），并将默认蓝图规范为「默认」并只读保护。
-- forward-only：本文件发布后禁止修改。

ALTER TABLE blueprints ADD COLUMN origin TEXT NOT NULL DEFAULT 'user';

-- 将旧内置默认蓝图（含 default_version 或名为「媒体-测试」「默认蓝图」）规范为「默认」+ seeded。
UPDATE blueprints
SET name = '默认', origin = 'seeded'
WHERE name IN ('媒体-测试', '默认蓝图', '預設藍圖', 'Default blueprint')
  AND (
    json_extract(blueprint_json, '$.default_version') IS NOT NULL
    OR is_default = 1
  );

UPDATE blueprints
SET origin = 'seeded'
WHERE name = '默认';
