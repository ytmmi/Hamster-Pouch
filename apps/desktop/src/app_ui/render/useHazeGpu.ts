/**
 * 把 WebGPU 色晕挂进 React 的钩子（2026-12-04 / D255）。
 *
 * ## 为什么是钩子而不是组件
 *
 * 渲染器有**自己的生命周期**——设备准备是异步的、动画是自己跑的 rAF 循环、销毁要显式
 * 释放 GPU 资源。把这些塞进组件的 render 里，React 的每次重渲染都会变成一次潜在的重建。
 * 钩子把"创建一次、按需启停、卸载释放"这条线收在一处，组件只负责挂一个 \`<canvas>\`。
 *
 * ## 失败方向
 *
 * 这台机器没有 WebGPU、适配器拿不到、设备丢失——**一律回落 CSS 版**，而不是留一块空白。
 * \`state\` 就是给调用方做这个决定的：不是 \`ready\` 时调用方按 CSS 档画。
 */

import { useEffect, useRef, useState } from "react";

import { createHazeGpuRenderer, type HazeGpuOptions, type HazeGpuRenderer } from "./hazeGpu";

export type HazeGpuState = "idle" | "ready" | "failed";

export interface UseHazeGpuResult {
  /** 挂到 \`<canvas ref={...} />\`。 */
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  state: HazeGpuState;
  /** 设备丢失 / 创建失败的原因（\`failed\` 时非空，供日志与降级文案）。 */
  reason: string | null;
}

/**
 * @param enabled 只在 \`hazeQuality === "full-gpu"\` 时为真；为假时钩子什么都不做。
 * @param active  面板是否可见（不可见停表，与 CSS 版同一条判据）。
 */
export function useHazeGpu(enabled: boolean, active: boolean, options: HazeGpuOptions): UseHazeGpuResult {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<HazeGpuRenderer | null>(null);
  const [state, setState] = useState<HazeGpuState>("idle");
  const [reason, setReason] = useState<string | null>(null);

  // 选项放 ref：颜色变了不该重建设备，只该重写 uniform。
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    if (!enabled) {
      setState("idle");
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;

    let cancelled = false;
    let created: HazeGpuRenderer | null = null;

    void createHazeGpuRenderer(canvas, optionsRef.current, (why) => {
      if (cancelled) return;
      setReason(why);
      setState("failed");
    })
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
          // 没建成（无 WebGPU / 适配器失败）：降级，不留空白。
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
  }, [enabled]);

  // 颜色 / 底色变化：只重写 uniform。
  useEffect(() => {
    rendererRef.current?.setOptions(options);
  }, [options]);

  // 可见性：不可见就停，回来接着跑（相位按创建时刻算，不重置）。
  useEffect(() => {
    if (!enabled) return;
    const renderer = rendererRef.current;
    if (!renderer) return;
    if (active) renderer.start();
    else renderer.stop();
  }, [enabled, active, state]);

  return { canvasRef, state, reason };
}
