/**
 * English · **源域**（`source.*`）。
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

/** 源域的英文文案。 */
export const enSource: Record<keyof DictZhCNSource, string> = {
"source.add": "Add Source",
"source.pickFolderTitle": "Choose a source folder",
"source.list": "Added Sources",
"source.noSource": "No sources",
"source.copyAsAlbum": "Create as album (current object only)",
"source.createSyncAlbum": "Create as synced album",
"source.exclude": "Exclude",
"source.unexclude": "Unexclude",
"source.treeFailed": "Failed to load source tree: {err}",
"source.scanCompleted": "Scan complete: indexed {indexed} / changed {changed} / missing {missing} / removed {removed}",
"source.scanError": "Scan error: {err}",
"source.mountFailed": "Failed to mount: {err}",
"source.unmountFailed": "Failed to unmount: {err}",
"source.scanStarted": "Scan started",
"source.autoScanStarted": "Source path is invalid; scanning to clean up stale index rows",
"source.relocate": "Relocate source path",
"source.relocatePickTitle": "Choose the source's new location",
"source.relocateConfirmTitle": "Relocate source \"{name}\"?",
"source.relocateConfirmBody": "Point this source at a new folder location.",
"source.relocateConfirmWarn": "The source directory is no longer there. After relocating, the scan re-attaches files that are still on disk to their original index rows by content, so tags, ratings and album membership are kept.",
"source.relocated": "Relocated source \"{name}\" ({count} index rows kept)",
"source.relocateFailed": "Relocate failed: {err}",
"source.scanStartFailed": "Failed to start scan: {err}",
"source.added": "Source added: {name}",
"source.alreadyAdded": "Folder already added as a source: {name}",
"source.pickFailed": "Failed to pick folder: {err}",
"source.renamed": "Source renamed: {name}",
"source.renameFailed": "Rename failed: {err}",
"source.renameEmpty": "Alias cannot be empty",
"source.copiedAsAlbum": "Copied as album: {name}",
"source.copyAsAlbumFailed": "Failed to copy as album: {err}",
"source.createdAsAlbum": "Created as album: {name}",
"source.createAsAlbumFailed": "Failed to create as album: {err}",
"source.createdAsSyncAlbum": "Created as synced album: {name}",
"source.createSyncAlbumFailed": "Failed to create as synced album: {err}",
"source.excludeConfirmTitle": "Exclude subfolder: {name}",
"source.excludeConfirmBody": "This folder and all its subfolders will be hidden from the source tree and the media library. They stay indexed (path, type, size, time, marks) but no longer produce thumbnails or other derived files.",
"source.excludeConfirmWarn": "Index entries, tags, ratings, color references and album membership are all kept, and you can unexclude at any time. Thumbnails and previews already generated are deleted (the files on disk are untouched) and rebuilt by the next scan after you restore the folder.",
"source.excluded": "Excluded: {name}",
"source.excludeFailed": "Failed to exclude: {err}",
"source.unexcludeTitle": "Unexclude",
"source.unexcludeHint": "Tick the subfolders to restore; they return to the source tree and the media library immediately, and thumbnails are rebuilt by the next scan.",
"source.unexcludeSelected": "Restore selected",
"source.unexcludeAll": "Restore all",
"source.unexcludeNothing": "No folder selected",
"source.unexcluded": "Restored {count} folder(s)",
"source.unexcludeFailed": "Failed to unexclude: {err}",
// Program tier (D264): ordinary folders get "Register as program"; program folders
// get the three on-demand scans plus "Unregister".
"source.registerProgram": "Register as program",
"source.unregisterProgram": "Unregister",
"source.scanMedia": "Scan media",
"source.scanDocument": "Scan documents",
"source.scanAll": "Scan everything",
"source.registeredAsProgram": "Registered as program: {name}",
"source.registerProgramFailed": "Failed to register as program: {err}",
"source.unregisteredProgram": "Unregistered: {name}",
"source.unregisterProgramFailed": "Failed to unregister: {err}",
"source.programScanStarted": "Scanning program folder: {name}",
"source.programScanFailed": "Program folder scan failed: {err}",
"source.programScanCompleted": "Program folder scan done: {indexed} indexed / {changed} changed",
"source.programScan.title": "Scanning program folder",
"source.programRoot": "Program",
};
