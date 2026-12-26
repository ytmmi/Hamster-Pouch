/**
 * WebGPU 的**最小结构化类型**（仓内没有 `@webgpu/types`，也不打算为类型引依赖）。
 *
 * 为什么自己声明而不装 `@webgpu/types`：那是一个纯类型包，但它会把「WebGPU 可用性」
 * 从运行期事实变成编译期期望——本仓的取向是「编译期只知道要用哪几个成员，
 * 能不能用由 `capabilities.ts` 在真机上探」。缺哪个成员就补哪个接口，保持窄。
 *
 * 命名带 `Gpu` 前缀，避免将来 TS 内置 `GPUDevice` 等全局类型时撞名。
 */

export interface GpuAdapterInfoLike {
  vendor?: string;
  architecture?: string;
  device?: string;
  description?: string;
  /** Chromium 157 起回退标记搬到了这里（`adapter.isFallbackAdapter` 变成 undefined）。 */
  isFallbackAdapter?: boolean;
}

export interface GpuLimitsLike {
  maxTextureDimension2D: number;
  maxBufferSize: number;
}

export interface GpuAdapterLike {
  info?: GpuAdapterInfoLike;
  /** 旧版 Chromium 的位置（157 起为 undefined）；两处都要读，见 §6.8 实测。 */
  isFallbackAdapter?: boolean;
  limits: GpuLimitsLike;
  features?: { has?: (name: string) => boolean };
  requestDevice(desc?: unknown): Promise<GpuDeviceLike>;
}

export interface GpuTextureViewLike {
  readonly __kind?: "texture-view";
}

export interface GpuExternalTextureLike {
  readonly __kind?: "external-texture";
}

export interface GpuCanvasContextLike {
  configure(desc: unknown): void;
  getCurrentTexture(): GpuTextureLike;
}

export interface GpuTextureLike {
  readonly width?: number;
  readonly height?: number;
  createView(desc?: unknown): GpuTextureViewLike;
  destroy(): void;
}

export interface GpuBufferLike {
  mapAsync(mode: number, offset?: number, size?: number): Promise<void>;
  getMappedRange(offset?: number, size?: number): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}

export interface GpuQueueLike {
  writeTexture(destination: unknown, data: ArrayBufferView, dataLayout: unknown, size: unknown): void;
  writeBuffer(buffer: GpuBufferLike, offset: number, data: ArrayBufferView): void;
  copyExternalImageToTexture(source: unknown, destination: unknown, size: unknown): void;
  submit(buffers: unknown[]): void;
  onSubmittedWorkDone(): Promise<void>;
}

export interface GpuRenderPassLike {
  setPipeline(pipeline: unknown): void;
  setBindGroup(index: number, bindGroup: unknown): void;
  setVertexBuffer(slot: number, buffer: GpuBufferLike): void;
  draw(vertexCount: number, instanceCount?: number, firstVertex?: number): void;
  end(): void;
}

/** 管线（`layout: "auto"` 时用它取自动布局建 bind group）。 */
export interface GpuRenderPipelineLike {
  getBindGroupLayout(index: number): unknown;
}

export interface GpuCommandEncoderLike {
  beginRenderPass(desc: unknown): GpuRenderPassLike;
  copyTextureToBuffer(source: unknown, destination: unknown, size: unknown): void;
  copyTextureToTexture?(source: unknown, destination: unknown, copySize: unknown): void;
  finish(): unknown;
}

export interface GpuDeviceLostInfoLike {
  reason?: "destroyed" | "unknown" | string;
  message?: string;
}

export interface GpuDeviceLike {
  readonly limits: GpuLimitsLike;
  readonly queue: GpuQueueLike;
  /** 设备丢失时 resolve（`reason === "destroyed"` 表示自己调的销毁）。 */
  readonly lost: Promise<GpuDeviceLostInfoLike>;
  createTexture(desc: unknown): GpuTextureLike;
  createBuffer(desc: unknown): GpuBufferLike;
  createShaderModule(desc: unknown): unknown;
  createRenderPipeline(desc: unknown): GpuRenderPipelineLike;
  createBindGroupLayout(desc: unknown): unknown;
  createPipelineLayout(desc: unknown): unknown;
  createBindGroup(desc: unknown): unknown;
  createSampler(desc: unknown): unknown;
  createCommandEncoder(desc?: unknown): GpuCommandEncoderLike;
  importExternalTexture?(desc: { source: HTMLVideoElement; colorSpace?: string }): GpuExternalTextureLike;
  destroy(): void;
}

export interface GpuLike {
  requestAdapter(options?: unknown): Promise<GpuAdapterLike | null>;
  getPreferredCanvasFormat(): string;
}

/** 取 `navigator.gpu`（没有就返回 undefined，不抛）。 */
export function gpuOf(target: unknown): GpuLike | undefined {
  const nav = target as { gpu?: GpuLike } | null | undefined;
  return nav?.gpu ?? undefined;
}

/** 回退适配器判定：新旧两处都读（Chromium 157 把标记搬进了 `adapter.info`）。 */
export function isFallbackAdapter(adapter: GpuAdapterLike): boolean {
  return adapter.info?.isFallbackAdapter === true || adapter.isFallbackAdapter === true;
}

/** 适配器摘要（写进设置页只读行与 `console.warn`）；字段缺失时给空串。 */
export function adapterLabel(adapter: GpuAdapterLike | null | undefined): string {
  const info = adapter?.info;
  const parts = [info?.vendor, info?.architecture, info?.device, info?.description]
    .map((part) => (typeof part === "string" ? part.trim() : ""))
    .filter((part) => part.length > 0);
  return parts.join(" ");
}

export type GpuAdapterPreference = "high_performance" | "system" | "low_power";

export type GpuRequestAdapterOption =
  | { powerPreference: "high-performance" | "low-power" }
  | undefined;

/**
 * 返回按偏好排序的 `requestAdapter` 尝试顺序：
 * - `high_performance`：独显优先 → 核显回退 → 默认兜底；
 * - `low_power`：核显优先 → 独显回退 → 默认兜底；
 * - `system`：默认 → 独显 → 核显。
 */
export function adapterPreferenceOrder(
  pref: GpuAdapterPreference = "high_performance",
): GpuRequestAdapterOption[] {
  switch (pref) {
    case "low_power":
      return [{ powerPreference: "low-power" }, { powerPreference: "high-performance" }, undefined];
    case "system":
      return [undefined, { powerPreference: "high-performance" }, { powerPreference: "low-power" }];
    case "high_performance":
    default:
      return [{ powerPreference: "high-performance" }, { powerPreference: "low-power" }, undefined];
  }
}

/**
 * 按优先级请求 WebGPU 适配器：
 * 优先返回首个非软件回退（硬件）适配器；若某档仅返回软件回退适配器则暂存，
 * 继续尝试后续候选（例如核显硬件适配器），仅在无任何硬件适配器时退回软件实现。
 */
export async function requestPreferredAdapter(
  gpu: GpuLike,
  pref: GpuAdapterPreference = "high_performance",
): Promise<GpuAdapterLike | null> {
  let fallbackCandidate: GpuAdapterLike | null = null;
  for (const option of adapterPreferenceOrder(pref)) {
    try {
      const adapter = option === undefined ? await gpu.requestAdapter() : await gpu.requestAdapter(option);
      if (!adapter) continue;
      if (!isFallbackAdapter(adapter)) return adapter;
      if (!fallbackCandidate) fallbackCandidate = adapter;
    } catch {
      /* 尝试下一档适配器 */
    }
  }
  return fallbackCandidate;
}

/**
 * 清洗 WebGL `UNMASKED_RENDERER_WEBGL` 字符串：
 * 将 `ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Laptop GPU (0x000028A0) Direct3D11 vs_5_0 ps_5_0, D3D11)`
 * 精简为可读型号 `NVIDIA GeForce RTX 4060 Laptop GPU`。
 */
export function formatGpuRendererLabel(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const angleMatch = /^ANGLE\s*\([^,]+,\s*(.+?)(?:\s*\(0x[0-9a-fA-F]+\)|\s+Direct3D|\s+OpenGL|\s+Vulkan|,|\s*\)$)/i.exec(trimmed);
  if (angleMatch && angleMatch[1]) {
    const clean = angleMatch[1].trim();
    if (clean) return clean;
  }
  return trimmed;
}

let cachedActiveGpuName: string | null | undefined;
let activeGpuProbeInflight: Promise<string | null> | null = null;

/**
 * 检测当前 WebView2 进程实际绑定的 GPU 型号（模块内缓存，结果在进程生命周期内不变）。
 * 先读取 WebGL `WEBGL_debug_renderer_info`（型号更可读），不可用时回退 WebGPU `adapter.info`。
 */
export function detectActiveGpuName(): Promise<string | null> {
  if (cachedActiveGpuName !== undefined) {
    return Promise.resolve(cachedActiveGpuName);
  }
  if (!activeGpuProbeInflight) {
    activeGpuProbeInflight = (async (): Promise<string | null> => {
      try {
        if (typeof document !== "undefined") {
          const canvas = document.createElement("canvas");
          const gl = canvas.getContext("webgl") ?? canvas.getContext("experimental-webgl");
          try {
            if (gl && "getExtension" in gl && typeof gl.getExtension === "function") {
              const dbg = gl.getExtension("WEBGL_debug_renderer_info") as {
                UNMASKED_RENDERER_WEBGL: number;
              } | null;
              if (dbg && "getParameter" in gl && typeof gl.getParameter === "function") {
                const raw = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) as unknown;
                const formatted = formatGpuRendererLabel(typeof raw === "string" ? raw : null);
                if (formatted) {
                  cachedActiveGpuName = formatted;
                  return formatted;
                }
              }
            }
          } finally {
            try {
              if (gl && "getExtension" in gl && typeof gl.getExtension === "function") {
                const loseCtx = gl.getExtension("WEBGL_lose_context") as {
                  loseContext?: () => void;
                } | null;
                loseCtx?.loseContext?.();
              }
            } catch {
              /* 忽略上下文释放异常 */
            }
            canvas.width = 0;
            canvas.height = 0;
          }
        }
      } catch {
        /* 继续尝试 WebGPU 信息 */
      }

      const gpu = gpuOf(globalThis.navigator);
      if (gpu) {
        const adapter = await requestPreferredAdapter(gpu, "high_performance");
        const desc = adapter?.info?.description?.trim();
        const label = desc || adapterLabel(adapter);
        if (label) {
          cachedActiveGpuName = label;
          return label;
        }
      }

      cachedActiveGpuName = null;
      return null;
    })().finally(() => {
      activeGpuProbeInflight = null;
    });
  }
  return activeGpuProbeInflight;
}
