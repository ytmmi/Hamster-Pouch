/**
 * M4：文件元数据 / 查询 / 路径 / 缩略图 / 重命名 / 回收站 / 重分析命令封装。
 *
 * **D76 迁移状态：已包装**（批次 `file`，2026-09）。全部命令返回
 * `{ ok, data?, error? }`，这里经 [`invokeApi`] 解包：调用方拿到的仍是原来的领域值，
 * 失败时抛带 `code` 的 [`HpApiFailure`]，界面按 `code` 走 i18n（D27）。
 */

import { invokeApi } from "./call";

import type {
  FileItem,
  FileMetadataArgs,
  FileMetadataResult,
  FilePathArgs,
  FileQueryArgs,
  FileQueryPage,
  FileReanalyzeArgs,
  FileRenameArgs,
  FileSetMarksArgs,
  FileTrashArgs,
  PreviewGetArgs,
  ThumbGetArgs,
} from "../types";

/** 读取文件元数据 */
export function fileMetadata(args: FileMetadataArgs): Promise<FileMetadataResult> {
  return invokeApi<FileMetadataResult>("file_metadata", {
    repoId: args.repoId,
    fileId: args.fileId,
  });
}

/** 获取文件绝对路径（供 convertFileSrc 预览） */
export function filePath(args: FilePathArgs): Promise<string> {
  return invokeApi<string>("file_path", {
    repoId: args.repoId,
    fileId: args.fileId,
  });
}

/**
 * 按仓库**游标分页**查询文件索引（D78）。
 *
 * 请求 `{ repoId, filter?, cursor?, limit? }`（`limit` 只是页大小）；
 * 响应 `{ items, nextCursor }`——把 `nextCursor` 原样回传即可续页，`null` 表示末页。
 * 排序键 `(relative_path, source_id, id)`。
 */
export function fileQuery(args: FileQueryArgs): Promise<FileQueryPage> {
  return invokeApi<FileQueryPage>("file_query", {
    repoId: args.repoId,
    filter: args.filter ?? null,
    cursor: args.cursor ?? null,
    limit: args.limit ?? null,
  });
}

/** 获取文件缩略图绝对路径（后端按需生成并缓存；null=不可用） */
export function thumbGet(args: ThumbGetArgs): Promise<string | null> {
  return invokeApi<string | null>("thumb_get", {
    repoId: args.repoId,
    fileId: args.fileId,
    // 缺省传 null：后端 `size: Option<u32>` 收下即按首档（320）处理，
    // 与旧调用方逐位一致（缺陷 0046）。
    size: args.size ?? null,
  });
}

/**
 * 获取文件**有界预览**绝对路径（后端按需生成并缓存；null=不可用）。
 *
 * 长边 ≤ 2048 的 JPEG；供 Chromium 无法原生解码的图片（HEIC/HEIF）查看器使用，
 * 见 `shared/previewUrl.ts` 的调用策略。
 */
export function previewGet(args: PreviewGetArgs): Promise<string | null> {
  return invokeApi<string | null>("preview_get", {
    repoId: args.repoId,
    fileId: args.fileId,
  });
}

/** 重命名文件（磁盘重命名 + 更新索引） */
export function fileRename(args: FileRenameArgs): Promise<FileItem> {
  return invokeApi<FileItem>("file_rename", {
    repoId: args.repoId,
    fileId: args.fileId,
    newName: args.newName,
  });
}

/** 将文件批量移入系统回收站 */
export function fileTrash(args: FileTrashArgs): Promise<number> {
  return invokeApi<number>("file_trash", {
    repoId: args.repoId,
    fileIds: args.fileIds,
  });
}

/**
 * **增删**一组文件的标记（返回实际改动的文件数）。
 *
 * 标记是**可多值**、**与类目正交**的一维（D102 用户口径："book 为标记，标记可以交叉"）：
 * 一个文件可以同时带 `book` 与 `manga`，因此是"加哪些 / 减哪些"而不是"设成什么"。
 */
export function fileSetMarks(args: FileSetMarksArgs): Promise<number> {
  return invokeApi<number>("file_set_marks", {
    repoId: args.repoId,
    fileIds: args.fileIds,
    add: args.add ?? [],
    remove: args.remove ?? [],
  });
}

/** 级联清理仓库内所有对象（文件/程序）上的指定标记（删除仓库级自定义标记时调用）。 */
export function filePurgeMark(repoId: string, mark: string): Promise<number> {
  return invokeApi<number>("file_purge_mark", {
    repoId,
    mark,
  });
}

/**
 * 重新分析单个文件（重算哈希 / 缩略图 / 媒体信息 / **调色板**）。
 *
 * **后台任务**（与 `sourceScan` 同款）：立即返回 `taskId`，进度浮窗、取消按钮、完成后的
 * 状态与刷新全部由 `scan.progress` / `scan.completed` / `scan.error` 事件驱动
 * （`core/taskStore.ts` 只认事件、不认命令）。因此调用方**不要**再自己弹状态或刷新 ——
 * 任务结束时 `scan.completed` 的处理器会 `refresh()`。
 */
export function fileReanalyze(args: FileReanalyzeArgs): Promise<string> {
  return invokeApi<string>("file_reanalyze", {
    repoId: args.repoId,
    fileId: args.fileId,
  });
}

/**
 * 手动触发一轮图片尺寸回填（0043 阶段 2）。
 *
 * 平时用不着调用：打开仓库时后端会**自动**低优先级跑一轮（补齐 `files.width` 为
 * `NULL` 的图片行）。这个命令留给"扫描刚写进大量新图、又不想等下次开仓"的场景。
 *
 * 进度与收尾由 `file.backfill.progress` / `file.backfill.completed` 事件驱动
 * （与扫描同款：调用方不要自己弹状态）。已有任务在跑时返回 `conflict`。
 */
export function fileBackfill(): Promise<string> {
  return invokeApi<string>("file_backfill", {});
}

export interface FileStartDragResult {
  effect: "copy" | "move" | "cancel" | "none";
  movedFileIds: string[];
}

/** 发起系统原生文件拖拽（支持拖出到系统资源管理器移动/复制）。 */
export function fileStartDrag(args: {
  repoId: string;
  fileIds: string[];
}): Promise<FileStartDragResult> {
  return invokeApi<FileStartDragResult>("file_start_drag", {
    repoId: args.repoId,
    fileIds: args.fileIds,
  });
}

/** 在系统资源管理器中定位并选中指定文件。 */
export function fileReveal(args: {
  repoId: string;
  fileId: string;
}): Promise<void> {
  return invokeApi<void>("file_reveal", {
    repoId: args.repoId,
    fileId: args.fileId,
  });
}

/** 为源内任意文件夹添加或取消标记（enabled=true 时自动确保文件夹行存在）。 */
export function fileMarkFolder(
  repoId: string,
  sourceId: string,
  relativePath: string,
  mark: string,
  enabled: boolean,
): Promise<string> {
  return invokeApi<string>("file_mark_folder", {
    repoId,
    sourceId,
    relativePath,
    mark,
    enabled,
  });
}
