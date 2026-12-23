-- 全局配置库迁移 0007：将「媒体-测试」或出厂播种布局统一规范为「默认」并标记为 seeded（只读保护）
-- forward-only：本文件发布后禁止修改。

-- 若已存在名为「媒体-测试」的预设，且尚无名为「默认」的预设，则直接改名并标记为 seeded。
UPDATE layout_presets
SET name = '默认', origin = 'seeded'
WHERE name = '媒体-测试'
  AND NOT EXISTS (SELECT 1 FROM layout_presets WHERE name = '默认');

-- 若已存在 origin='seeded' 的旧默认布局（如「默认布局」），且尚无名为「默认」的预设，则改名为「默认」。
UPDATE layout_presets
SET name = '默认', origin = 'seeded'
WHERE origin = 'seeded'
  AND name IN ('默认布局', '預設版面', 'Default layout')
  AND NOT EXISTS (SELECT 1 FROM layout_presets WHERE name = '默认');

-- 确保名为「默认」的预设一律标记为 seeded。
UPDATE layout_presets
SET origin = 'seeded'
WHERE name = '默认';
