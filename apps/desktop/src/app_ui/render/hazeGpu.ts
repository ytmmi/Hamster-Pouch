/**
 * 音乐面板色晕的 **WebGPU 渲染器**（2026-12-04 / D255，2026-12-14 性能优化）。
 *
 * ## 为什么值得上 WebGPU 并继续降载
 *
 * D254/D255 已算清账：CSS 版六层 `mask-image` 在集显上占用 74–86%，WebGPU 首版降到
 * 58–65% 但仍偏高（全 DPR 分辨率 + 每像素 24 次 `valueNoise` + 165Hz 满刷）。
 *
 * 本轮再做四项无损性能压榨：
 * 1. **低内部分辨率**（`HAZE_GPU_MAX_SCALE` / `HAZE_GPU_MAX_EDGE`）：色晕是纯低频模糊，
 *    420px 长边配合硬件双线性放大与全分辨率肉眼无别，像素数降 ~8–16 倍；
 * 2. **一次烘焙无缝纹理**：启动时用 `HAZE_BAKE_SHADER_WGSL` 烘焙 256×256 周期 fbm，
 *    运行时单次纹理采样替代 4 层循环噪声 + 零每像素三角函数；
 * 3. **30 fps 节流**：漂移周期 53–89s、淡入 19–31s，30fps 下每帧位移 < 0.25px；
 * 4. **零每帧堆分配**：复用同一个 `Float32Array` 写 uniform。
 */

import { HAZE_CLUSTERS, fadeOpacity, hexToRgb01, keyframe3 } from "./hazeParams";
import { HAZE_BAKE_SHADER_WGSL, HAZE_NOISE_TEX_SIZE, HAZE_SHADER_WGSL } from "./hazeShader";
import { gpuOf, requestPreferredAdapter } from "./webgpu";

/** `GPUBufferUsage.UNIFORM | COPY_DST`。 */
const BUFFER_USAGE_UNIFORM_COPY_DST = 0x0040 | 0x0008;
/** `GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT`。 */
const TEXTURE_USAGE_BAKE = 0x04 | 0x10;

/** uniform 布局：colors×3 + xforms×3 + rots×3 + fades×3 + base + meta + viewport，全是 vec4。 */
const UNIFORM_VEC4S = 4 * 3 + 3;
const UNIFORM_FLOATS = UNIFORM_VEC4S * 4;
const UNIFORM_BYTES = UNIFORM_FLOATS * 4;

/** 低频模糊画布的内部分辨率上限（长边 ≤ 420px、比例 ≤ 0.45、下限 64px）。 */
export const HAZE_GPU_MAX_SCALE = 0.45;
export const HAZE_GPU_MAX_EDGE = 420;
export const HAZE_GPU_MIN_EDGE = 64;
/** 目标提交帧率（30 fps）：长周期缓动下与 60/165Hz 观感一致，大幅削减 GPU 唤醒。 */
export const HAZE_GPU_FRAME_INTERVAL_MS = 1000 / 30;

export interface HazeGpuOptions {
  /** 三团光斑的颜色（`stageVars()` 处理后的 `--player-haze-a/b/c`）。 */
  colors: readonly string[];
  /** 底色（`--player-haze-base`，这里只要 rgb）。 */
  baseColor: string;
  /** 暗角强度（0 = 无，1 = CSS 版的观感）。 */
  vignette: number;
  /** 每团绘制几层（1 = 精简 / 2 = 完整；WebGPU 默认 2）。 */
  layersPerCluster?: number;
  /** 整团不透明度覆盖（样式 2 `disc` 为 0.2，`null` 用 `HAZE_CLUSTERS[i].baseOpacity`）。 */
  clusterOpacityOverride?: number | null;
}

export interface HazeRenderer {
  /** 起动画循环。重复调用无副作用。 */
  start(): void;
  /** 停动画循环（面板不可见时调用；`start()` 可恢复）。 */
  stop(): void;
  /** 静态绘制一帧（`prefers-reduced-motion: reduce` 或切曲停播时刷新画面）。 */
  drawOnce(): void;
  /** 颜色 / 底色变化后调用（不重建管线，只重写 uniform）。 */
  setOptions(options: HazeGpuOptions): void;
  /** 彻底释放。 */
  destroy(): void;
}

export type HazeGpuRenderer = HazeRenderer;

/** 按低频内容边界计算内部渲染尺寸。 */
export function computeHazeRenderSize(
  cssW: number,
  cssH: number,
  maxScale = HAZE_GPU_MAX_SCALE,
  maxEdge = HAZE_GPU_MAX_EDGE,
  minEdge = HAZE_GPU_MIN_EDGE,
): [number, number] {
  const safeW = Math.max(1, cssW);
  const safeH = Math.max(1, cssH);
  const scale = Math.min(maxScale, maxEdge / Math.max(safeW, safeH));
  return [
    Math.max(minEdge, Math.round(safeW * scale)),
    Math.max(minEdge, Math.round(safeH * scale)),
  ];
}

/** WebGPU 在这台机器上可用吗（不发请求，只读全局）。 */
export function hasWebGpu(): boolean {
  const nav = globalThis.navigator as { gpu?: unknown } | undefined;
  return Boolean(nav && nav.gpu);
}

/** 建渲染器。**绝不抛异常**：任何一步失败都返回 `null`，由调用方回落。 */
export async function createHazeGpuRenderer(
  canvas: HTMLCanvasElement,
  options: HazeGpuOptions,
  onLost?: (reason: string) => void,
): Promise<HazeGpuRenderer | null> {
  const gpu = gpuOf(globalThis.navigator);
  if (!gpu) return null;

  let device: GpuDeviceLike;
  try {
    const adapter = (await requestPreferredAdapter(gpu, "low_power")) as GpuAdapterLike | null;
    if (!adapter) return null;
    device = (await adapter.requestDevice()) as GpuDeviceLike;
  } catch {
    return null;
  }

  const context = canvas.getContext("webgpu") as unknown as GpuCanvasContextLike | null;
  if (!context) {
    device.destroy();
    return null;
  }

  const format = gpu.getPreferredCanvasFormat();
  let pipeline: unknown;
  let bindGroup: unknown;
  let uniformBuffer: GpuBufferLike;
  let noiseTexture: GpuTextureLike;
  try {
    context.configure({ device, format, alphaMode: "opaque" });

    // 启动时一次性把周期 4 层 fbm 烘进 256×256 纹理。
    noiseTexture = device.createTexture({
      size: [HAZE_NOISE_TEX_SIZE, HAZE_NOISE_TEX_SIZE, 1],
      format: "rgba8unorm",
      usage: TEXTURE_USAGE_BAKE,
    });
    const bakeModule = device.createShaderModule({ code: HAZE_BAKE_SHADER_WGSL });
    const bakePipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: bakeModule, entryPoint: "vs" },
      fragment: { module: bakeModule, entryPoint: "fs", targets: [{ format: "rgba8unorm" }] },
      primitive: { topology: "triangle-list" },
    });
    const bakeEncoder = device.createCommandEncoder();
    const bakePass = bakeEncoder.beginRenderPass({
      colorAttachments: [
        {
          view: noiseTexture.createView(),
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    bakePass.setPipeline(bakePipeline);
    bakePass.draw(3);
    bakePass.end();
    device.queue.submit([bakeEncoder.finish()]);

    const noiseSampler = device.createSampler({
      addressModeU: "repeat",
      addressModeV: "repeat",
      magFilter: "linear",
      minFilter: "linear",
    });

    const module = device.createShaderModule({ code: HAZE_SHADER_WGSL });
    pipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "vs" },
      fragment: { module, entryPoint: "fs", targets: [{ format }] },
      primitive: { topology: "triangle-list" },
    });
    uniformBuffer = device.createBuffer({
      size: UNIFORM_BYTES,
      usage: BUFFER_USAGE_UNIFORM_COPY_DST,
    });
    bindGroup = device.createBindGroup({
      layout: (pipeline as GpuRenderPipelineLike).getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: noiseTexture.createView() },
        { binding: 2, resource: noiseSampler },
      ],
    });
  } catch {
    device.destroy();
    return null;
  }

  let current: HazeGpuOptions = { ...options };
  let running = false;
  let raf = 0;
  let destroyed = false;
  let dirty = true;
  let lastDrawAt = -Infinity;
  let cachedCssW = canvas.clientWidth || 1;
  let cachedCssH = canvas.clientHeight || 1;
  let lastWantW = 0;
  let lastWantH = 0;
  const startedAt = performance.now();
  const uniformData = new Float32Array(UNIFORM_FLOATS);

  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver((entries) => {
          const rect = entries[0]?.contentRect;
          const nextW = rect ? rect.width || 1 : canvas.clientWidth || 1;
          const nextH = rect ? rect.height || 1 : canvas.clientHeight || 1;
          if (Math.abs(nextW - cachedCssW) < 0.5 && Math.abs(nextH - cachedCssH) < 0.5) return;
          cachedCssW = nextW;
          cachedCssH = nextH;
          dirty = true;
        })
      : null;
  resizeObserver?.observe(canvas);

  const writeUniforms = (elapsedMs: number, pixelW: number, pixelH: number): void => {
    const layers = current.layersPerCluster ?? 2;
    const opacityOverride = current.clusterOpacityOverride ?? null;
    let o = 0;
    for (let i = 0; i < 3; i += 1) {
      const [r, g, b] = hexToRgb01(current.colors[i] ?? "#000000");
      uniformData[o] = r;
      uniformData[o + 1] = g;
      uniformData[o + 2] = b;
      uniformData[o + 3] = opacityOverride ?? HAZE_CLUSTERS[i].baseOpacity;
      o += 4;
    }
    for (let i = 0; i < 3; i += 1) {
      const spec = HAZE_CLUSTERS[i];
      const phase = elapsedMs / 1000 / spec.periodSec;
      uniformData[o] = keyframe3(spec.driftX, phase);
      uniformData[o + 1] = keyframe3(spec.driftY, phase);
      uniformData[o + 2] = keyframe3(spec.scales, phase);
      uniformData[o + 3] = (keyframe3(spec.rotations, phase) * Math.PI) / 180;
      o += 4;
    }
    for (let i = 0; i < 3; i += 1) {
      const spec = HAZE_CLUSTERS[i];
      const phase = elapsedMs / 1000 / spec.periodSec;
      const negRad = -(keyframe3(spec.rotations, phase) * Math.PI) / 180;
      uniformData[o] = Math.cos(negRad);
      uniformData[o + 1] = Math.sin(negRad);
      uniformData[o + 2] = 0;
      uniformData[o + 3] = 0;
      o += 4;
    }
    for (let i = 0; i < 3; i += 1) {
      const spec = HAZE_CLUSTERS[i];
      uniformData[o] = fadeOpacity(spec, 0, elapsedMs);
      uniformData[o + 1] = layers > 1 ? fadeOpacity(spec, 1, elapsedMs) : 0;
      uniformData[o + 2] = 0;
      uniformData[o + 3] = 0;
      o += 4;
    }
    const [br, bg, bb] = hexToRgb01(current.baseColor);
    uniformData[o] = br;
    uniformData[o + 1] = bg;
    uniformData[o + 2] = bb;
    uniformData[o + 3] = 1;
    o += 4;

    uniformData[o] = elapsedMs / 1000;
    uniformData[o + 1] = pixelW / Math.max(pixelH, 1);
    uniformData[o + 2] = current.vignette;
    uniformData[o + 3] = 0;
    o += 4;

    uniformData[o] = Math.max(pixelW, 1);
    uniformData[o + 1] = Math.max(pixelH, 1);
    uniformData[o + 2] = 1;
    uniformData[o + 3] = 0;

    device.queue.writeBuffer(uniformBuffer, 0, uniformData);
  };

  const renderAt = (now: number, force = false): void => {
    if (destroyed) return;
    if (!force && !dirty && now - lastDrawAt < HAZE_GPU_FRAME_INTERVAL_MS) {
      return;
    }
    const [wantW, wantH] = computeHazeRenderSize(cachedCssW, cachedCssH);
    const resized = wantW !== lastWantW || wantH !== lastWantH || canvas.width !== wantW || canvas.height !== wantH;
    lastDrawAt = now;
    dirty = false;
    if (resized) {
      lastWantW = wantW;
      lastWantH = wantH;
      canvas.width = wantW;
      canvas.height = wantH;
    }

    writeUniforms(now - startedAt, wantW, wantH);

    try {
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: context.getCurrentTexture().createView(),
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            loadOp: "clear",
            storeOp: "store",
          },
        ],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.draw(3);
      pass.end();
      device.queue.submit([encoder.finish()]);
    } catch {
      // 单帧失败不摧毁循环：设备真丢了会走 lost 回调。
    }
  };

  const frame = (): void => {
    if (!running || destroyed) return;
    renderAt(performance.now());
    raf = requestAnimationFrame(frame);
  };

  // 设备丢失（驱动重置 / 强制切换）：通知面板回落。
  void device.lost.then((info) => {
    if (destroyed || info?.reason === "destroyed") return;
    onLost?.(info?.message ?? info?.reason ?? "unknown");
  });

  return {
    start(): void {
      if (running || destroyed) return;
      running = true;
      dirty = true;
      raf = requestAnimationFrame(frame);
    },
    stop(): void {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    },
    drawOnce(): void {
      renderAt(performance.now(), true);
    },
    setOptions(next: HazeGpuOptions): void {
      current = { ...next };
      dirty = true;
      if (!running) {
        renderAt(performance.now(), true);
      }
    },
    destroy(): void {
      destroyed = true;
      running = false;
      if (raf) cancelAnimationFrame(raf);
      resizeObserver?.disconnect();
      try {
        (context as unknown as { unconfigure?: () => void }).unconfigure?.();
      } catch {
        /* 忽略反配置异常 */
      }
      canvas.width = 0;
      canvas.height = 0;
      noiseTexture.destroy();
      uniformBuffer.destroy();
      device.destroy();
    },
  };
}

/** 只在本文件用到的窄类型（与 `render/webgpu.ts` 同一种取向：不引 `@webgpu/types`）。 */
interface GpuLike {
  requestAdapter(options?: unknown): Promise<unknown>;
  getPreferredCanvasFormat(): string;
}
interface GpuAdapterLike {
  requestDevice(): Promise<unknown>;
}
interface GpuBufferLike {
  destroy(): void;
}
interface GpuTextureLike {
  createView(): unknown;
  destroy(): void;
}
interface GpuDeviceLostInfoLike {
  reason?: string;
  message?: string;
}
interface GpuCanvasContextLike {
  configure(desc: unknown): void;
  getCurrentTexture(): { createView(): unknown };
}
interface GpuRenderPipelineLike {
  getBindGroupLayout(index: number): unknown;
}
interface GpuPassLike {
  setPipeline(p: unknown): void;
  setBindGroup(i: number, g: unknown): void;
  draw(n: number): void;
  end(): void;
}
interface GpuDeviceLike {
  readonly queue: {
    writeBuffer(buffer: unknown, offset: number, data: ArrayBufferView): void;
    submit(buffers: unknown[]): void;
  };
  readonly lost: Promise<GpuDeviceLostInfoLike>;
  createTexture(desc: unknown): GpuTextureLike;
  createSampler(desc: unknown): unknown;
  createShaderModule(desc: unknown): unknown;
  createRenderPipeline(desc: unknown): unknown;
  createBuffer(desc: unknown): GpuBufferLike;
  createBindGroup(desc: unknown): unknown;
  createCommandEncoder(): { beginRenderPass(desc: unknown): GpuPassLike; finish(): unknown };
  destroy(): void;
}
