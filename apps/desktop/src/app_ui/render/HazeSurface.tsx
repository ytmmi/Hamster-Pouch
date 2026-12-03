/**
 * 色晕的 **WebGPU 表面组件**（2026-12-04 / D255）。
 *
 * ## 为什么这一层必须存在
 *
 * \`check:render\` 第 ⑧ 条把**所有绘制入口**（\`<canvas>\` / \`getContext("webgpu")\`）
 * 收在 \`app_ui/render/\`，目的是让"谁在画东西"只有一个答案。面板代码里直接写
 * \`<canvas>\` 会立刻被门禁判红——这不是形式主义：色晕是第二个使用这条通道的特性，
 * 如果允许面板各写各的，下一步就会有第三个、第四个，最后没人知道哪里还有 GPU 资源
 * 没被释放。
 *
 * 所以面板只**声明**"这里要一块色晕"，由本组件负责画布、渲染器与它的生命周期。
 *
 * ## 失败方向
 *
 * \`data-state\` 不是 \`ready\` 时画布保持 \`opacity: 0\`（样式见 \`shared/styles.css\`），
 * 下面照常由 CSS 版画。**绝不叠加**：叠了就是两倍亮度。
 */

import { useEffect, type JSX } from "react";

import { useHazeGpu } from "./useHazeGpu";
import type { HazeGpuOptions } from "./hazeGpu";

export interface HazeSurfaceProps {
  /** 是否启用 GPU 渲染（\`hazeQuality === "full-gpu"\`）。 */
  enabled: boolean;
  /** 面板是否可见（不可见停表）。 */
  active: boolean;
  /** 颜色、底色与暗角。 */
  options: HazeGpuOptions;
  /**
   * 渲染器就绪状态变化（`true` = 画布真的在出图）。
   *
   * 面板据此决定"要不要把 CSS 色团让位"——让位早了会闪一下空白，让位晚了会叠成
   * 两倍亮度，所以这个信号必须由**实际状态**给，而不是由"用户选了 GPU 档"推断。
   */
  onStateChange?: (ready: boolean) => void;
}

export function HazeSurface({ enabled, active, options, onStateChange }: HazeSurfaceProps): JSX.Element {
  const gpu = useHazeGpu(enabled, active, options);

  useEffect(() => {
    onStateChange?.(enabled && gpu.state === "ready");
  }, [enabled, gpu.state, onStateChange]);

  return (
    <canvas
      ref={gpu.canvasRef}
      className="player-haze-gpu"
      data-state={gpu.state}
      aria-hidden="true"
    />
  );
}
