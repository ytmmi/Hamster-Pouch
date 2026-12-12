/** 繁體中文 · 程式域補充文案（拖入匯入與重新整理）。 */
import type { DictZhCNProgram } from "./zh-CN.program";

export const zhTWProgram: Record<keyof DictZhCNProgram, string> = {
  "program.drop.title": "放開滑鼠匯入程式",
  "program.drop.hint": "將自動推斷程式所在資料夾並登記為主啟動項",
  "program.drop.emptyHint": "也可直接從檔案總管拖入 .exe 檔案匯入程式",
  "program.drop.onlyExe": "請拖入 .exe 執行檔",
  "program.drop.imported": "已匯入程式：{name}",
  "program.drop.importedWithSource": "已匯入程式「{name}」（已自動掛載所在目錄為來源）",
  "program.drop.importedMany": "已匯入 {count} 個程式",
  "program.drop.alreadyExists": "程式已存在：{name}",
  "program.drop.failed": "匯入程式失敗：{err}",
  "program.drop.unavailable": "目前環境不支援讀取拖入檔案的本機路徑",
  "program.preview.refreshIcons": "重新整理圖示",
};
