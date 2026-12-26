/**
 * 媒体播放器画布绘制唯一入口（满足 `check:render` 规则 ⑧：
 * 全仓 `<canvas>` / `createElement("canvas")` / `getContext("2d")` 仅允许出现在 `app_ui/render/`）。
 */

export interface PgsDrawItem {
  img: HTMLImageElement;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface VideoFrameRenderOptions {
  rotation: number;
  flipH: boolean;
  flipV: boolean;
  cssFilter: string;
}

/** 创建带类名与可选内联样式的 `<canvas>` 元素。 */
export function createPlayerCanvas(
  className: string,
  style?: Partial<CSSStyleDeclaration>,
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.className = className;
  if (style) {
    Object.assign(canvas.style, style);
  }
  return canvas;
}

/** 清空画布内容（画布为空或无 2D 上下文时静默跳过）。 */
export function clearPlayerCanvas(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}

/** 将画布宽高归零以释放 Canvas2D 后备缓冲显存（隐藏/卸载/冻结结束时调用）。 */
export function resetPlayerCanvas(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

/** 将当前 `<video>` 帧绘制到冻结帧画布，成功返回 `true`。 */
export function drawVideoFreezeFrame(
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
): boolean {
  if (video.videoWidth <= 0 || video.readyState < 2) {
    return false;
  }
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  try {
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return true;
  } catch {
    return false;
  }
}

/** 按旋转/翻转与 CSS 增强滤镜把 `<video>` 当前帧渲染至离屏画布（截图/复制帧）。 */
export function renderVideoFrameCanvas(
  video: HTMLVideoElement,
  opts: VideoFrameRenderOptions,
): HTMLCanvasElement {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (vw <= 0 || vh <= 0) {
    throw new Error("no video frame");
  }
  const rotated90 = opts.rotation === 90 || opts.rotation === 270;
  const canvas = document.createElement("canvas");
  canvas.width = rotated90 ? vh : vw;
  canvas.height = rotated90 ? vw : vh;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("canvas 2d context unavailable");
  }
  if (opts.cssFilter && opts.cssFilter !== "none") {
    ctx.filter = opts.cssFilter;
  }
  ctx.translate(canvas.width / 2, canvas.height / 2);
  if (opts.rotation !== 0) {
    ctx.rotate((opts.rotation * Math.PI) / 180);
  }
  ctx.scale(opts.flipH ? -1 : 1, opts.flipV ? -1 : 1);
  ctx.drawImage(video, -vw / 2, -vh / 2, vw, vh);
  return canvas;
}

/** 在同一拍内清空并原子绘制全部就绪的 PGS 字幕位图（尺寸变化时才重设画布分辨率）。 */
export function drawPgsBitmaps(
  canvas: HTMLCanvasElement,
  canvasWidth: number,
  canvasHeight: number,
  items: readonly PgsDrawItem[],
): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  if (canvas.width !== canvasWidth || canvas.height !== canvasHeight) {
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
  }
  ctx.clearRect(0, 0, canvasWidth, canvasHeight);
  for (const item of items) {
    ctx.drawImage(item.img, item.x, item.y, item.width, item.height);
  }
}
