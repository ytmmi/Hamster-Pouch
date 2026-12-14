/**
 * 色晕的 **画布表面组件**（2026-12-04 / D255，2026-12-14 扩展 Canvas2D 加速）。
 *
 * ## 为什么这一层必须存在
 *
 * `check:render` 第 ⑧ 条把**所有绘制入口**（`<canvas>` / `getContext(...)`）
 * 收在 `app_ui/render/`，目的是让"谁在画东西"只有一个答案。
 *
 * 所以面板只**声明**"这里要一块色晕"，由本组件负责画布、渲染器（WebGPU 或低分辨率
 * Canvas2D）与它的生命周期。
 *
 * ## 失败方向
 *
 * `data-state` 不是 `ready` 时画布保持 `opacity: 0`（样式见 `shared/styles.css`），
 * 下面照常由 CSS 版画。**绝不叠加**：叠了就是两倍亮度。
 */

import { useEffect, type JSX } from "react";

import { useHazeGpu, type HazeGpuState, type HazeSurfaceMode } from "./useHazeGpu";
import type { HazeGpuOptions } from "./hazeGpu";

export interface HazeSurfaceProps {
  /** 是否启用画布渲染（`off` 档为假）。 */
  enabled: boolean;
  /** 面板是否可见（不可见停表）。 */
  active: boolean;
  /** 使用哪种画布后端（`"webgpu"` 或 `"canvas2d"`）。 */
  mode?: HazeSurfaceMode;
  /** 颜色、底色与暗角。 */
  options: HazeGpuOptions;
  /**
   * 渲染器就绪状态变化（`true` = 画布真的在出图）。
   *
   * 面板据此决定"要不要把 CSS 色团让位"——让位早了会闪一下空白，让位晚了会叠成
   * 两倍亮度，所以这个信号必须由**实际状态**给。
   */
  onStateChange?: (ready: boolean) => void;
  /** 后端状态变化（供需要区分 `"failed"` 与 `"idle"` 的调用方回落）。 */
  onStatusChange?: (state: HazeGpuState, mode: HazeSurfaceMode) => void;
}

export function HazeSurface({
  enabled,
  active,
  mode = "webgpu",
  options,
  onStateChange,
  onStatusChange,
}: HazeSurfaceProps): JSX.Element {
  const gpu = useHazeGpu(enabled, active, options, mode);

  useEffect(() => {
    onStateChange?.(enabled && gpu.state === "ready");
    onStatusChange?.(gpu.state, mode);
  }, [enabled, gpu.state, mode, onStateChange, onStatusChange]);

  return (
    <canvas
      key={mode}
      ref={gpu.canvasRef}
      className="player-haze-gpu"
      data-state={gpu.state}
      data-backend={enabled ? mode : "off"}
      aria-hidden="true"
    />
  );
}
