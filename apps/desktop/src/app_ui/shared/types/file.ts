/**
 * M4：文件索引与元数据类型。
 */

export type { FileMetadataResult } from "@hamster-pouch/shared-types";

/** album_members / file_query 返回元素 */
export interface FileItem {
  id: string;
  source_id: string;
  relative_path: string;
  media_type: string;
  /**
   * 文件的**标记集合**（D102 用户口径："book 为标记，标记可以交叉"）。
   *
   * 标记是**可多值**、**与类目正交**的一维：一个文件可以同时带 `book` 与 `manga`。
   * 取值是**可注册清单**的 id（内置 `book` / `manga`，见 `BLUEPRINT_BUILTIN_MARKS`）。
   *
   * 恒为数组（可能为空）——**不再是单值"子类型"**，消费方不要当"必有"。
   */
  marks: string[];
  size: number;
  mtime: string;
  /**
   * 图片的**显示宽高**（EXIF 方向已应用，缺陷 0043）；非图片或回填未覆盖时为 `null`。
   *
   * 布局消费方（媒体预览虚拟化、胶片栏）据此直接算宽高比，缺值才回退到
   * 旧的"占位估计 + 异步量测"路径——**不要**把 `null` 当成 1:1。
   */
  width: number | null;
  height: number | null;
  /**
   * **本条成员真正所属的相册 id**（D246；`file.query` 的结果恒为 `null`/缺省）。
   *
   * 相册成员按子树聚合（D244）后，父相册的列表里会混进子相册的成员。界面据此把
   * "相册自己的文件"与"来自子相册的文件"分开——用户口径：两者**平行**，不是嵌套。
   */
  album_id?: string | null;
  /** 调色板主色列表（`#rrggbb`），未提取时为空或省略。 */
  colors?: string[];
}

export interface FileMetadataArgs {
  repoId: string;
  fileId: string;
}

export interface FilePathArgs {
  repoId: string;
  fileId: string;
}

/**
 * `file.query` 的过滤条件（契约里的 `filter` 对象）。
 *
 * 三者都是**可选**：不传即不按该维度过滤。
 */
export interface FileQueryFilter {
  /**
   * 只返回这些媒体类型（`image` / `video` / `audio` / `text`）；**缺省或空数组 = 不筛**。
   *
   * 是**集合**而不是单个取值（D95）：面板的类型域本来就是一组——媒体预览的「全部」
   * 指的是图片 / 视频 / 音频这三个（不是"索引里的一切"），图书预览指的是文本这一个。
   * 未知取值由后端拒为 `validation`（不静默丢掉那一项）。
   */
  mediaTypes?: string[];
  sourceId?: string;
  /** 只返回相对路径以 `<dirPrefix>/` 开头的文件（含更深子目录）。 */
  dirPrefix?: string;
}

/**
 * `file.query` 的命令参数（**游标分页**，D78）。
 *
 * `limit` 只是**页大小**；`cursor` 是上次响应里的 `nextCursor`（不透明字符串，
 * 原样回传即可续页，调用方不得解析其内容）。
 */
export interface FileQueryArgs {
  repoId: string;
  filter?: FileQueryFilter;
  cursor?: string | null;
  limit?: number;
}

/**
 * `file.query` 的响应体。
 *
 * **排序键**：`(relative_path, source_id, id)` 升序——分页顺序由它决定，
 * 且翻页途中库内容变动不会漏项/重复（键集游标，不是 `OFFSET`）。
 */
export interface FileQueryPage {
  items: FileItem[];
  /** `null` = 已到末页。 */
  nextCursor: string | null;
}

/** thumb_get 命令参数 */
export interface ThumbGetArgs {
  repoId: string;
  fileId: string;
  /**
   * 该单元需要的**设备像素长边**（px）；后端向上吸附到档梯
   * （320 / 480 / 640 / 960 / 1280）后分档缓存（缺陷 0046）。
   *
   * 省略 = 按首档 320 处理（与升级前一致）；视频首帧与音频波形图忽略此参数。
   */
  size?: number;
}

/** preview_get 命令参数（有界预览，供 Chromium 无法解码的 HEIC/HEIF 查看，缺陷 0019） */
export interface PreviewGetArgs {
  repoId: string;
  fileId: string;
}

/** file_rename 命令参数 */
export interface FileRenameArgs {
  repoId: string;
  fileId: string;
  newName: string;
}

/** file_trash 命令参数 */
export interface FileTrashArgs {
  repoId: string;
  fileIds: string[];
}

/**
 * `file.setMarks` 命令参数：**增删**一组文件的标记。
 *
 * 标记是**可多值**的（D102：一个文件可以同时带 `book` 与 `manga`），因此接口是
 * "加哪些、减哪些"而不是"设成什么"：`add` / `remove` 各自幂等。
 */
export interface FileSetMarksArgs {
  repoId: string;
  /** 要改标记的文件 ID（不存在的 id 由后端静默跳过，见命令说明）。 */
  fileIds: string[];
  /** 要**打上**的标记 id（未注册的标记允许写入，清单注册后自动生效）。 */
  add?: string[];
  /** 要**移除**的标记 id。 */
  remove?: string[];
}

/** file_reanalyze 命令参数 */
export interface FileReanalyzeArgs {
  repoId: string;
  fileId: string;
}
