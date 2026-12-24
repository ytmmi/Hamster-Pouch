/**
 * 漫画阅读器纯逻辑助手（零 React / Tauri 依赖，可由 `node --test` 直接驱动）。
 */

export type MangaLayoutMode = "single" | "double" | "strip";
export type MangaDirection = "rtl" | "ltr";
export type MangaFitMode = "contain" | "width" | "height" | "original";
export type MangaCanvasBg = "theme" | "dark" | "black";
export type MangaStageClickAction = "close-rails" | "prev" | "next" | "toggle-hud";

export const MIN_MANGA_ZOOM = 0.25;
export const MAX_MANGA_ZOOM = 4.0;

/**
 * 解析舞台三区点击动作：
 * - 若侧栏已展开：点击任意非交互区先关闭侧栏；
 * - 条漫模式：点击切换 HUD 显隐；
 * - 单页/双页模式：左 30% / 右 30% 按 RTL/LTR 翻页，中间 40% 切换 HUD。
 */
export function resolveMangaStageClick(
  clickRatioX: number,
  mode: MangaLayoutMode,
  direction: MangaDirection,
  railsOpen: boolean,
): MangaStageClickAction {
  if (railsOpen) return "close-rails";
  if (mode === "strip") return "toggle-hud";
  if (clickRatioX < 0.3) return direction === "rtl" ? "next" : "prev";
  if (clickRatioX > 0.7) return direction === "rtl" ? "prev" : "next";
  return "toggle-hud";
}

/** 夹紧页码到 `[0, Math.max(0, total - 1)]`。 */
export function clampMangaPage(index: number, total: number): number {
  if (total <= 0) return 0;
  return Math.max(0, Math.min(total - 1, Math.trunc(index)));
}

/** 夹紧缩放倍率。 */
export function clampMangaZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.max(MIN_MANGA_ZOOM, Math.min(MAX_MANGA_ZOOM, zoom));
}

/** 计算当前跨页要显示的页码数组（支持单页 / 双页）。 */
export function visiblePageIndices(
  current: number,
  total: number,
  mode: MangaLayoutMode,
): number[] {
  if (total <= 0) return [];
  const safe = clampMangaPage(current, total);
  if (mode !== "double" || safe + 1 >= total) {
    return [safe];
  }
  return [safe, safe + 1];
}

/** 翻页步长（单页/条漫 1 页，双页 2 页）。 */
export function stepMangaPage(
  current: number,
  total: number,
  mode: MangaLayoutMode,
  delta: -1 | 1,
): number {
  const step = mode === "double" ? 2 : 1;
  return clampMangaPage(current + delta * step, total);
}

/** 计算阅读进度（0.0 ~ 1.0）。 */
export function mangaProgress(current: number, total: number): number {
  if (total <= 1) return total === 1 ? 1 : 0;
  return Math.max(0, Math.min(1, (clampMangaPage(current, total) + 1) / total));
}
