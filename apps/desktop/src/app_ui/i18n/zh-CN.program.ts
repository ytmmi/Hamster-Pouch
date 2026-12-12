/** 简体中文 · 程序域补充文案（拖入导入与刷新）。 */
export const zhCNProgram = {
  "program.drop.title": "松开鼠标导入程序",
  "program.drop.hint": "将自动推断程序所在文件夹并登记为主启动项",
  "program.drop.emptyHint": "也可直接从资源管理器拖入 .exe 文件导入程序",
  "program.drop.onlyExe": "请拖入 .exe 可执行文件",
  "program.drop.imported": "已导入程序：{name}",
  "program.drop.importedWithSource": "已导入程序「{name}」（已自动挂载所在目录为源）",
  "program.drop.importedMany": "已导入 {count} 个程序",
  "program.drop.alreadyExists": "程序已存在：{name}",
  "program.drop.failed": "导入程序失败：{err}",
  "program.drop.unavailable": "当前环境不支持读取拖入文件的本地路径",
  "program.preview.refreshIcons": "刷新图标",
} as const;

export type DictZhCNProgram = typeof zhCNProgram;
