/**
 * 简体中文 · **源域**（`source.*`）。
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

/** 源域的简体中文文案（键集的**真相**）。 */
export const zhCNSource = {
"source.add": "添加源",
"source.pickFolderTitle": "选择源文件夹",
"source.list": "已添加的源",
"source.noSource": "暂无源",
"source.copyAsAlbum": "创建为相册（仅当前对象）",
"source.createSyncAlbum": "创建为同步相册",
"source.exclude": "排除",
"source.unexclude": "取消排除",
// 源
"source.treeFailed": "源目录树加载失败：{err}",
"source.scanCompleted": "扫描完成：索引 {indexed} / 变更 {changed} / 缺失 {missing} / 清理 {removed}",
"source.scanError": "扫描错误：{err}",
"source.mountFailed": "挂载失败：{err}",
"source.unmountFailed": "卸载失败：{err}",
"source.scanStarted": "扫描已启动",
"source.autoScanStarted": "源路径已失效，正在扫描以清理旧索引",
"source.relocate": "重新定位源路径",
"source.relocatePickTitle": "选择源的新位置",
"source.relocateConfirmTitle": "重新定位源「{name}」？",
"source.relocateConfirmBody": "把该源指向新的文件夹位置。",
"source.relocateConfirmWarn": "源目录已失效。重新定位后，扫描会按内容把仍在磁盘上的文件接回原索引，因此标签、评分与相册成员都不会丢失。",
"source.relocated": "已重新定位源「{name}」（保留 {count} 条索引）",
"source.relocateFailed": "重新定位失败：{err}",
"source.scanStartFailed": "启动扫描失败：{err}",
"source.added": "已添加源：{name}",
"source.alreadyAdded": "该文件夹已添加为源：{name}",
"source.pickFailed": "选取文件夹失败：{err}",
"source.renamed": "源已重命名：{name}",
"source.renameFailed": "重命名失败：{err}",
"source.renameEmpty": "别名不能为空",
"source.copiedAsAlbum": "已复制为相册：{name}",
"source.copyAsAlbumFailed": "复制为相册失败：{err}",
"source.createdAsAlbum": "已创建为相册：{name}",
"source.createAsAlbumFailed": "创建为相册失败：{err}",
"source.createdAsSyncAlbum": "已创建为同步相册：{name}",
"source.createSyncAlbumFailed": "创建为同步相册失败：{err}",
"source.excludeConfirmTitle": "排除子文件夹：{name}",
"source.excludeConfirmBody": "该文件夹及其全部子文件夹会从目录树与媒体库视图中隐藏，只保留索引（路径、类型、大小、时间、标记），不再生成缩略图等衍生产物。",
"source.excludeConfirmWarn": "索引、标签、评分、颜色参考与相册成员全部保留，随时可以取消排除还原；但已生成的缩略图、预览等大文件会被删除（磁盘上的原文件不动），取消排除后由下一次扫描重建。",
"source.excluded": "已排除：{name}",
"source.excludeFailed": "排除失败：{err}",
"source.unexcludeTitle": "取消排除",
"source.unexcludeHint": "勾选要还原的子文件夹；还原后它们立刻回到目录树与媒体库，缩略图等衍生产物在下一次扫描时重建。",
"source.unexcludeSelected": "恢复选中",
"source.unexcludeAll": "全部恢复",
"source.unexcludeNothing": "没有勾选任何文件夹",
"source.unexcluded": "已还原 {count} 个文件夹",
"source.unexcludeFailed": "取消排除失败：{err}",
// 程序档（D264）：普通目录给「登记为程序」，程序目录给三条按需扫描 + 「取消登记」。
"source.registerProgram": "登记为程序",
"source.unregisterProgram": "取消登记",
"source.scanMedia": "扫描媒体",
"source.scanDocument": "扫描文档",
"source.scanAll": "扫描全量",
"source.registeredAsProgram": "已登记为程序：{name}",
"source.registerProgramFailed": "登记为程序失败：{err}",
"source.unregisteredProgram": "已取消登记：{name}",
"source.unregisterProgramFailed": "取消登记失败：{err}",
"source.programScanStarted": "正在扫描程序目录：{name}",
"source.programScanFailed": "程序目录扫描失败：{err}",
"source.programScanCompleted": "程序目录扫描完成：索引 {indexed} / 变更 {changed}",
"source.programScan.title": "正在扫描程序目录",
// 程序角标（D272）：只在 `root` 档（这个目录**自己**是程序根）时出文字——
// 用户常在第二块屏上分辨"这俩目录名字一样"，10px 的角标不够；纯文字又太吵。
// `inner` 档（只是在这个程序之下）只画角标、不出文字，否则整个子树刷满短语。
"source.programRoot": "程序",
} as const;

/** 源域的键集（另两语按它逐条对齐）。 */
export type DictZhCNSource = typeof zhCNSource;
