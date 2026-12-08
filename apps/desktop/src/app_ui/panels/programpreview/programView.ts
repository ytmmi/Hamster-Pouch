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

/** 程序预览的排序键（与 `panels.ts` 的 `programpreview.sortKey` 候选逐项对齐）。 */
export const PROGRAM_SORT_KEYS = ["name", "lastLaunched", "runTime", "launchCount"] as const;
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
export function sortPrograms<T extends ProgramSortable>(
  items: readonly T[],
  key: ProgramSortKey,
  dir: ProgramSortDir,
): T[] {
  const sign = dir === "desc" ? -1 : 1;
  const byName = (a: T, b: T) =>
    a.name.localeCompare(b.name, "zh") || a.file_id.localeCompare(b.file_id);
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
export function orPlaceholder(value: string | null | undefined): string {
  const trimmed = (value ?? "").trim();
  return trimmed.length > 0 ? trimmed : PROGRAM_PLACEHOLDER;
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
