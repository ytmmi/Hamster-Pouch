/**
 * 媒体播放器底部进度条的纯逻辑助手（无 React / Tauri 依赖）。
 *
 * 集中在 `panels/shared/`，避免 `duration` 判据、定位夹紧与按键过滤散落在事件回调里，
 * 也能被 `node --test` 直接断言。
 */

/** 把 `<video>/<audio>` 的 `duration`（秒）转成正整数毫秒；未知 / 非有限 / 非正返回 `null`。 */
export function readMediaDurationMs(durationSeconds: number): number | null {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return null;
  }
  return Math.round(durationSeconds * 1000);
}

/**
 * 判断重新加载 / 预载 `nextUrl` 时是否应把已知时长重置为 0。
 *
 * 同一 URL 且元素已挂载时浏览器**不会**重新派发 `loadedmetadata`：此时清零会让
 * `seekable` 永久落成 `false`，底部独立进度条随之变成禁用态（无法拖动）。
 */
export function shouldResetDurationForUrl(
  nextUrl: string,
  currentUrl: string | null,
  hasElement: boolean,
): boolean {
  return !(hasElement && currentUrl !== null && nextUrl === currentUrl);
}

/** 把目标位置（毫秒）夹紧到 `[0, durationSeconds]`（秒）。时长不可用时返回 `null`。 */
export function clampSeekSeconds(targetMs: number, durationSeconds: number): number | null {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return null;
  }
  if (!Number.isFinite(targetMs)) {
    return 0;
  }
  return Math.max(0, Math.min(targetMs / 1000, durationSeconds));
}

const SEEK_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

/** 判断按键是否会改变原生 `<input type="range">` 的位置（排除 `Tab` / `Shift` 等导航键）。 */
export function isSeekKey(key: string): boolean {
  return SEEK_KEYS.has(key);
}

/** 构造本地 HTTP fMP4 转封装流 URL（含可选的负向音画偏移、反交错与硬解策略）。 */
export function buildRemuxUrl(
  template: string,
  audioIndex: number,
  startSec: number,
  mode: "copy" | "transcode",
  audioOffsetSec = 0,
  deint: "0" | "1" | "bob" | "auto" = "0",
  hwdec: "auto" | "hw" | "sw" = "auto",
): string {
  const base = template
    .replace("{audio}", String(audioIndex))
    .replace("{start}", Math.max(0, startSec).toFixed(3))
    .replace("{mode}", mode)
    .replace("{deint}", deint)
    .replace("{hwdec}", hwdec);
  if (audioOffsetSec < -0.001) {
    const clamped = Math.max(-2, audioOffsetSec);
    return `${base}&aoffset=${clamped.toFixed(3)}`;
  }
  return base;
}

/** 根据 `remux_url_template` 构造关键帧真实 PTS 查询 URL。 */
export function buildKeyframeProbeUrl(template: string, targetSec: number): string | null {
  const marker = "/remux/";
  const idx = template.indexOf(marker);
  if (idx < 0) return null;
  const qIdx = template.indexOf("?", idx);
  const base = qIdx >= 0 ? template.slice(0, qIdx) : template;
  const kfBase = base.replace("/remux/", "/keyframe/");
  return `${kfBase}?t=${Math.max(0, targetSec).toFixed(3)}`;
}

/**
 * 同一 URL 再次请求自动播放时：
 * - 若元素已具备元数据（`readyState >= 1`），立即归零并播放（不再挂起 `autoPlayRef`）；
 * - 若仍在加载（`readyState < 1`），保持 `autoPlayRef = true`，待 `loadedmetadata` 触发后再播。
 */
export function shouldDeferAutoPlay(readyState: number): boolean {
  return readyState < 1;
}
