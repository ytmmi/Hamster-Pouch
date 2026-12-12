-- 仓库库迁移 0020：重置历史程序图标状态（修复 GetDIBits 空 HDC 失败与 WebP 透明通道丢失后自动重提一次）。
UPDATE programs SET icon_status = 0 WHERE icon_status != 0;
