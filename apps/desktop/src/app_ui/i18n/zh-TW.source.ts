/**
 * 繁體中文 · **源域**（`source.*`）。
 *
 * ## 为什么源域单独成文件（D264）
 *
 * `zh-CN.ts` 在 D264 加了程序档的十条文案之后越过了 1200 行的硬门禁
 * （`tools/check-line-count.mjs`）。源域的键本来就自成一块（源面板的全部文案），
 * 因此整块搬进本文件——搬的是**位置**，不是**内容**（键名与文案一字未改）。
 *
 * **三语的对应关系**：`zh-CN.source.ts` → `zh-TW.source.ts` → `en.source.ts`；
 * 三份的键集**逐条相等**（由 TS 类型强制：少一个键、多一个键都会报错）。
 */

import type { DictZhCNSource } from "./zh-CN.source";

/** 源域的繁體中文文案。 */
export const zhTWSource: Record<keyof DictZhCNSource, string> = {
"source.add": "新增源",
"source.pickFolderTitle": "選擇源資料夾",
"source.list": "已新增的源",
"source.noSource": "尚無源",
"source.copyAsAlbum": "建立為相簿（僅目前物件）",
"source.createSyncAlbum": "建立為同步相簿",
"source.exclude": "排除",
"source.unexclude": "取消排除",
"source.treeFailed": "源目錄樹載入失敗：{err}",
"source.scanCompleted": "掃描完成：索引 {indexed} / 變更 {changed} / 缺失 {missing} / 清理 {removed}",
"source.scanError": "掃描錯誤：{err}",
"source.mountFailed": "掛載失敗：{err}",
"source.unmountFailed": "卸載失敗：{err}",
"source.scanStarted": "掃描已啟動",
"source.autoScanStarted": "源路徑已失效，正在掃描以清理舊索引",
"source.relocate": "重新定位源路徑",
"source.relocatePickTitle": "選擇源的新位置",
"source.relocateConfirmTitle": "重新定位源「{name}」？",
"source.relocateConfirmBody": "把該源指向新的資料夾位置。",
"source.relocateConfirmWarn": "源目錄已失效。重新定位後，掃描會按內容把仍在磁碟上的檔案接回原索引，因此標籤、評分與相簿成員都不會遺失。",
"source.relocated": "已重新定位源「{name}」（保留 {count} 條索引）",
"source.relocateFailed": "重新定位失敗：{err}",
"source.scanStartFailed": "啟動掃描失敗：{err}",
"source.added": "已新增源：{name}",
"source.alreadyAdded": "該資料夾已新增為源：{name}",
"source.pickFailed": "選擇資料夾失敗：{err}",
"source.renamed": "源已重新命名：{name}",
"source.renameFailed": "重新命名失敗：{err}",
"source.renameEmpty": "別名不能為空",
"source.copiedAsAlbum": "已複製為相簿：{name}",
"source.copyAsAlbumFailed": "複製為相簿失敗：{err}",
"source.createdAsAlbum": "已建立為相簿：{name}",
"source.createAsAlbumFailed": "建立為相簿失敗：{err}",
"source.createdAsSyncAlbum": "已建立為同步相簿：{name}",
"source.createSyncAlbumFailed": "建立為同步相簿失敗：{err}",
"source.excludeConfirmTitle": "排除子資料夾：{name}",
"source.excludeConfirmBody": "該資料夾及其全部子資料夾會從目錄樹與媒體庫檢視中隱藏，只保留索引（路徑、類型、大小、時間、標記），不再產生縮圖等衍生產物。",
"source.excludeConfirmWarn": "索引、標籤、評分、色彩參考與相簿成員全部保留，隨時可以取消排除還原；但已產生的縮圖、預覽等大檔案會被刪除（磁碟上的原始檔案不動），取消排除後由下一次掃描重建。",
"source.excluded": "已排除：{name}",
"source.excludeFailed": "排除失敗：{err}",
"source.unexcludeTitle": "取消排除",
"source.unexcludeHint": "勾選要還原的子資料夾；還原後它們立刻回到目錄樹與媒體庫，縮圖等衍生產物在下一次掃描時重建。",
"source.unexcludeSelected": "還原選取",
"source.unexcludeAll": "全部還原",
"source.unexcludeNothing": "沒有勾選任何資料夾",
"source.unexcluded": "已還原 {count} 個資料夾",
"source.unexcludeFailed": "取消排除失敗：{err}",
// 程式檔（D264）：一般資料夾給「登記為程式」，程式資料夾給三種隨需掃描 + 「取消登記」。
"source.registerProgram": "登記為程式",
"source.unregisterProgram": "取消登記",
"source.scanMedia": "掃描媒體",
"source.scanDocument": "掃描文件",
"source.scanAll": "掃描全量",
"source.registeredAsProgram": "已登記為程式：{name}",
"source.registerProgramFailed": "登記為程式失敗：{err}",
"source.unregisteredProgram": "已取消登記：{name}",
"source.unregisterProgramFailed": "取消登記失敗：{err}",
"source.programScanStarted": "正在掃描程式資料夾：{name}",
"source.programScanFailed": "程式資料夾掃描失敗：{err}",
"source.programScanCompleted": "程式資料夾掃描完成：索引 {indexed} / 變更 {changed}",
"source.programScan.title": "正在掃描程式資料夾",
"source.programRoot": "程式",
};
