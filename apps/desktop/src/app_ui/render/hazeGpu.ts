/**
 * 音乐面板色晕的 **WebGPU 渲染器**（2026-12-04 / D255）。
 *
 * ## 为什么值得上 WebGPU
 *
 * 用户 2026-12-04：「对音乐播放器面板的动态模糊背景进行性能优化，可以使用 webgpu，
 * 并且要先联网收集资料，再进行优化」。D254 已经把这笔账算清楚：
 *
 * - 集显上色晕完整档 GPU 占用 **86.2%**（3D 引擎 71.9%），\`off\` 档 26.8%；
 * - 换独显后完整档仍有 **68.3%** —— 换卡只是把同样的活搬到更快的核上。
 *
 * 那 86% 花在**填充率**：CSS 版是六层 \`mask-image\` + 六个 transform/opacity 动画，
 * 合成器每帧要为每一层做一次遮罩重采样（最大一团覆盖 92%×108% 的舞台面积），
 * 而填充率恰好是集显最弱的一项。
 *
 * WebGPU 版把六层塌成**一次全屏绘制**：三团光斑的漂移、交叉淡入、噪波轮廓全部在片元
 * 着色器里算（见 \`./hazeShader.ts\`），每像素只算一遍。遮罩来自**解析噪声**（\`fbm\`），
 * 不再需要 640×640 的 SVG 位图遮罩，逐层重采样随之消失。
 *
 * ## 与 CSS 版的关系：**并存，不是替换**
 *
 * - 默认仍是 CSS 版（\`hazeQuality = full\`）。两个版本观感对得上，但**不是逐像素相同**
 *   —— 噪声是解析生成的，不可能与烘焙的 SVG 逐位一致。把它设成默认会让"外观变了"
 *   成为一次未经确认的变更。
 * - 新增 \`full-gpu\` 档：用户显式选择才切过去；没有 WebGPU / 设备丢失时**自动降级**
 *   回 CSS 版，且是"照常能看"的降级，不是空白。
 *
 * ## 为什么在 \`render/\`
 *
 * \`check:render\` 第 ⑧ 条规定**所有绘制入口收在 \`app_ui/render/\`**（\`<canvas>\` /
 * \`getContext("webgpu")\` 别处一律 FAIL）。色晕是第二个使用这条通道的特性，与
 * 图像查看器的表面层同属"画出来"这一层，因此放在这里而不是面板目录。
 *
 * ## 坐标系
 *
 * 全程用**舞台归一化坐标**（0–1，左上原点），与 CSS 的百分比同一套。团心、位移、半径
 * 都在这套坐标里；\`aspect\` 只在算圆的时候矫正横纵比，避免椭圆化。
 */

import { HAZE_CLUSTERS, fadeOpacity, hexToRgb01, keyframe3 } from "./hazeParams";
import { HAZE_SHADER_WGSL } from "./hazeShader";

/** \`GPUBufferUsage.UNIFORM | COPY_DST\`（不依赖全局常量表，便于 Node 侧静态检查）。 */
const BUFFER_USAGE_UNIFORM_COPY_DST = 0x0040 | 0x0008;

/** uniform 布局：colors×3 + xforms×3 + fades×3 + base + meta + viewport，全是 vec4。 */
const UNIFORM_VEC4S = 3 * 3 + 3;
const UNIFORM_FLOATS = UNIFORM_VEC4S * 4;
const UNIFORM_BYTES = UNIFORM_FLOATS * 4;

export interface HazeGpuOptions {
  /** 三团光斑的颜色（\`hazeColorsOf\` 的输出，已归一化）。 */
  colors: readonly string[];
  /** 底色（\`--player-haze-base\`，这里只要 rgb）。 */
  baseColor: string;
  /** 暗角强度（0 = 无，1 = CSS 版的观感）。 */
  vignette: number;
}

export interface HazeGpuRenderer {
  /** 起动画循环。重复调用无副作用。 */
  start(): void;
  /** 停动画循环（面板不可见时调用；\`start()\` 可恢复）。 */
  stop(): void;
  /** 颜色 / 底色变化后调用（不重建管线，只重写 uniform）。 */
  setOptions(options: HazeGpuOptions): void;
  /** 彻底释放。 */
  destroy(): void;
}

/** WebGPU 在这台机器上可用吗（不发请求，只读全局）。 */
export function hasWebGpu(): boolean {
  const nav = globalThis.navigator as { gpu?: unknown } | undefined;
  return Boolean(nav && nav.gpu);
}

/** 建渲染器。**绝不抛异常**：任何一步失败都返回 \`null\`，由调用方回落 CSS 版。 */
export async function createHazeGpuRenderer(
  canvas: HTMLCanvasElement,
  options: HazeGpuOptions,
  onLost?: (reason: string) => void,
): Promise<HazeGpuRenderer | null> {
  if (!hasWebGpu()) return null;
  const gpu = (globalThis.navigator as unknown as { gpu: GpuLike }).gpu;

  let device: GpuDeviceLike;
  try {
    // 高性能优先：双显卡机器上这条能拿到独显（实测本机拿到的正是 RTX 4060）。
    const adapter = (await gpu.requestAdapter({ powerPreference: "high-performance" })) as GpuAdapterLike | null;
    if (!adapter) return null;
    device = (await adapter.requestDevice()) as GpuDeviceLike;
  } catch {
    return null;
  }

  const context = canvas.getContext("webgpu") as unknown as GpuCanvasContextLike | null;
  if (!context) return null;

  const format = gpu.getPreferredCanvasFormat();
  let pipeline: unknown;
  let bindGroup: unknown;
  let uniformBuffer: GpuBufferLike;
  try {
    context.configure({ device, format, alphaMode: "opaque" });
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
      entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
    });
  } catch {
    return null;
  }

  let current: HazeGpuOptions = { ...options };
  let running = false;
  let raf = 0;
  let destroyed = false;
  const startedAt = performance.now();

  /** 把当前时刻的状态写进 uniform。 */
  const writeUniforms = (elapsedMs: number, pixelW: number, pixelH: number): void => {
    const data = new Float32Array(UNIFORM_FLOATS);
    let o = 0;
    for (let i = 0; i < 3; i += 1) {
      const [r, g, b] = hexToRgb01(current.colors[i] ?? "#000000");
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
      data[o + 3] = HAZE_CLUSTERS[i].baseOpacity;
      o += 4;
    }
    for (let i = 0; i < 3; i += 1) {
      const spec = HAZE_CLUSTERS[i];
      const phase = elapsedMs / 1000 / spec.periodSec;
      data[o] = keyframe3(spec.driftX, phase);
      data[o + 1] = keyframe3(spec.driftY, phase);
      data[o + 2] = keyframe3(spec.scales, phase);
      data[o + 3] = (keyframe3(spec.rotations, phase) * Math.PI) / 180;
      o += 4;
    }
    for (let i = 0; i < 3; i += 1) {
      const spec = HAZE_CLUSTERS[i];
      data[o] = fadeOpacity(spec, 0, elapsedMs);
      data[o + 1] = fadeOpacity(spec, 1, elapsedMs);
      data[o + 2] = 0;
      data[o + 3] = 0;
      o += 4;
    }
    const [br, bg, bb] = hexToRgb01(current.baseColor);
    data[o] = br;
    data[o + 1] = bg;
    data[o + 2] = bb;
    data[o + 3] = 1;
    o += 4;

    data[o] = elapsedMs / 1000;
    data[o + 1] = pixelW / Math.max(pixelH, 1);
    data[o + 2] = current.vignette;
    data[o + 3] = 0;
    o += 4;

    data[o] = Math.max(pixelW, 1);
    data[o + 1] = Math.max(pixelH, 1);
    data[o + 2] = 1;
    data[o + 3] = 0;

    device.queue.writeBuffer(uniformBuffer, 0, data);
  };

  const frame = (): void => {
    if (!running || destroyed) return;
    const cssW = canvas.clientWidth || 1;
    const cssH = canvas.clientHeight || 1;
    // 上限 2：色晕是低频内容，再高的 dpr 只是白烧填充率（这正是要省的那一项）。
    const dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
    const wantW = Math.max(1, Math.round(cssW * dpr));
    const wantH = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== wantW || canvas.height !== wantH) {
      canvas.width = wantW;
      canvas.height = wantH;
    }

    writeUniforms(performance.now() - startedAt, wantW, wantH);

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
    raf = requestAnimationFrame(frame);
  };

  // 设备丢失（驱动重置 / 强制切换）：通知面板回落 CSS 版。
  void device.lost.then((info) => {
    if (destroyed || info?.reason === "destroyed") return;
    onLost?.(info?.message ?? info?.reason ?? "unknown");
  });

  return {
    start(): void {
      if (running || destroyed) return;
      running = true;
      raf = requestAnimationFrame(frame);
    },
    stop(): void {
      running = false;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    },
    setOptions(next: HazeGpuOptions): void {
      current = { ...next };
    },
    destroy(): void {
      destroyed = true;
      running = false;
      if (raf) cancelAnimationFrame(raf);
      uniformBuffer.destroy();
      device.destroy();
    },
  };
}

/** 只在本文件用到的窄类型（与 \`render/webgpu.ts\` 同一种取向：不引 \`@webgpu/types\`）。 */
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
  createShaderModule(desc: unknown): unknown;
  createRenderPipeline(desc: unknown): unknown;
  createBuffer(desc: unknown): GpuBufferLike;
  createBindGroup(desc: unknown): unknown;
  createCommandEncoder(): { beginRenderPass(desc: unknown): GpuPassLike; finish(): unknown };
  destroy(): void;
}
