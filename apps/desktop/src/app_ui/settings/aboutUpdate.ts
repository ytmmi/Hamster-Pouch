/**
 * 「关于 → 更新」的纯逻辑（D140）：版本比较与 GitHub 响应解析。
 *
 * 为什么要单独一个文件：这些函数**必须能在没有 Tauri、没有网络的环境里被断言**
 * （版本比较错一位就会把"已是最新"报成"有新版本"，是用户唯一看得见的更新功能）。
 * 组件（`AboutPanel.tsx`）只负责把这里的结果渲染成界面。
 *
 * 数据源：`.github/workflows/release.yml` 发布的 GitHub Release，tag 形如
 * `v<version>`（`v0.1.1-beta`）。**版本号后缀与第四段数字都不参与比较**——
 * 手里只有"数字段的新旧"这一个可靠信号。
 *
 * 为什么忽略第四段（D230）：开发包是四段 `X.Y.Z.A-Alpha`，`A` 是开发迭代号，
 * 线上永远不会有对应产物。拿它去比只会得出"本地 0.1.1.1 比线上 0.1.1 新"这种
 * 无意义的结论。所以只比 `X.Y.Z`：同一个 `X.Y.Z` 的开发包与发布包在更新检查里
 * 等价，`A` 只用于区分本地两次构建。
 */

import type { GitHubRelease } from "../shared/types/app";

/** 版本比较用的数字三段（预发布后缀与 `+build` 元数据不参与比较）。 */
export interface VersionParts {
  major: number;
  minor: number;
  patch: number;
}

/**
 * 更新检查的结论（界面文案各一条）。
 *
 * `unavailable` = 请求成功但**列表里没有任何可用版本**（仓库还没发过 Release、
 * 或 tag 都不像 `x.y.z`）。它与 `latest` 必须分开：把"查不到"说成"您已是最新"
 * 是在替用户做一个我们并不知道的断言。
 */
export type UpdateState = "idle" | "checking" | "latest" | "outdated" | "unavailable" | "error";

/** 检查出来的"有一个更新的版本"。 */
export interface UpdateFound {
  version: string;
  url: string;
}

/**
 * 取版本号的数字三段：`v0.1.1-beta` → `{0,1,1}`、`0.1.1.1-Alpha` → `{0,1,1}`。
 *
 * 容忍前缀 `v`/`V`、容忍后缀（`-Alpha`、`-beta.2`、`+build`）、容忍首尾空白；
 * 只要开头是 `x.y.z` 就算成功。开发包的四段 `x.y.z.a` 也认，但**只取前三段**
 * （第四段是本地开发迭代号，线上没有对应产物，见文件头注释）。
 * **不**接受两段（`0.1`）——那说明 tag 命名跑偏了，宁可不认也不要猜。
 */
export function parseVersion(text: string | null | undefined): VersionParts | null {
  if (typeof text !== "string") return null;
  // 第四段用 (?:\.[0-9]+)? 显式吃掉：不认第四段时 "0.1.1.1-Alpha" 的尾部会留在
  // 正则之外，被当成"后缀"静默忽略，谁也不知道这里到底接不接受四段。写明更好读。
  const match = /^[vV]?(\d+)\.(\d+)\.(\d+)(?:\.[0-9]+)?/.exec(text.trim());
  if (match === null) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  return { major, minor, patch };
}

/**
 * 比较两个版本的数字段：`a < b` 返回负数、相等返回 0、`a > b` 返回正数。
 *
 * 任一侧解析失败按"不可比"返回 0（调用方据此判定为"已是最新"，也就是
 * **失败关闭**：解析不出来时宁可什么都不提示，也不要催用户去下载一个假更新）。
 */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (left === null || right === null) return 0;
  if (left.major !== right.major) return left.major - right.major;
  if (left.minor !== right.minor) return left.minor - right.minor;
  return left.patch - right.patch;
}

/** `candidate` 是否比 `current` 新（数字段严格大于）。 */
export function isNewerVersion(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0;
}

/** 把 GitHub API 的返回体收敛成 `GitHubRelease[]`；形状不符直接返回空表。 */
export function parseReleasesJson(payload: unknown): GitHubRelease[] {
  if (!Array.isArray(payload)) return [];
  const out: GitHubRelease[] = [];
  for (const item of payload) {
    if (typeof item !== "object" || item === null) continue;
    const row = item as Record<string, unknown>;
    const tag = row.tag_name;
    const url = row.html_url;
    if (typeof tag !== "string" || typeof url !== "string") continue;
    out.push({
      tag_name: tag,
      html_url: url,
      name: typeof row.name === "string" ? row.name : null,
      draft: row.draft === true,
      prerelease: row.prerelease === true,
      published_at: typeof row.published_at === "string" ? row.published_at : null,
    });
  }
  return out;
}

/**
 * 从 Release 列表里挑出**版本号最大**的一条。
 *
 * 规则：
 * - 跳过 `draft`（草稿只有维护者看得见，用户点不开）；
 * - 跳过 tag 解析不出 `x.y.z` 的（比如手打的 `nightly`）；
 * - `prerelease` **不跳过**：本项目当前所有产物都带 `-Alpha`，跳过就等于
 *   永远检查不到更新；
 * - 版本号相同则取发布时间更晚的那条（重新发布同一版本的情形）。
 */
export function pickLatestRelease(releases: readonly GitHubRelease[]): GitHubRelease | null {
  let best: GitHubRelease | null = null;
  let bestParts: VersionParts | null = null;
  for (const release of releases) {
    if (release.draft === true) continue;
    const parts = parseVersion(release.tag_name);
    if (parts === null) continue;
    if (best === null || bestParts === null) {
      best = release;
      bestParts = parts;
      continue;
    }
    const cmp =
      parts.major !== bestParts.major
        ? parts.major - bestParts.major
        : parts.minor !== bestParts.minor
          ? parts.minor - bestParts.minor
          : parts.patch - bestParts.patch;
    if (cmp > 0) {
      best = release;
      bestParts = parts;
      continue;
    }
    if (cmp === 0) {
      const prev = best.published_at ?? "";
      const next = release.published_at ?? "";
      if (next > prev) best = release;
    }
  }
  return best;
}

/**
 * 判定更新结论：把「当前版本」与 Release 列表压成一个可直接渲染的结果。
 *
 * 三态而不是布尔：
 * - `outdated`：有比当前版本更高的 tag，`newer` 带版本号与 Release 页地址；
 * - `latest`：**确认**列表里有版本号、且没有比当前更高的（含"当前版本自己"）；
 * - `unavailable`：列表为空，或所有 tag 都不像 `x.y.z`。此时既不能说"已是最新"
 *   （我们没查到任何版本），也不能说"有新版"。
 */
export function evaluateUpdate(
  currentVersion: string,
  releases: readonly GitHubRelease[],
): { state: "latest" | "outdated" | "unavailable"; newer: UpdateFound | null; checked: number } {
  // 自己的版本号都解析不出来时，「有没有更新」无从谈起：同样是"无法确认"，
  // 不能因为 `compareVersions` 的失败关闭口径（返回 0）就落到 "latest"。
  if (parseVersion(currentVersion) === null) {
    return { state: "unavailable", newer: null, checked: releases.length };
  }
  const latest = pickLatestRelease(releases);
  if (latest === null) {
    return { state: "unavailable", newer: null, checked: releases.length };
  }
  const version = latest.tag_name.replace(/^[vV]/, "");
  if (!isNewerVersion(version, currentVersion)) {
    return { state: "latest", newer: null, checked: releases.length };
  }
  return { state: "outdated", newer: { version, url: latest.html_url }, checked: releases.length };
}


// ───────────────────────── D152 / RFC 0012 决策 11、12 ─────────────────────────
//
// 上面这些函数里，**只有版本比较那一组继续使用**（决策 12：parseVersion /
// compareVersions / isNewerVersion 保留——它们是纯函数、可离线断言）。
// 而 `parseReleasesJson` / `pickLatestRelease` / `evaluateUpdate` / `checkForUpdate` /
// `RELEASES_API_URL` 已被下面的命令式路径取代：
//
// 为什么必须退役：**前端不得提供 URL 与哈希**（决策 5）。自更新要写盘、要替换正在
// 运行的 exe、要校验 sha256，这些在纯前端做不到；而一旦把「从 100 个 release 里挑最大」
// 留在前端，判定权威就分裂成了两处。现在权威在 Rust（`updater::decide`），
// 前端只负责**表达意图**。
//
// 代价（如实记）：D140 那段「离线断言能从列表里挑出最大版本」的覆盖随之消失。
// 补偿是 Rust 侧 6 条单测 + `check:manifest` 的版本一致性断言。

/**
 * 关于页的**运行时状态机**（决策 11）：
 *
 * ```
 * idle → checking → (latest | outdated | full-package-required | error)
 * outdated 下：idle → downloading(p) → ready → applying
 * ```
 *
 * 注意 `idle` 与 `error` 都是**初值**：`idle` = 本次打开还没查过；
 * `error` = 查过且失败了。两者绝不可合并——把「查不到」显示成「已是最新」
 * 是在替用户做一个我们并不知道的断言。
 */
export type UpdatePhase =
  | "idle"
  | "checking"
  | "latest"
  | "outdated"
  | "full-package-required"
  | "downloading"
  | "ready"
  | "applying"
  | "error";

/** 下载进度（来自 `update.progress` 事件）。`total === 0` 表示总数未知。 */
export interface UpdateDownloadProgress {
  received: number;
  total: number;
  phase: string;
}

/**
 * 后端 `state` 字符串 → 界面阶段。
 *
 * 未知取值一律落 `error` 而不是 `latest`：后端将来加了新状态而前端没跟上时，
 * 宁可显示「检查失败」，也不能凭空断言"你已是最新"。
 */
export function phaseFromStatus(state: string): UpdatePhase {
  switch (state) {
    case "latest":
      return "latest";
    case "outdated":
      return "outdated";
    case "full-package-required":
      return "full-package-required";
    case "ready":
      return "ready";
    default:
      return "error";
  }
}

/** 进度百分比（0–100）；总数未知时返回 `null`（界面画不定进度条）。 */
export function downloadPercent(progress: UpdateDownloadProgress | null): number | null {
  if (progress === null || progress.total <= 0) return null;
  const pct = (progress.received / progress.total) * 100;
  return Math.max(0, Math.min(100, pct));
}

/**
 * 回滚按钮是否可用。
 *
 * **`migrations: true` 时永远不可用**：该版本升级过数据库，旧 exe 读不了新库（D139），
 * 回滚过去只会得到一个打不开的程序。这条必须在界面上说清，而不是让用户点完才失败。
 */
export function canRollback(status: { migrations: boolean; state: string } | null): boolean {
  if (status === null) return false;
  if (status.migrations) return false;
  return status.state === "ready" || status.state === "latest";
}

/**
 * 主按钮该显示什么（决策 11 的按钮语义）。
 *
 * - `outdated` → 「下载更新」；
 * - `ready` → 「重启并更新」；
 * - `full-package-required` → 「去 GitHub 更新」（**不下载 exe**）；
 * - 其余 → 只留「检查更新」。
 */
export type PrimaryAction = "none" | "download" | "apply" | "open-release";

export function primaryAction(phase: UpdatePhase): PrimaryAction {
  switch (phase) {
    case "outdated":
      return "download";
    case "ready":
      return "apply";
    case "full-package-required":
      return "open-release";
    default:
      return "none";
  }
}

/** @deprecated D152 起不再使用（决策 12 退役）。保留导出只为让旧调用点编译期可见。 */
export const RELEASES_API_URL =
  "https://api.github.com/repos/ytmmi/Hamster-Pouch/releases?per_page=100";

/** 更新检查的超时（毫秒）：网络不通时不能让「检查更新」按钮一直转。 */
const FETCH_TIMEOUT_MS = 10_000;

/**
 * 拉取 Release 列表并判定是否有更新。
 *
 * 失败（离线 / 被墙 / 限流）抛 `Error`，由界面渲染成"检查失败"，**不**静默
 * 当成"已是最新"——那样用户会以为自己在最新版上。
 */
export async function checkForUpdate(
  currentVersion: string,
  signal?: AbortSignal,
): Promise<{ state: "latest" | "outdated" | "unavailable"; newer: UpdateFound | null; checked: number }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort);
  try {
    const response = await fetch(RELEASES_API_URL, {
      headers: { Accept: "application/vnd.github+json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`GitHub 返回 ${response.status}`);
    }
    const payload: unknown = await response.json();
    return evaluateUpdate(currentVersion, parseReleasesJson(payload));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}
