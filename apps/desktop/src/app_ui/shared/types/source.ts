/**
 * M2：媒体源类型。
 */

export type { SourceItem } from "@hamster-pouch/shared-types";

/** source_tree 返回元素 — 递归目录树（源节点 + 子文件夹） */
export interface SourceTreeNode {
  key: string;
  name: string;
  local_path: string | null;
  relative_path: string | null;
  source_id: string | null;
  file_count: number;
  /**
   * 这个目录**在不在**某个已登记程序根之下（`is_under_any_prefix` 的**前缀**语义，D264 / D-5）。
   *
   * ⚠️ **不是**"这个目录自己是不是根"——程序根**自身**与它的**全部后代**都是 `true`
   * （D272 修正了这句注释：原文写"是不是程序根"，与后端 `tree_nodes_to_items` 里
   * `is_under_any_prefix` 的判据不符）。要问"我自己是不是根"，看
   * `source.programRoots` 的 `relativePath` **相等**比对，或 `program_file_id` 是否
   * **等于本节点自己的**程序行 id（后者的语义是"拥有这个目录的那个程序"，后代节点
   * 也会拿到**所属程序**的 id）。
   *
   * 源面板的右键菜单据此**分档**：程序目录给「扫描媒体 / 扫描文档 / 扫描全量 /
   * 取消登记」，普通目录给「登记为程序 / 排除 …」。源根恒为 `false`。
   * **该分档不受上面那条语义差异影响**（`sourceMenu.ts` 只看 `relativePath === null`
   * 与 `isProgram`，两种语义给出同一档菜单）。
   */
  is_program: boolean;
  /**
   * **拥有**这个目录的那个程序行的 `files.id`。
   *
   * 取**最长命中前缀**：程序根自身与它的全部后代都拿到**同一个** id——「取消登记」要
   * 取消的是"拥有这个目录的那个程序"，后代节点因此也必须带它（后端
   * `.max_by_key(|(p, _)| p.len())`，D264）。
   *
   * 「取消登记」命令要的**恰恰是程序行的 id**（`program.unregister` 的入参），
   * 因此后端在树里一并给出——前端不必再发一条命令去查 id。
   */
  program_file_id: string | null;
  children: SourceTreeNode[];
}

export interface SourceMountArgs {
  repoId: string;
  localPath: string;
  alias?: string;
  parentSourceId?: string;
}

export interface SourceUnmountArgs {
  repoId: string;
  sourceId: string;
}

/** source_unmount_preview 返回：完全卸载影响预估（警告弹窗据此如实告知用户） */
export interface SourceUnmountPreview {
  /** 该源的文件索引行数。 */
  file_count: number;
  /** 受影响的相册（含各自成员数）。 */
  albums: { album_id: string; name: string; members: number }[];
  /** 将被删除的相册成员关系总数。 */
  member_count: number;
  /** 将被删除的人工 + 自动 tag 关联数。 */
  tag_count: number;
  /** 将被删除的评分数。 */
  rating_count: number;
  /** 将被删除的色彩参考数。 */
  color_count: number;
  /** 将被删除的 AI 覆盖撤销记录数。 */
  ai_undo_count: number;
  /** 因该源被卸载而改为普通相册的跟随相册数。 */
  sync_album_count: number;
  /** 被摘挂为顶层源的子源数。 */
  child_source_count: number;
}

export interface SourceRenameArgs {
  repoId: string;
  sourceId: string;
  alias: string;
}

export interface SourceListArgs {
  repoId: string;
}

export interface SourceScanArgs {
  repoId: string;
  sourceId: string;
  full?: boolean;
}

export type {
  SourceHealthItem,
  SourceHealthResult,
  SourceRelocateResult,
} from "@hamster-pouch/shared-types";

/** source_health 的命令参数（只读，不带 sourceId = 全仓库）。 */
export interface SourceHealthArgs {
  repoId: string;
}

/** source_relocate 的命令参数：把源指向新的本地路径。 */
export interface SourceRelocateArgs {
  repoId: string;
  sourceId: string;
  /** 新的本地路径（必须是一个存在的目录）。 */
  localPath: string;
}

/** 一条子目录排除记录（source_exclusions / source_exclude 返回元素） */
export interface SourceExclusionItem {
  source_id: string;
  /** 源内相对目录，已归一化为 `/` 分隔、无首尾斜杠；命中它自身与全部后代。 */
  relative_path: string;
  excluded_at: string;
}

/** source_exclusions / source_exclude 返回：该范围内的最新排除清单 */
export interface SourceExclusionList {
  items: SourceExclusionItem[];
}

/** source_unexclude 返回：实际取消的条数 + 该源剩余清单 */
export interface SourceUnexcludeResult {
  removed: number;
  items: SourceExclusionItem[];
}

/** 列出排除清单：`sourceId` 省略 = 整个仓库（面板据此决定菜单项是否显示） */
export interface SourceExclusionsArgs {
  repoId: string;
  sourceId?: string;
}

export interface SourceExcludeArgs {
  repoId: string;
  sourceId: string;
  /** 子文件夹相对路径（源根不参与排除，排除整个源请用卸载）。 */
  relativePath: string;
}

export interface SourceUnexcludeArgs {
  repoId: string;
  sourceId: string;
  /** 要恢复的相对目录清单（逐个勾选）。 */
  relativePaths: string[];
}
