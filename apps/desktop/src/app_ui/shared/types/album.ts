/**
 * M3：虚拟相册类型。
 */

import type { FileItem } from "./file";

/** album_list 返回元素 */
export interface AlbumItem {
  id: string;
  repo_id: string;
  parent_album_id: string | null;
  name: string;
  kind: string;
  media_type: string | null;
  /** 所属同步根相册；同步根指向自己，非镜像相册为 `null`（D128）。 */
  sync_root_album_id: string | null;
  /** 镜像的源内相对目录（`""` = 源根，`null` = 非镜像相册）（D128）。 */
  sync_dir_path: string | null;
  /** 同一父级内的展示顺序，0 起递增（D132）。 */
  sort_order: number;
  /** 成员数量 */
  member_count: number;
  /**
   * 该相册**子树**里**可见的程序**数量（D272 / 规划 §15.12 裁决 1 的连带项）。
   *
   * 相册树节点的**空心**角标用（"本相册子树里**含**已登记的程序"）。
   *
   * 口径与 `member_count` **逐字同源**（同一个计数函数、只开 `program` 那一档），
   * 因此相册属性**不收**程序时它恒为 0 ⇒ 不画角标 ⇒ 不会出现
   * "角标说有 3 个程序、点进去一个也没有"（D-7 修的正是那个形态）。
   */
  program_count: number;
  created_at: string;
  updated_at: string;
}

export interface AlbumCreateArgs {
  repoId: string;
  name: string;
  kind: string;
  mediaType?: string;
  parentAlbumId?: string;
  sourceId?: string;
  syncMode?: string;
  includeSubsources?: boolean;
  filterJson?: string;
  fileIds?: string[];
}

/** album_create 返回 */
export interface AlbumCreateResult {
  album_id: string;
}

export interface AlbumSetMediaTypeArgs {
  repoId: string;
  albumId: string;
  mediaType?: string;
}

/** album_set_media_type 返回 */
export interface AlbumSetMediaTypeResult {
  removed_count: number;
  op_record_id: string | null;
}

export interface AlbumAddMemberArgs {
  repoId: string;
  albumId: string;
  fileIds: string[];
}

/** album_add_member 返回 */
export interface AlbumMemberResult {
  added: number;
}

export interface AlbumRemoveMemberArgs {
  repoId: string;
  albumId: string;
  fileIds: string[];
}

/** album_remove_member 返回 */
export interface AlbumRemoveResult {
  removed: number;
}

export interface AlbumListArgs {
  repoId: string;
}

export interface AlbumMembersArgs {
  repoId: string;
  albumId: string;
  /** 续页游标：把上次响应的 `nextCursor` 原样回传；不传 = 第一页。 */
  cursor?: string | null;
  /** 页大小（后端默认 500、上限 1000）。 */
  limit?: number | null;
}

/**
 * `album.members` 的返回体：本页 + 下一页游标（`null` = 已到末页）。
 *
 * 与 `file.query` 的 `FileQueryPage` **同形**（D78 先例）：界面按同一套
 * "回传 nextCursor" 的写法消费两种分页。
 */
export interface AlbumMembersPage {
  items: FileItem[];
  nextCursor: string | null;
}

export interface AlbumSyncArgs {
  repoId: string;
  albumId: string;
}

/** album_rename 命令参数 */
export interface AlbumRenameArgs {
  repoId: string;
  albumId: string;
  name: string;
}

/** album_delete 命令参数 */
export interface AlbumDeleteArgs {
  repoId: string;
  albumId: string;
}

/** album_create_snapshot 命令参数（「创建为相册（仅当前对象）」，D128） */
export interface AlbumCreateSnapshotArgs {
  repoId: string;
  name: string;
  mediaType?: string;
  parentAlbumId?: string;
  sourceId: string;
  /** 源内相对目录；省略 = 源根。 */
  relativePath?: string | null;
  includeSubsources?: boolean;
}

/** album_create_sync 命令参数（「创建为同步相册」，D128） */
export interface AlbumCreateSyncArgs {
  repoId: string;
  name: string;
  mediaType?: string;
  parentAlbumId?: string;
  sourceId: string;
  /** 源内相对目录；省略 = 源根。 */
  relativePath?: string | null;
}

/** album_move 命令参数（拖拽改变父相册 / 同级排序，D128 / D132） */
export interface AlbumMoveArgs {
  repoId: string;
  albumId: string;
  /** 目标父相册；`null` / 省略 = 移到顶层。 */
  parentAlbumId?: string | null;
  /** 同级落点：插到该兄弟相册之前；`null` / 省略 = 排到同级末尾（D132）。 */
  beforeAlbumId?: string | null;
}

/** album_move 返回 */
export interface AlbumMoveResult {
  parent_changed: boolean;
  parent_album_id: string | null;
  /** 同级顺序是否变化（拖回原位置为 `false`，不写库）（D132）。 */
  order_changed: boolean;
}

/** album_unsync 命令参数（取消同步，D128） */
export interface AlbumUnsyncArgs {
  repoId: string;
  albumId: string;
}

/** album_unsync 返回 */
export interface AlbumUnsyncResult {
  released_children: number;
}
