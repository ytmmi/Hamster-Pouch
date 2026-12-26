/**
 * 程序预览 / 程序档案的**纯逻辑**（零依赖：不 import React、不 import Tauri）。
 *
 * 为什么单列：门禁（`tools/panels/program-preview.mjs` / `program-profile.mjs`）
 * 直接 `import` 这个模块跑断言，不经 React 渲染。任何一次"把判据写进组件"的改动
 * 都会让门禁无法覆盖它——而这类判据恰恰是最容易漂移的部分（取值域、排序、夹紧）。
 *
 * 与图书预览 `bookPreviewView.ts` / 媒体预览 `mediaPreviewView.ts` 同一种形状。
 */

// ============================== 面板设置取值域 ==============================

/** 程序预览的视图模式（与 `panels.ts` 的 `programpreview.view` 候选**逐项对齐**）。 */
export const PROGRAM_VIEW_MODES = ["tile", "adaptive"] as const;
export type ProgramViewMode = (typeof PROGRAM_VIEW_MODES)[number];
export const DEFAULT_PROGRAM_VIEW: ProgramViewMode = "adaptive";

/** 图标的允许范围（像素）。声明层没有 min/max，范围由面板夹紧。 */
export const ICON_SIZE_MIN = 48;
export const ICON_SIZE_MAX = 256;
export const ICON_SIZE_FALLBACK = 128;

/**
 * 夹紧图标边长。
 *
 * `0` / 负数 / `NaN` 一律回落**缺省值**而不是夹到 `MIN`：一个"没设过"的值不该被
 * 悄悄解释成"最小的那个"——那是把"未知"渲染成"确定的小图标"。
 */
export function clampIconSize(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return ICON_SIZE_FALLBACK;
  return Math.min(ICON_SIZE_MAX, Math.max(ICON_SIZE_MIN, Math.round(n)));
}

/** 归一视图模式（非法值回落缺省，与 `normalizeMusicStyle` 同口径）。 */
export function normalizeProgramView(raw: unknown): ProgramViewMode {
  return typeof raw === "string" && (PROGRAM_VIEW_MODES as readonly string[]).includes(raw)
    ? (raw as ProgramViewMode)
    : DEFAULT_PROGRAM_VIEW;
}

/**
 * 程序预览的排序键（与 `panels.ts` 的 `programpreview.sortKey` 候选逐项对齐）。
 *
 * `size` 是 D266 新增的第五个键：程序行在 `files` 里是**目录自身**的一行，
 * `size` 是**目录项自身的字节数**（非递归——递归求和要把 GB 级目录读一遍，
 * 规划 §3.2 ⑦ 明令不做）。因此它排出来的是"目录项本身多大"，
 * **不是**"这个游戏占了多少磁盘"：后者在 NTFS 上恒为 0 或一个极小的值，
 * 排在末尾才是诚实的表现（数值来自 `files.size`，口径见 §5.1）。
 */
export const PROGRAM_SORT_KEYS = [
  "name",
  "lastLaunched",
  "runTime",
  "launchCount",
  "size",
] as const;
export type ProgramSortKey = (typeof PROGRAM_SORT_KEYS)[number];
export const DEFAULT_PROGRAM_SORT_KEY: ProgramSortKey = "name";

/** 排序方向（与 `panels.ts` 的 `programpreview.sortDir` 候选逐项对齐）。 */
export const PROGRAM_SORT_DIRS = ["asc", "desc"] as const;
export type ProgramSortDir = (typeof PROGRAM_SORT_DIRS)[number];
export const DEFAULT_PROGRAM_SORT_DIR: ProgramSortDir = "asc";

export function normalizeSortKey(raw: unknown): ProgramSortKey {
  return typeof raw === "string" && (PROGRAM_SORT_KEYS as readonly string[]).includes(raw)
    ? (raw as ProgramSortKey)
    : DEFAULT_PROGRAM_SORT_KEY;
}

export function normalizeSortDir(raw: unknown): ProgramSortDir {
  return raw === "desc" ? "desc" : "asc";
}

// ============================== 列表排序 ==============================

/**
 * 排序所需的最小字段集（`ProgramItem` 的子集；便于门禁构造夹具）。
 *
 * 字段名与生成类型一致（snake_case，见 `programTypes.ts` 的头注释）——
 * **不要**在这里改成 camelCase：那会让本模块与 `ProgramRowItem` 对不上，
 * 而对接点是编译期检查的，改名就要在调用处再转一遍。
 */
export interface ProgramSortable {
  file_id: string;
  name: string;
  last_launched_at: string | null;
  total_run_seconds: number;
  launch_count: number;
  /**
   * 目录项自身的字节数（`files.size`，**非递归**）。
   *
   * 加进排序形状是 D266 的连带项：排序键 `size` 若要能排，字段就必须在形状里
   * ——否则那个键只能排出一个"全都相等"的结果（稳定排序会把它排成名称序，
   * 看起来"这个键没生效"）。
   */
  size: number;
}

/** 按名称或相对路径关键词筛选（纯函数，不区分大小写）。 */
export function searchPrograms<T extends { name: string; dir_relative_path: string }>(
  items: readonly T[],
  query: string,
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  return items.filter(
    (item) =>
      item.name.toLowerCase().includes(q) ||
      item.dir_relative_path.toLowerCase().includes(q),
  );
}

/**
 * 按设置排序（**纯函数、稳定**）。
 *
 * 三条口径：
 * 1. **同值时按 `name` 兜底**，再同值按 `fileId` —— 不稳定的排序会让网格每次刷新
 *    抖动（用户看到"明明没动，位置却变了"）。
 * 2. `lastLaunchedAt` 为 `null`（从未启动）**恒排在末尾**，不参与方向翻转：
 *    "从未启动"不是一个"很小的时间"，把它当 0 会让降序时一堆没启动过的程序霸占
 *    顶部——那不是用户想看的"最近启动"。
 * 3. 名称排序用 `localeCompare` 的 `zh` 排序（本项目的界面语言就是中文为主）：
 *    直接比 UTF-16 码元会让中日文按码点乱序。
 */
const ZH_COLLATOR = new Intl.Collator("zh");

export function sortPrograms<T extends ProgramSortable>(
  items: readonly T[],
  key: ProgramSortKey,
  dir: ProgramSortDir,
): T[] {
  const sign = dir === "desc" ? -1 : 1;
  const byName = (a: T, b: T) =>
    ZH_COLLATOR.compare(a.name, b.name) || a.file_id.localeCompare(b.file_id);
  const out = [...items];
  out.sort((a, b) => {
    switch (key) {
      case "name":
        return sign * byName(a, b);
      case "lastLaunched": {
        // `null` 恒在末尾（不参与方向翻转）。
        const aLast = a.last_launched_at;
        const bLast = b.last_launched_at;
        if (aLast === null && bLast === null) return byName(a, b);
        if (aLast === null) return 1;
        if (bLast === null) return -1;
        const cmp = aLast.localeCompare(bLast);
        return cmp === 0 ? byName(a, b) : sign * cmp;
      }
      case "runTime":
        return a.total_run_seconds === b.total_run_seconds
          ? byName(a, b)
          : sign * (a.total_run_seconds - b.total_run_seconds);
      case "launchCount":
        return a.launch_count === b.launch_count
          ? byName(a, b)
          : sign * (a.launch_count - b.launch_count);
      case "size":
        // 目录项自身的字节数（非递归）：同值时仍按 name 兜底，网格不抖。
        return a.size === b.size ? byName(a, b) : sign * (a.size - b.size);
      default:
        return byName(a, b);
    }
  });
  return out;
}

// ============================== 名称 / 版本 / 时长的显示口径 ==============================

/** 全应用统一的**缺值占位符**（与 `repoDisplay.ts` / 程序档案的 `—` 同一约定）。 */
export const PROGRAM_PLACEHOLDER = "—";

/**
 * 缺值 → `—`（**不省略该行**）。
 *
 * 用户口径（R7 + 元数据面板同款）：七块内容各有一条缺值路径，缺值渲染 `—` 而不是
 * 把整块藏起来——藏起来会让"没填"与"面板坏了"外观一致。
 */
export function orPlaceholder(
  value: string | null | undefined,
  fallback: string = PROGRAM_PLACEHOLDER,
): string {
  const trimmed = (value ?? "").trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

/**
 * 秒数 → 人读的时长（`3.5 小时` / `12 分钟` / `8 秒`）。
 *
 * `null` 返回 `—`（**不是** `0 秒`）：未结算的会话与"真的跑了 0 秒"是两件事。
 * `estimated` 为真时前缀 `≈`（裁决 6：估值与实测必须在界面上分得清）。
 */
export function formatRunDuration(
  seconds: number | null | undefined,
  estimated = false,
): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) {
    return PROGRAM_PLACEHOLDER;
  }
  const s = Math.max(0, Math.floor(seconds));
  let text: string;
  if (s >= 3600) {
    // 一位小数：`3.5 小时`。四舍五入到 0.1 小时 = 6 分钟粒度，对"累计时长"够用。
    text = `${(s / 3600).toFixed(1)} 小时`;
  } else if (s >= 60) {
    text = `${Math.floor(s / 60)} 分钟`;
  } else {
    text = `${s} 秒`;
  }
  return estimated ? `≈${text}` : text;
}

/**
 * 统计行的三段文案（R7 的第 7 块内容）。
 *
 * 缺值各自 `—`，**互不连坐**：启动过 3 次但一次都没跑完（应用被强杀）时，
 * "启动 3 次 · 累计 ≈0 秒"才是事实，不能因为时长缺就整行不显示。
 */
export function runStatsParts(stats: {
  launchCount: number;
  totalRunSeconds: number;
  estimatedRunSeconds: number;
  lastLaunchedAt: string | null;
}): { launches: string; duration: string; last: string; estimated: boolean } {
  const estimated = stats.estimatedRunSeconds > 0;
  return {
    launches: String(stats.launchCount),
    duration: formatRunDuration(stats.totalRunSeconds, estimated),
    last: orPlaceholder(stats.lastLaunchedAt),
    estimated,
  };
}

// ============================== 磁贴列数 ==============================

/**
 * 自适应视图的列数：给定容器宽度、图标边长与间距，算能放下几列（至少 1）。
 *
 * 与媒体预览的 `masonryColumnCount` 同一套算法（**复用它的口径而不是另写一份**：
 * 门禁断言两处的"至少 1 列 / 不超容器"行为一致）。
 */
export function programColumnCount(
  containerWidth: number,
  iconSize: number,
  gap = 12,
  padding = 12,
): number {
  const usable = Math.max(0, containerWidth - padding * 2);
  const cell = Math.max(1, clampIconSize(iconSize)) + gap;
  return Math.max(1, Math.floor((usable + gap) / cell));
}

// ============================== 候选与登记的视图模型 ==============================

/** 候选行在面板里的勾选状态（`dirRelativePath` → 选中）。 */
export type CandidateSelection = Readonly<Record<string, boolean>>;

/** 把候选列表切成"勾选了几项"（底部按钮的可点判据）。 */
export function selectedCandidates<T extends { dirRelativePath: string }>(
  candidates: readonly T[],
  selection: CandidateSelection,
): T[] {
  return candidates.filter((c) => selection[c.dirRelativePath] === true);
}

/**
 * 一条候选的"证据摘要"（面板上那一行小字）。
 *
 * 空数组（无引擎指纹、但有 exe）时回落到"发现 N 个可执行文件"——**不显示空白**，
 * 否则用户看到一行什么都没有的候选，不知道为什么要登记它。
 */
export function evidenceSummary(evidence: readonly string[], exeCount: number): string {
  if (evidence.length > 0) return evidence.join(" · ");
  return exeCount > 0 ? `${exeCount} 个可执行文件` : PROGRAM_PLACEHOLDER;
}

/**
 * 主 exe 的**建议值**：候选列表的第一项（后端已按"像启动器 + 体积"排过序）。
 *
 * 返回 `undefined` = 这个目录里没有非黑名单的 exe（仍可登记，只是"未设置启动文件"）。
 */
export function suggestedExe(candidates: readonly { path: string }[]): string | undefined {
  return candidates[0]?.path;
}

/**
 * 程序根目录的**最后一段**（用于"添加程序"列表里认人）。
 *
 * 与后端 `program_display_name` 的回落口径一致：路径末段、去首尾空白。
 */
export function dirTail(relativePath: string): string {
  const tail = relativePath.split("/").filter(Boolean).pop() ?? relativePath;
  return tail.trim().length > 0 ? tail.trim() : PROGRAM_PLACEHOLDER;
}

// ============================== 工具条的「只显示」筛选（D266 阶段 2 / P6） ==============================

/**
 * 「只显示」的取值域（工具条下拉）。
 *
 * - `all`：全部（缺省）；
 * - `game` / `tool`：按**标记**筛（`program ⊃ {game, tool}`，D262 裁决 5 的连带项）；
 * - `noExe`：**未设置启动文件**的那些（用户"想点却点不动"的一类，是真正需要处理的一堆）。
 */
export const PROGRAM_FILTERS = ["all", "game", "tool", "noExe"] as const;
export type ProgramFilter = (typeof PROGRAM_FILTERS)[number];

export const DEFAULT_PROGRAM_FILTER: ProgramFilter = "all";

/** 归一筛选（非法值回落 `all`，与 `normalizeProgramView` 同口径）。 */
export function normalizeProgramFilter(raw: unknown): ProgramFilter {
  return typeof raw === "string" && (PROGRAM_FILTERS as readonly string[]).includes(raw)
    ? (raw as ProgramFilter)
    : DEFAULT_PROGRAM_FILTER;
}

/**
 * 这一条程序是否**通过筛选**（纯前端过滤）。
 *
 * ## 为什么筛标记而不是筛"类目类型"
 *
 * 程序预览的类目域只有 `unlimited` / `empty` 两端（D262 裁决 7：不新增类目类型），
 * 因此"游戏 / 工具"这两个细分**只能**由标记表达（`program ⊃ {game, tool}`）。
 * 工具条这一项读的就是那同一份标记——不是另立一套"程序类别"概念。
 *
 * ## `game` / `tool` 可以同时成立
 *
 * 两者都是标记（可多值、与类目正交，D102 的 `manga` 例子同款），一个程序
 * 既可 `game` 又可 `tool`。因此这里用 `includes` 而不是"三选一的分类"——
 * 两个筛选各自都能把它筛出来，这不是缺陷。
 *
 * ## `noExe` 的判据是**空值**，不是空串
 *
 * `exe_relative_path` 为 `null` 才是"未设置"；空串在库口径里不该出现，
 * 但历史行若写了几个空格，也应当按"未设置"处理（与 `program_display_name`
 * 对纯空白的处置同一条口径）。
 */
export function matchesProgramFilter(
  row: { marks: readonly string[]; exe_relative_path: string | null },
  filter: ProgramFilter,
): boolean {
  switch (filter) {
    case "all":
      return true;
    case "game":
      return row.marks.includes("game");
    case "tool":
      return row.marks.includes("tool");
    case "noExe":
      return (row.exe_relative_path ?? "").trim().length === 0;
    default:
      return true;
  }
}

/** 按筛选过滤（保持传入顺序）。 */
export function filterPrograms<T extends { marks: readonly string[]; exe_relative_path: string | null }>(
  rows: readonly T[],
  filter: ProgramFilter,
): T[] {
  return rows.filter((row) => matchesProgramFilter(row, filter));
}

// ============================== 候选探测的范围 ==============================

/**
 * 候选探测的**范围档位**（抽屉里的下拉框）。
 *
 * ## 为什么默认不是"整个仓库"
 *
 * 旧实现每次打开抽屉都做一次**全仓库、全深度**的走查：大游戏库上那是
 * 几十秒起步的静默冻结（而且**同步跑在 UI 线程**上）。
 *
 * 新口径是**默认只看当前上下文**：用户在源面板点着哪个源 / 哪个目录，
 * 「添加程序」就先看那一段——那正是用户此刻关心的范围。要看全库是**显式动作**。
 *
 * 取值域与实现**逐项对齐**（门禁 `tools/panels/program-preview.mjs` 对账）。
 */
export const CANDIDATE_SCOPES = ["dir", "source", "repo"] as const;
export type CandidateScope = (typeof CANDIDATE_SCOPES)[number];

/**
 * 默认档位：**当前目录**。
 *
 * 为什么不是"当前源"：目录更窄，而"当前源"已经包含了目录那一段。
 * 两者都没有上下文时（`scope` 解析不出东西）回落"当前源"，
 * 再不行才是"整个仓库"——**整库永远是兜底，不是默认**。
 */
export const DEFAULT_CANDIDATE_SCOPE: CandidateScope = "dir";

/** 归一档位（非法值回落缺省，与 `normalizeProgramView` 同口径）。 */
export function normalizeCandidateScope(raw: unknown): CandidateScope {
  return typeof raw === "string" && (CANDIDATE_SCOPES as readonly string[]).includes(raw)
    ? (raw as CandidateScope)
    : DEFAULT_CANDIDATE_SCOPE;
}

/** 一次探测的**范围参数**（与后端 `ProgramCandidatesArgs` 同形）。 */
export interface CandidateScopeArgs {
  /** 只探这个源；`null` = 全部已挂载源。 */
  sourceId: string | null;
  /** 只探这棵子树（相对源根）；`null` = 源根。 */
  dirPrefix: string | null;
}

/**
 * 由「当前上下文」与「档位」算出**这一轮探测的范围**。
 *
 * 三条档位的语义：
 *
 * - `"dir"`：**当前目录**——`sourceId` + `dirPrefix` 都给。目录最窄，
 *   而且它一定是"用户正在看的那个目录"，正是此刻最相关的一段。
 * - `"source"`：**当前源**——只给 `sourceId`，`dirPrefix` 为 `null`（整个源）。
 * - `"repo"`：**整个仓库**——两个都 `null`（后端探全部已挂载源）。
 *
 * ## 降级口径：缺什么就退一档，**不退到"整库"**
 *
 * 没有当前目录（`dirPath` 为 `null`）时，`"dir"` 退成 `"source"`；
 * 连当前源都没有时，`"source"` 退成 `"repo"`——因为**没有范围就是没有范围**，
 * 此时"整库"是用户显式或被动的唯一选择，而"被动"的那一层已经退无可退。
 *
 * 反过来：**有范围时不许偷偷放宽**。用户点了"当前目录"，后端就只探那一段
 * （放宽会让"扫过了就没有了"的错觉）。
 */
export function candidateScopeArgs(
  scope: CandidateScope,
  context: { sourceId: string | null; dirPath: string | null },
): CandidateScopeArgs {
  const sourceId = context.sourceId?.trim() || null;
  const dirPath = context.dirPath?.trim() || null;
  switch (scope) {
    case "dir":
      // 当前目录需要**源 + 目录**两样都在；缺一就退成"当前源"。
      if (sourceId && dirPath) {
        return { sourceId, dirPrefix: dirPath };
      }
      if (sourceId) {
        return { sourceId, dirPrefix: null };
      }
      return { sourceId: null, dirPrefix: null };
    case "source":
      if (sourceId) {
        return { sourceId, dirPrefix: null };
      }
      return { sourceId: null, dirPrefix: null };
    case "repo":
    default:
      return { sourceId: null, dirPrefix: null };
  }
}

/**
 * 档位在当前上下文下**是否可用**（不可用的档位不该出现在下拉框里）。
 *
 * - `"dir"`：要**同时**有当前源与当前目录；
 * - `"source"`：要有当前源；
 * - `"repo"`：永远可用（那是兜底）。
 *
 * 门禁按**行为**断言这一条：下拉框里不该出现一个点下去必然退化成别的档位的选项。
 */
export function isCandidateScopeAvailable(
  scope: CandidateScope,
  context: { sourceId: string | null; dirPath: string | null },
): boolean {
  const sourceId = context.sourceId?.trim() || null;
  const dirPath = context.dirPath?.trim() || null;
  switch (scope) {
    case "dir":
      return sourceId !== null && dirPath !== null;
    case "source":
      return sourceId !== null;
    case "repo":
      return true;
    default:
      return false;
  }
}

/**
 * **程序根是怎么判出来的** → 稳定字面量（后端 `ProgramRootKind::as_str`）。
 *
 * 取值域是**闭集**（`fingerprint` / `direct` / `wrapped`）：
 *
 * - `fingerprint`：**含 exe 的那一层自带引擎指纹** ⇒ 指纹自带边界，就是程序根；
 * - `direct`：**含 exe 的那一层就是程序根**（父目录是"一堆程序"的集合）；
 * - `wrapped`：**程序根是父目录**，含 exe 的那一层是"引擎层"。
 *
 * 未知取值回落到 `direct`——那是最"中性"的一档（不说谎，也不夸大）。
 */
export type CandidateRootKind = "fingerprint" | "direct" | "wrapped";

export const CANDIDATE_ROOT_KINDS: readonly CandidateRootKind[] = [
  "fingerprint",
  "direct",
  "wrapped",
];

/** 归一 `rootKind`（未知 / 缺失 → `direct`）。 */
export function normalizeRootKind(raw: unknown): CandidateRootKind {
  return typeof raw === "string" && (CANDIDATE_ROOT_KINDS as readonly string[]).includes(raw)
    ? (raw as CandidateRootKind)
    : "direct";
}
