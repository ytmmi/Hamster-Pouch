/**
 * 媒体预览面板：**视图模式 / 排序的取值域与纯函数**。
 *
 * 本文件**无框架依赖**（不 import React / Tauri），因此：
 *
 * 1. 面板只消费这里的判定、排序与列分配函数，不自己写散落的 `if (key === "name")` 分支；
 * 2. 门禁 `pnpm check:panels` 可**直接导入**它，断言面板注册表里的 `select` 候选、
 *    四种排序键的行为与瀑布流列分配（声明与实现漂移会被当场拦下）。
 *
 * 取值域与 `packages/config/src/panels.ts` 的 `media.settings` 一一对应，
 * 也镜像到 `crates/hp-core/src/setting_registry.rs` 的 `PANEL_SETTING_DECLS`。
 */

/** 面板 id（与 `BUILTIN_PANEL_IDS` 一致；也是面板设置的命名空间）。 */
export const MEDIA_PANEL_ID = "media";

/**
 * 「预览图」模式下的**视图**（面板右上角下拉切换；仅在该模式下有效）：
 *
 * - `tile`（平铺）：单元格宽度**固定**（由图片尺寸控制），缩略图统一**方形并裁剪填满**
 *   （`cover`），排成整齐网格；
 * - `adaptive`（自适应，缺省）：**逐行两端对齐**——一行内各格**等高**，高度由该行图片的
 *   宽高比之和反推（宽度按宽高比分配，行满即左右边缘都顶到面板两边），**不同行的高度
 *   不必相同**；
 * - `masonry`（瀑布流）：**列宽固定**（与平铺同宽）、**行高随图像宽高比**变化，列内纵向堆叠。
 *
 * - `name`（文件名）：**列表**——每行一条，媒体类型徽标 + 相对路径 + 体积。
 *
 * 前三者的**图片尺寸**是同一个值（CSS 变量 `--mp-image-size`）：平铺 / 瀑布流落在**宽度**上
 * （两者因此永远同宽、列数也一致），自适应落在**目标行高**上。取值域见 `MEDIA_IMAGE_SIZE_*`。
 * `name` 不消费图片尺寸（没有缩略图，尺寸滑条在该视图下置灰）。
 *
 * 与图像查看器胶片栏的 `filmstripView` 同口径：`tile` = 统一方形 + 裁剪填满；
 * `adaptive` = 按图像自身宽高比完整显示（胶片栏固定的是**厚度**，这里由每行反推高度）。
 *
 * **`name` 是第四种视图**（D240 / 2026-11-24 用户口径：「顶端的预览图 / 文件名切换取消，文件名并入
 * 视图，为在视图增加文件名」）：此前面板顶端另有一个「预览图 / 文件名」**模式**开关，
 * 它与「视图」下拉是两个正交的控件，而"列表"本来只是第四种排布方式——两处都能决定
 * "怎么排"，用户得先切模式再切视图。合并后只剩一个下拉，列表就是其中一项。
 */
export const MEDIA_VIEW_MODES = ["tile", "adaptive", "masonry", "name"] as const;
export type MediaViewMode = (typeof MEDIA_VIEW_MODES)[number];

/** 条目容器的形态：缩略图网格 / 文件名列表（由视图**派生**，不再是独立开关）。 */
export type MediaPreviewMode = "thumb" | "name";

/**
 * 视图 → 容器形态：只有 `name` 视图用列表，其余三种都是缩略图网格。
 *
 * 面板据此决定渲染哪个容器、恢复哪个滚动位置、开哪套虚拟化。写成纯函数而不是在面板里
 * 散布 `view === "name"`，是为了让"哪些视图共用同一个容器"只有一处判定（门禁也直接断言它）。
 */
export function mediaPreviewMode(view: MediaViewMode): MediaPreviewMode {
  return view === "name" ? "name" : "thumb";
}

/** 排序键（面板右上角「排序」下拉）：名称 / 时间 / 大小 / 类型。 */
export const MEDIA_SORT_KEYS = ["name", "time", "size", "type"] as const;
export type MediaSortKey = (typeof MEDIA_SORT_KEYS)[number];

/** 排序方向（下拉里由一条横线与排序键分隔）：正序（缺省）/ 倒序。 */
export const SORT_DIRECTIONS = ["asc", "desc"] as const;
export type SortDirection = (typeof SORT_DIRECTIONS)[number];

export function isMediaViewMode(value: unknown): value is MediaViewMode {
  return typeof value === "string" && (MEDIA_VIEW_MODES as readonly string[]).includes(value);
}

export function isMediaSortKey(value: unknown): value is MediaSortKey {
  return typeof value === "string" && (MEDIA_SORT_KEYS as readonly string[]).includes(value);
}

export function isSortDirection(value: unknown): value is SortDirection {
  return typeof value === "string" && (SORT_DIRECTIONS as readonly string[]).includes(value);
}

/**
 * 排序只用到这四个字段。
 *
 * 这里用**结构类型**而不是 `shared/types` 的 `FileItem`：本文件要能被门禁直接 import，
 * 少一层依赖就少一处"门禁加载不到"的可能，且比较函数本来也只关心这四个字段。
 */
export interface SortableFile {
  relative_path: string;
  size: number;
  mtime: string;
  media_type: string;
}

/** 取路径的最后一段（文件名）。面板的条目名与重命名默认值共用这一份。 */
export function fileName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/**
 * `mtime` → 可比较的数值。
 *
 * 索引里的 `mtime` 是 **epoch 纳秒十进制字符串**（`hp-scanner` 的 `file_stat`），
 * 这里也接受 `Date.parse` 认得的字符串；解析不出时返回 `0`（不影响排序结果，
 * 也**不抛错**——列出文件不该因为一个坏时间戳而失败）。
 */
export function mtimeValue(raw: string | null | undefined): number {
  const text = String(raw ?? "").trim();
  if (!text) return 0;
  const ms = /^\d+$/.test(text) ? Number(text) / 1e6 : Date.parse(text);
  return Number.isFinite(ms) ? ms : 0;
}

const NATURAL_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const PLAIN_COLLATOR = new Intl.Collator();

/** 名称比较：按**文件名**、数字感知（`img2` < `img10`）、大小写不敏感。 */
function compareByName(a: SortableFile, b: SortableFile): number {
  const nameA = fileName(a.relative_path);
  const nameB = fileName(b.relative_path);
  const byName = NATURAL_COLLATOR.compare(nameA, nameB);
  if (byName !== 0) return byName;
  // 同名（不同源/目录）时用完整相对路径兜底：**顺序必须确定**，
  // 否则同一次查询的两次渲染可能给出不同次序（列表看起来在抖）。
  return NATURAL_COLLATOR.compare(a.relative_path, b.relative_path);
}

/**
 * 四键比较（都是 `asc` 方向；方向由 [`sortFiles`] 取反）。
 *
 * 时间 / 大小 / 类型相同时**再按名称**排：否则组内顺序由查询顺序决定，
 * 表现为"按类型排序后，同类文件之间忽前忽后"。
 */
export function compareFiles(a: SortableFile, b: SortableFile, key: MediaSortKey): number {
  switch (key) {
    case "time": {
      const byTime = mtimeValue(a.mtime) - mtimeValue(b.mtime);
      return byTime !== 0 ? byTime : compareByName(a, b);
    }
    case "size": {
      const bySize = (a.size ?? 0) - (b.size ?? 0);
      return bySize !== 0 ? bySize : compareByName(a, b);
    }
    case "type": {
      const byType = PLAIN_COLLATOR.compare(String(a.media_type ?? ""), String(b.media_type ?? ""));
      return byType !== 0 ? byType : compareByName(a, b);
    }
    case "name":
    default:
      return compareByName(a, b);
  }
}

/**
 * 排序一份文件列表（**纯函数**：返回新数组，不改动入参，也不改查询顺序的来源）。
 *
 * 使用 Schwartzian 预提键，避免在大列表排序时重复解析 `fileName` / `mtimeValue`。
 */
export function sortFiles<T extends SortableFile>(
  files: readonly T[],
  key: MediaSortKey,
  dir: SortDirection,
): T[] {
  const sign = dir === "desc" ? -1 : 1;
  const keyed = files.map((file) => {
    const rel = file.relative_path;
    const name = fileName(rel);
    let primaryNum = 0;
    let primaryStr = "";
    if (key === "time") {
      primaryNum = mtimeValue(file.mtime);
    } else if (key === "size") {
      primaryNum = file.size ?? 0;
    } else if (key === "type") {
      primaryStr = String(file.media_type ?? "");
    }
    return { file, rel, name, primaryNum, primaryStr };
  });
  keyed.sort((a, b) => {
    if (key === "time" || key === "size") {
      const diff = a.primaryNum - b.primaryNum;
      if (diff !== 0) return sign * diff;
    } else if (key === "type") {
      const cmp = PLAIN_COLLATOR.compare(a.primaryStr, b.primaryStr);
      if (cmp !== 0) return sign * cmp;
    }
    const byName = NATURAL_COLLATOR.compare(a.name, b.name);
    if (byName !== 0) return sign * byName;
    return sign * NATURAL_COLLATOR.compare(a.rel, b.rel);
  });
  return keyed.map((entry) => entry.file);
}

/**
 * 图片宽高比（宽 / 高）；尺寸不可用时回落 `fallback`。
 *
 * **为什么必须有个兜底**：自适应视图把宽高比直接喂给 `flex-grow` / `flex-basis`，
 * 一旦算出 `NaN` / `0` / 负数，那一行的宽度分配就整个作废（格塌成 0 宽、行又不齐）。
 * 索引里**没有**图片尺寸（`media_info_json` 只覆盖视频），所以宽高比只能等 `<img>` 解码后
 * 量 `naturalWidth / naturalHeight`——量之前用 `DEFAULT_CELL_RATIO` 占位。
 */
export function imageRatio(
  width: number,
  height: number,
  fallback: number = DEFAULT_CELL_RATIO,
): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return fallback;
  }
  return width / height;
}

/** 解码前的占位宽高比（1:1）——解码后、或索引里有尺寸时按真实值重排一次。 */
export const DEFAULT_CELL_RATIO = 1;

/**
 * 索引里记录的宽高比（宽 / 高），不可用时返回 `null`（缺陷 0043 阶段 3）。
 *
 * 2026-11-11 起 `files.width`/`files.height` 有值（显示尺寸，EXIF 方向已应用），
 * 所以**首帧**就能按真实比例排版——不必等 `<img>` 解码量 `naturalWidth`，
 * 滚动条与行高也不会先从 1:1 跳一下。
 */
export function indexedRatio(file: {
  width?: number | null;
  height?: number | null;
}): number | null {
  const { width, height } = file;
  if (typeof width !== "number" || typeof height !== "number") return null;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  return width / height;
}

/**
 * 取一个文件该用的宽高比：**解码后量到的**（`cached`）优先，其次索引里的，
 * 最后才回落 `fallback`。
 *
 * 为什么缓存优先：索引尺寸是显示尺寸的近似（EXIF 已应用但只到"长短边"级别），
 * 而解码后量到的是这一张图在这个缩放下真实的像素比——后者才是排版真值。
 */
export function resolveRatio(
  file: { width?: number | null; height?: number | null },
  cached: number | undefined,
  fallback: number = DEFAULT_CELL_RATIO,
): number {
  if (cached !== undefined) return cached;
  return indexedRatio(file) ?? fallback;
}

/**
 * 音频的卡片宽高比：音频**没有**宽高比可用（缩略图是波形图，尺寸自定），
 * 给它一个 3:2 的卡片形状，免得在自适应视图里变成一张方块。
 */
export const AUDIO_CARD_RATIO = 1.5;

/** 视图的容器修饰类（样式表 `.mp-view-tile` / `.mp-view-adaptive` 与它同名）。 */
export function mediaViewClass(view: MediaViewMode): string {
  return `mp-view-${view}`;
}

/** 瀑布流列间距（px；与样式表 `.mp-masonry` / `.mp-masonry-col` 的 `gap` 一致）。 */
export const MASONRY_GAP = 8;

/**
 * 媒体预览**请求的媒体类型集合**：图片 / 视频 / 音频三个，**永不含 text**（D95）。
 *
 * 2026-10-08 用户口径：「媒体预览不包含 text 类型，text 类型在图书预览显示」。
 * 因此这里必须**显式列出**三种，而不是把 `mediaTypes` 留空——
 * 留空在 `file.query` 里是"不筛"，会让文本类（txt / md / epub，2026-10 起已进索引）
 * 漏进媒体预览。口径只在本模块声明一次，面板与门禁都消费它。
 *
 * 2026-11-24 / D239：工具条顶端的「全部 / 图像 / 视频 / 音频」四档下拉**已删除**，
 * 改为按**后缀名**多选筛选（见下面的 {@link extensionFacet}）。类型档位没了，
 * 但"永不请求 text"这条口径与后缀无关、必须继续成立，故收敛成这一个常量。
 */
export const MEDIA_PREVIEW_MEDIA_TYPES = ["image", "video", "audio"] as const;

/** 请求的媒体类型集合（返回**可变副本**，调用方直接放进命令参数）。 */
export function mediaPreviewRequestTypes(): string[] {
  return [...MEDIA_PREVIEW_MEDIA_TYPES];
}

/**
 * 取文件名的**后缀名**（小写、不含点）；没有后缀返回空串。
 *
 * - `photo.JPG` → `jpg`：大小写必须归一，否则同一类文件会在筛选里裂成两项；
 * - `archive.tar.gz` → `gz`：只认最后一段，与资源管理器的"类型"列同口径；
 * - `.gitignore` → `""`：点号在首位是隐藏文件名，不是后缀；
 * - `name.` → `""`：尾部空后缀没有筛选意义。
 */
export function fileExtension(path: string): string {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

/** 后缀筛选里的一项：后缀名 + 它在**当前来源/相册**里的条目数。 */
export interface ExtensionFacet {
  /** 小写、不含点；`""` 表示"没有后缀"（文案由调用方翻）。 */
  ext: string;
  count: number;
}

/**
 * 由**当前来源/相册的全部条目**算出后缀清单（工具条下拉的唯一数据源）。
 *
 * 用户口径（2026-11-24 / D239）：下拉里出现的后缀必须是**当前所选源或相册里真的有的**——
 * 选中相册 a、而它只有 png 时，下拉里就只有 png；每项后面跟着的是这个后缀的条目数。
 *
 * 排序：**条目数降序**，同数量按后缀名升序——常用的后缀浮到上面，而次序仍然确定
 * （不依赖查询顺序，否则同一份数据两次渲染可能给出不同次序）。无后缀（`""`）恒排最后：
 * 它不是"最常用的后缀"，只是兜底项。
 */
export function extensionFacet(files: readonly { relative_path: string }[]): ExtensionFacet[] {
  const counts = new Map<string, number>();
  for (const file of files) {
    const ext = fileExtension(file.relative_path);
    counts.set(ext, (counts.get(ext) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([ext, count]) => ({ ext, count }))
    .sort((a, b) => {
      if (a.ext === "" || b.ext === "") {
        return a.ext === b.ext ? 0 : a.ext === "" ? 1 : -1;
      }
      if (a.count !== b.count) return b.count - a.count;
      return a.ext.localeCompare(b.ext);
    });
}

/**
 * 按**勾选的后缀**筛条目：**一个都没勾 = 全部**（用户口径「全部不勾选就是显示全部」）。
 *
 * 纯函数、返回新数组：面板在**排序之前**过这一层，于是三种视图与列表共用同一份可见条目
 * （在渲染处过滤会让虚拟化的行/列模型与实际条目错位）。不改查询、不改排序——
 * 筛选与排序同一作用域，都是**前端**的，只代表"已加载的那一份来源"，
 * 后台翻页期间面板照旧用 `loading` 如实提示。
 */
export function filterFilesByExtensions<T extends { relative_path: string }>(
  files: readonly T[],
  selected: readonly string[],
): T[] {
  if (selected.length === 0) return [...files];
  const want = new Set(selected);
  return files.filter((file) => want.has(fileExtension(file.relative_path)));
}

/** 勾选 / 取消一个后缀（返回**新数组**并保持升序，勾选次序因此不影响结果）。 */
export function toggleExtension(selected: readonly string[], ext: string): string[] {
  return selected.includes(ext)
    ? selected.filter((item) => item !== ext)
    : [...selected, ext].sort((a, b) => a.localeCompare(b));
}

/* ── 子树分区（D241，2026-11-24 用户口径；D244 把表述统一为"子树"） ──────────
 *
 * 「面板中加入一条横线，分隔文件和子文件夹，子文件夹在上，文件在下」。
 * 分区要回答两件事，这两件事都必须在纯函数里判定（门禁直接跑真函数断言）：
 *
 * 1. **一个文件属于哪个子文件夹**——只看**第一层**（用户后补口径：「子文件夹只显示
 *    1 层，不进行递归」），更深的层级在点进文件夹之后自然成为新的第一层；
 * 2. **文件区现在该列出哪些**——勾选「显示子树文件」（缺省）时是整棵子树；取消时只剩
 *    **直接**位于当前层级的那些。
 *
 * 计数**含后代**：文件夹卡片上的数字要与「点进去之后看到的条数」一致，而媒体预览的
 * 取数口径是 `dirPrefix`（`<dir>/<rel>` 开头，含更深子目录，见 `crates/hp-repo/src/file_repo.rs`）。
 * 若卡片只数直接文件，点开后会多出一截，用户会以为文件夹"越点越多"。
 */

/** 归一化一条相对路径：统一成 `/`、去掉首尾斜杠（索引里的路径两种分隔符都出现过）。 */
function normalizeRelPath(path: string): string {
  return String(path ?? "")
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

/**
 * 一个文件归属的**第一层**子文件夹（相对 `basePrefix`，即面板当前的 `dirPath`）。
 *
 * 返回 `""` 表示它**直接**位于当前层级（不隶属任何子文件夹），也就是"文件区"里
 * 什么样的条目在「显示子树文件」取消后仍然保留。
 *
 * - `topFolderOf("Raw/a.jpg")` → `"Raw"`；
 * - `topFolderOf("Raw/sub/a.jpg")` → `"Raw"`（**只取第一层**，不递归）；
 * - `topFolderOf("a.jpg")` → `""`；
 * - `topFolderOf("Raw/sub/a.jpg", "Raw")` → `"sub"`（相对当前目录）；
 * - 不在 `basePrefix` 之下的路径（切源途中的陈旧数据）→ `""`：它不隶属任何子文件夹，
 *   因此不会凭空出现在某张卡片里；{@link filesAtTopLevel} 另有判定，不把它当成当前层级。
 */
export function topFolderOf(relativePath: string, basePrefix: string | null = null): string {
  const path = normalizeRelPath(relativePath);
  const base = normalizeRelPath(basePrefix ?? "");
  let rest = path;
  if (base) {
    if (path === base) return "";
    if (!path.startsWith(`${base}/`)) return "";
    rest = path.slice(base.length + 1);
  }
  const slash = rest.indexOf("/");
  return slash <= 0 ? "" : rest.slice(0, slash);
}

/** 子文件夹分区里的一张卡片：文件夹名 + 该文件夹（含后代）的条目数。 */
export interface FolderFacet {
  /** 相对当前层级的**第一层**文件夹名（相册视图里是相册 id，D246）。 */
  folder: string;
  /**
   * 卡片上显示的**名字**（缺省 = `folder`）。
   *
   * 目录视图里文件夹名就是显示名，两者相同；相册视图里 `folder` 是**相册 id**、
   * 显示名是相册名，必须分开传——否则卡片上会出现一串 uuid。
   */
  label?: string;
  /** 该文件夹下的条目数（含更深子目录，与 `dirPrefix` 的取数口径一致）。 */
  count: number;
}

/**
 * 由**当前可见条目**算出第一层子文件夹清单（分区卡片的唯一数据源）。
 *
 * 输入是**已过后缀筛选**的条目：卡片上的数字必须与文件区实际显示的口径一致，
 * 否则"筛了 png、文件夹却还报 171"。
 *
 * 排序与 {@link extensionFacet} 同口径：**条目数降序**、同数按名称升序（数字感知），
 * 次序因此确定——不依赖查询顺序，否则同一份数据两次渲染可能给出不同次序。
 * 根目录（`""`）**不产生卡片**：它不是子文件夹。
 */
export function folderFacet(
  files: readonly { relative_path: string }[],
  basePrefix: string | null = null,
): FolderFacet[] {
  const counts = new Map<string, number>();
  for (const file of files) {
    const folder = topFolderOf(file.relative_path, basePrefix);
    if (!folder) continue;
    counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([folder, count]) => ({ folder, count }))
    .sort((a, b) =>
      a.count !== b.count
        ? b.count - a.count
        : NATURAL_COLLATOR.compare(a.folder, b.folder),
    );
}

/**
 * 拼接一段相对前缀：`joinRelPrefix("Raw", "sub")` → `"Raw/sub"`，空段自动忽略。
 *
 * 与 `topFolderOf` / `parentPrefixOf` 同一套 `/` 归一规则，因此三者可以任意组合：
 * "当前层级 = 子树根 + 面板自己的导航路径"这句话在代码里就是一次 join。
 */
export function joinRelPrefix(base: string | null, rel: string | null): string {
  const b = normalizeRelPath(base ?? "");
  const r = normalizeRelPath(rel ?? "");
  if (!b) return r;
  if (!r) return b;
  return `${b}/${r}`;
}

/** 面板里的一张卡片（目录视图 = 一个文件夹；相册视图 = 一个子相册）。 */
export interface SubtreeCard {
  /** 目录视图是文件夹名；相册视图是相册 id（点击 = 切到那个相册）。 */
  key: string;
  /** 显示名。 */
  label: string;
  /** 卡片上显示的条目数（目录 = 该子树下的条目数；相册 = 该子相册子树下的条目数）。 */
  count: number;
}

/** 相册视图里一棵相册树的最小形状（只取这里用得到的字段）。 */
export interface AlbumTreeNode {
  id: string;
  name: string;
  parent_album_id: string | null;
}

/**
 * 相册视图的子树卡片：**子相册**（而不是路径目录）——这是 D246 的核心口径。
 *
 * 用户口径（2026-11-25）：「相册 a 挂载到 b 作为 b 的子树时，a 和 b 的文件是**平行**的」——
 * 也就是说 b 的子树结构是**相册树**，不是文件路径树。b 自己的文件（`age fx/*.jpg`）与
 * 子相册 `mrito` 的文件（`mrito/*.jpg`）按路径根本不在同一层，用路径求根只会把 b 自己
 * 画成一张卡片（缺陷 0052/0053）；按相册树求卡片，b 下面就是 `mrito` / `鬼针草` 两张卡片。
 *
 * 计数取**该子相册整棵子树**的条目数（与点进去之后看到的条数一致）。
 */
export function albumCardFacets(
  albums: readonly AlbumTreeNode[],
  countsByAlbum: ReadonlyMap<string, number>,
  parentId: string | null,
): SubtreeCard[] {
  const children = new Map<string, AlbumTreeNode[]>();
  for (const album of albums) {
    const parent = album.parent_album_id;
    if (!parent) continue;
    const list = children.get(parent) ?? [];
    list.push(album);
    children.set(parent, list);
  }
  // 子树计数：每个相册自己的条目数 + 全部后代的条目数。
  const subtreeCount = (id: string, guard = 0): number => {
    if (guard > 64) return 0;
    let total = countsByAlbum.get(id) ?? 0;
    for (const child of children.get(id) ?? []) total += subtreeCount(child.id, guard + 1);
    return total;
  };
  if (!parentId) return [];
  return (children.get(parentId) ?? [])
    .map((album) => ({ key: album.id, label: album.name, count: subtreeCount(album.id) }))
    // 与 `folderFacet` 同口径：条目数降序、同数按名字升序（数字感知）——次序确定，
    // 不依赖查询顺序，否则同一份数据两次渲染可能给出不同次序。
    .sort((a, b) =>
      a.count !== b.count
        ? b.count - a.count
        : NATURAL_COLLATOR.compare(a.label, b.label),
    );
}

/**
 * 相册的**根前缀**（D246）：由成员归属推出，而不是由路径共同目录推（D245 的做法）。
 *
 * D245 用"成员相对路径的共同目录"当相册根，是因为相册的成员通常来自同一个目录；但相册
 * 树可以**嵌套**：`age fx` 自己的文件在 `age fx/` 下，而被拖进它里面的 `mrito`、`鬼针草`
 * 的文件分别在各自目录下——三者的共同目录是 `""`，于是根退化成源根，`age fx` 与两张子
 * 相册卡片一起被画出来（缺陷 0053：用户看到的"子树还是显示了 age fx"）。
 *
 * 现在的判据是**归属**：只有"相册自己的成员"参与求根，子相册的成员不参与。于是
 * `age fx` 的根回到 `age fx/`，卡片只剩 `mrito` 与 `鬼针草` 这两张**子相册**——它们与
 * `age fx` 自己的文件是**平行**的两拨，正合用户口径。
 *
 * - `ownPaths` 是归属为**本相册**的成员路径（`album_id === 当前相册`）；
 * - 没有自己的成员时返回 `""`（此时"相册自己"这一层不存在，卡片只列子相册）；
 * - 与 D245 相同的保守取舍：自己的成员跨多个目录时退化为共同目录那一层。
 */
export function albumRootPrefix(ownPaths: readonly string[]): string {
  if (ownPaths.length === 0) return "";
  return commonDirPrefix(ownPaths);
}

/**
 * 一组相对路径的**共同目录前缀**（不含文件名；没有共同目录时是 `""`）。
 *
 * 用途只有一个：相册视图的**子树根**（缺陷 0052）。相册的成员是"某个目录下的文件"，
 * 它们的相对路径必然以那个目录开头——若从源根算起，媒体预览就会把**相册自己**画成
 * 一张子树卡片（点进去看到的东西一模一样，等于点了个空）。把共同目录当作根之后，
 * 卡片才真的是相册内部的下一层。
 *
 * - `["Raw/a.jpg", "Raw/sub/b.jpg"]` → `"Raw"`；
 * - `["Raw/sub/a.jpg"]` → `"Raw/sub"`（只有一项时它的目录就是共同目录）；
 * - `["a.jpg", "Raw/b.jpg"]` → `""`（顶层文件与子目录混装，没有共同目录）；
 * - `[]` → `""`。
 */
export function commonDirPrefix(paths: readonly string[]): string {
  let common: string[] | null = null;
  for (const raw of paths) {
    const path = normalizeRelPath(raw);
    const slash = path.lastIndexOf("/");
    // 顶层文件（没有目录）意味着没有任何"共同目录"可言，整组直接归零。
    if (slash <= 0) return "";
    const segments = path.slice(0, slash).split("/");
    if (common === null) {
      common = segments;
      continue;
    }
    let keep = 0;
    while (keep < common.length && keep < segments.length && common[keep] === segments[keep]) {
      keep += 1;
    }
    common = common.slice(0, keep);
    if (common.length === 0) return "";
  }
  return (common ?? []).join("/");
}

/**
 * 只留**当前层级之下**的条目（含更深的子目录，D244）。
 *
 * 子树分区进入一层之后，文件区应当只剩这棵子树里的东西：源/目录视图的取数本来就带
 * `dirPrefix`（后端已按前缀筛过，这里是恒等的），**相册视图**则是在全量成员上做同一件
 * 事——相册的 `album.members` 不认 `dirPrefix`，只有前端能按 `relative_path` 把它收进
 * 子树。两条路径共用这一个判据，才不会出现"目录里点进去变少、相册里点进去不变"。
 *
 * 前缀为空 = 不筛（返回全部）：根目录没有"之上"可言。
 */
export function filesUnderPrefix<T extends { relative_path: string }>(
  files: readonly T[],
  basePrefix: string | null = null,
): T[] {
  const base = normalizeRelPath(basePrefix ?? "");
  if (!base) return [...files];
  return files.filter((file) =>
    normalizeRelPath(file.relative_path).startsWith(`${base}/`),
  );
}

/**
 * 只留**直接位于当前层级**的条目（「显示子树文件」取消勾选时文件区的输入）。
 *
 * 纯函数、返回新数组：面板据此在**排序之后**过一层，三种视图与列表拿到的仍是
 * 同一份可见条目（在渲染处过滤会让虚拟化的行/列模型与实际条目错位）。
 */
export function filesAtTopLevel<T extends { relative_path: string }>(
  files: readonly T[],
  basePrefix: string | null = null,
): T[] {
  const base = normalizeRelPath(basePrefix ?? "");
  return files.filter((file) => {
    const path = normalizeRelPath(file.relative_path);
    if (base) {
      // 不属于当前层级的一律不列（切源途中的陈旧行不能被当成"当前目录的文件"）。
      if (!path.startsWith(`${base}/`)) return false;
      return !path.slice(base.length + 1).includes("/");
    }
    return !path.includes("/");
  });
}

/**
 * 当前层级的**上一级**（相对路径前缀的父级）。
 *
 * - 已经在根（`null` / `""`）→ `null`：那里没有"上一级"可点，卡片不该出现；
 * - `"Raw"` → `""`：上一级就是根，返回空串**不是** `null`——两者语义不同
 *   （空串 = 根、null = 没有父级），混淆会让用户在根目录看到一个点了不动的卡片；
 * - `"Raw/sub"` → `"Raw"`；反斜杠路径一并归一。
 *
 * 这是"进入子树之后仍能退回去"的唯一判据：面板把它的返回值交给
 * {@link fileAtTopLevel} 同样的导航路径，因此"上一级"与"点文件夹进去"走的是同一套
 * 前缀语义，不会出现"点进去能列出文件、点回来却是一场空"。
 */
export function parentPrefixOf(prefix: string | null): string | null {
  const base = normalizeRelPath(prefix ?? "");
  if (!base) return null;
  const slash = base.lastIndexOf("/");
  return slash <= 0 ? "" : base.slice(0, slash);
}

/**
 * 图片尺寸（px）：面板右上角**滑条**与面板设置 `imageSize` 的共用取值域。
 *
 * 语义随视图变化（见 `MEDIA_VIEW_MODES`）：平铺 / 瀑布流 = **单元格宽度**，
 * 自适应 = **行高**。范围由面板夹紧——设置声明只有 `kind` / `default`（没有 min/max），
 * 与 `imageviewer.filmstripSize` 同一处置。
 */
export const MEDIA_IMAGE_SIZE_MIN = 80;
export const MEDIA_IMAGE_SIZE_MAX = 400;
export const MEDIA_IMAGE_SIZE_FALLBACK = 160;
/** 滑条的步进（只是拖动量化；设置里手输的数字不吸附到步进）。 */
export const MEDIA_IMAGE_SIZE_STEP = 8;

/**
 * 夹紧图片尺寸（非数值 / 非正数回落兜底值；四舍五入到整像素）。
 *
 * 与 `viewerPlacement.clampFilmstripSize` 同款：`numberInput` 允许用户输入 0 或 100000，
 * 任由它把布局压塌或撑爆是**面板的责任**，不是声明的责任。
 */
export function clampImageSize(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return MEDIA_IMAGE_SIZE_FALLBACK;
  return Math.min(MEDIA_IMAGE_SIZE_MAX, Math.max(MEDIA_IMAGE_SIZE_MIN, Math.round(num)));
}

/**
 * 瀑布流列数：按容器宽度与单元格宽度算（**至少 1 列**）。
 *
 * 公式与 CSS `repeat(auto-fill, <单元格宽度>)` 的"最多放几列"完全一致
 * （`n * w + (n - 1) * gap <= 容器宽度`），因此**平铺与瀑布流永远得到相同的列数**
 * ——两者单元格同宽是用户明确要求的（此前一个写死 112px、一个写死 180px，看起来差太多）。
 *
 * 宽度不可用（首帧 `clientWidth` 为 0、面板还没测量）时返回 1，
 * 否则会渲染出 0 列——界面一片空白，看起来像"瀑布流坏了"。
 */
export function masonryColumnCount(
  containerWidth: number,
  cellWidth: number = MEDIA_IMAGE_SIZE_FALLBACK,
  gap: number = MASONRY_GAP,
): number {
  const width = Number.isFinite(containerWidth) ? containerWidth : 0;
  if (width <= 0) return 1;
  const cell = Math.max(1, cellWidth);
  const spacing = Math.max(0, gap);
  return Math.max(1, Math.floor((width + spacing) / (cell + spacing)));
}

/**
 * 把条目按**序号**分配到 `columns` 列（第 `i` 项进第 `i % columns` 列）。
 *
 * 为什么按序号，而不是"塞进当前最矮的那列"：后者要先知道每张图的高度，而缩略图是
 * **解码之后**才知道宽高比的，于是每张图加载完成都要重排列、滚动中元素不断跳位。
 * 按序号分配与高度无关：**从左到右、从上到下的阅读顺序**与排序结果一致，
 * 同一次排序渲染出的布局也是稳定的（只随列数变化）。
 *
 * 返回的数组长度**恒等于 `columns`**（空列保留），这样列宽在条目多少时都不变。
 */
export function distributeColumns<T>(items: readonly T[], columns: number): T[][] {
  const count = Math.max(1, Math.floor(columns) || 1);
  const out: T[][] = Array.from({ length: count }, (): T[] => []);
  items.forEach((item, index) => {
    out[index % count].push(item);
  });
  return out;
}

/** 色彩筛选预设色板（覆盖常见色相与无彩色）。 */
export interface ColorFilterPreset {
  id: string;
  hex: string;
  labelKey:
    | "media.filter.colorRed"
    | "media.filter.colorOrange"
    | "media.filter.colorYellow"
    | "media.filter.colorGreen"
    | "media.filter.colorCyan"
    | "media.filter.colorBlue"
    | "media.filter.colorPurple"
    | "media.filter.colorPink"
    | "media.filter.colorBrown"
    | "media.filter.colorBlack"
    | "media.filter.colorGray"
    | "media.filter.colorWhite";
}

export const COLOR_FILTER_PRESETS: readonly ColorFilterPreset[] = [
  { id: "red", hex: "#d96b6b", labelKey: "media.filter.colorRed" },
  { id: "orange", hex: "#e59866", labelKey: "media.filter.colorOrange" },
  { id: "yellow", hex: "#e8cf72", labelKey: "media.filter.colorYellow" },
  { id: "green", hex: "#6fb57f", labelKey: "media.filter.colorGreen" },
  { id: "cyan", hex: "#5eb8c4", labelKey: "media.filter.colorCyan" },
  { id: "blue", hex: "#6b9bd2", labelKey: "media.filter.colorBlue" },
  { id: "purple", hex: "#9e7bc2", labelKey: "media.filter.colorPurple" },
  { id: "pink", hex: "#dc84a6", labelKey: "media.filter.colorPink" },
  { id: "brown", hex: "#9c7a65", labelKey: "media.filter.colorBrown" },
  { id: "black", hex: "#36383c", labelKey: "media.filter.colorBlack" },
  { id: "gray", hex: "#9aa0a6", labelKey: "media.filter.colorGray" },
  { id: "white", hex: "#eceef0", labelKey: "media.filter.colorWhite" },
] as const;

export function normalizeHexColor(hex: string): string {
  const s = hex.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  return s;
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const norm = normalizeHexColor(hex);
  if (!/^#[0-9a-f]{6}$/.test(norm)) return null;
  return [
    parseInt(norm.slice(1, 3), 16),
    parseInt(norm.slice(3, 5), 16),
    parseInt(norm.slice(5, 7), 16),
  ];
}

function rgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const lr = lin(r);
  const lg = lin(g);
  const lb = lin(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

const OKLAB_CACHE_MAX = 512;
const oklabCache = new Map<string, readonly [number, number, number, number, number] | null>();

function getCachedOklab(hex: string): readonly [number, number, number, number, number] | null {
  const norm = normalizeHexColor(hex);
  const hit = oklabCache.get(norm);
  if (hit !== undefined) return hit;
  const rgb = parseHexRgb(norm);
  let value: readonly [number, number, number, number, number] | null = null;
  if (rgb) {
    const [l, a, b] = rgbToOklab(...rgb);
    const chroma = Math.hypot(a, b);
    const hueDeg = Math.atan2(b, a) * (180 / Math.PI);
    value = [l, a, b, chroma, hueDeg];
  }
  if (oklabCache.size >= OKLAB_CACHE_MAX) {
    const oldest = oklabCache.keys().next().value;
    if (oldest !== undefined) oklabCache.delete(oldest);
  }
  oklabCache.set(norm, value);
  return value;
}

/** 感知色彩匹配（OKLab 色相与明度范围 + 无彩色/有彩色隔离）。 */
export function colorMatchesTarget(paletteHex: string, targetHex: string): boolean {
  const a = getCachedOklab(paletteHex);
  const b = getCachedOklab(targetHex);
  if (!a || !b) return false;
  const [l1, , , chroma1, h1] = a;
  const [l2, , , chroma2, h2] = b;
  // 无彩色目标（黑/灰/白）：只匹配低彩度色值，避免灰阶把彩色图拉进来。
  if (chroma2 < 0.035) {
    return chroma1 < 0.045 && Math.abs(l1 - l2) <= 0.20;
  }
  // 有彩色目标：排除几乎无彩色的纯黑/纯灰/纯白。
  if (chroma1 < 0.032) return false;
  let dh = Math.abs(h1 - h2);
  if (dh > 180) dh = 360 - dh;
  return dh <= 28 && Math.abs(l1 - l2) <= 0.36;
}

/** 仅支持图像与视频按主色调（`colors[0]`）筛选；未选颜色时不过滤。 */
export function fileMatchesColors(
  file: { media_type: string; colors?: readonly string[] },
  selectedColors: readonly string[],
): boolean {
  if (selectedColors.length === 0) return true;
  if (file.media_type !== "image" && file.media_type !== "video") return false;
  const dominant = file.colors?.[0];
  if (!dominant) return false;
  return selectedColors.some((target) => colorMatchesTarget(dominant, target));
}

export function filterFilesByColors<T extends { media_type: string; colors?: readonly string[] }>(
  files: readonly T[],
  selectedColors: readonly string[],
): T[] {
  if (selectedColors.length === 0) return [...files];
  return files.filter((file) => fileMatchesColors(file, selectedColors));
}

export function toggleColorFilter(selected: readonly string[], hex: string): string[] {
  const norm = normalizeHexColor(hex);
  const exists = selected.some((c) => normalizeHexColor(c) === norm);
  return exists
    ? selected.filter((c) => normalizeHexColor(c) !== norm)
    : [...selected, norm];
}