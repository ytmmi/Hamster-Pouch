/**
 * 把色晕画布渲染器（WebGPU / 低分辨率 Canvas2D）挂进 React 的钩子（D255 + 2026-12-14）。
 *
 * ## 为什么是钩子而不是组件
 *
 * 渲染器有**自己的生命周期**——纹理/设备准备是异步的、动画是自己跑的 rAF 循环、销毁要
 * 显式释放资源。把这些塞进组件的 render 里，React 的每次重渲染都会变成一次潜在的重建。
 * 钩子把"创建一次、按需启停、卸载释放"这条线收在一处，组件只负责挂一个 `<canvas>`。
 *
 * ## 失败与减少动效方向
 *
 * - `mode === "webgpu"` 拿不到适配器/设备或设备丢失 → `state = "failed"`（由上层回落）。
 * - `mode === "canvas2d"` 拿不到上下文或遮罩解码失败 → `state = "failed"`（回落 CSS DOM）。
 * - `prefers-reduced-motion: reduce` → 仍渲染一帧静态画面，不启动 rAF 循环。
 */

import { useEffect, useRef, useState } from "react";

import { useWindowFocused } from "../core/windowLifecycleStore";
import { createHazeCanvas2dRenderer } from "./hazeCanvas2d";
import { createHazeGpuRenderer, type HazeGpuOptions, type HazeRenderer } from "./hazeGpu";

export type HazeGpuState = "idle" | "ready" | "failed";
export type HazeSurfaceMode = "webgpu" | "canvas2d";

export interface UseHazeGpuResult {
  /** 挂到 `<canvas ref={...} />`。 */
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  state: HazeGpuState;
  /** 设备丢失 / 创建失败的原因（`failed` 时非空，供日志与降级）。 */
  reason: string | null;
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * @param enabled 为假时钩子什么都不做（例如 `off` 档）。
 * @param active  面板是否可见（不可见停表，与 CSS 版同一条判据）。
 * @param options 颜色、底色、暗角、每团层数。
 * @param mode    渲染后端：`"webgpu"`（`full-gpu` 档）或 `"canvas2d"`（`full`/`balanced` 默认低开销加速）。
 */
export function useHazeGpu(
  enabled: boolean,
  active: boolean,
  options: HazeGpuOptions,
  mode: HazeSurfaceMode = "webgpu",
): UseHazeGpuResult {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<HazeRenderer | null>(null);
  const drawnOnceRef = useRef(false);
  const [state, setState] = useState<HazeGpuState>("idle");
  const [reason, setReason] = useState<string | null>(null);
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);
  const windowFocused = useWindowFocused();

  // 选项放 ref：颜色/层数变了不该重建设备，只该重写 uniform 或重染色。
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReducedMotion(mq.matches);
    sync();
    mq.addEventListener?.("change", sync);
    return () => mq.removeEventListener?.("change", sync);
  }, []);

  useEffect(() => {
    // 不可见时直接销毁渲染器以回收 WebGPU 纹理/上下文及 Canvas2D 离屏缓冲
    if (!enabled || !active) {
      drawnOnceRef.current = false;
      setState("idle");
      setReason(null);
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;

    let cancelled = false;
    let created: HazeRenderer | null = null;
    drawnOnceRef.current = false;
    setState("idle");

    const init =
      mode === "webgpu"
        ? createHazeGpuRenderer(canvas, optionsRef.current, (why) => {
            if (cancelled) return;
            setReason(why);
            setState("failed");
          })
        : createHazeCanvas2dRenderer(canvas, optionsRef.current);

    void init
      .then((renderer) => {
        if (cancelled) {
          renderer?.destroy();
          return;
        }
        created = renderer;
        rendererRef.current = renderer;
        if (renderer) {
          setState("ready");
          setReason(null);
        } else {
          setState("failed");
          setReason("unavailable");
        }
      })
      .catch(() => {
        if (cancelled) return;
        setState("failed");
        setReason("exception");
      });

    return () => {
      cancelled = true;
      rendererRef.current = null;
      created?.destroy();
    };
  }, [enabled, active, mode]);

  // 颜色 / 底色 / 层数变化：不重建渲染器，只更新选项。
  useEffect(() => {
    rendererRef.current?.setOptions(options);
  }, [options]);

  // 可见性、失焦与减少动效：不可见已销毁；可见但失焦保留冻结帧停 rAF；减少动效只画一帧。
  useEffect(() => {
    if (!enabled || !active) return;
    const renderer = rendererRef.current;
    if (!renderer) return;
    if (reducedMotion || !windowFocused) {
      renderer.stop();
      if (!drawnOnceRef.current) {
        renderer.drawOnce();
        drawnOnceRef.current = true;
      }
    } else {
      drawnOnceRef.current = true;
      renderer.start();
    }
  }, [enabled, active, state, reducedMotion, windowFocused]);

  return { canvasRef, state, reason };
}
