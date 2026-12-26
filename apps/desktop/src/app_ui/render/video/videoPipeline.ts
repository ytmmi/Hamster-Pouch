/**
 * WebGPU 16-bit 浮点视频渲染管线控制器（唯一 `<canvas>` WebGPU 创建点之一，位于 `app_ui/render/`）。
 *
 * 特点：
 * - `passthrough` 档完全零开销旁路（不建画布、不请求 GPUAdapter）；
 * - `requestVideoFrameCallback` 零拷贝 `importExternalTexture` 摄取至 2-slot 源分辨率 `rgba16float` 环缓冲；
 * - 可选 `rAF` 展示循环配合 `framePacer` 执行智能过采样帧节拍对齐（非 24→60 光流/AI 补帧）与 ±0.1% 音频时钟微同步；
 * - 源分辨率 Temporal Mix Pass 内置 GPU 9 点亮度 SAD 切镜防鬼影保护，避免重复运行去色带/调色；
 * - 监听 `device.lost` 并自动重建（最多 `MAX_DEVICE_REBUILDS = 2` 次），失败自动降级回 DOM `<video>`；
 * - 支持 `captureFrameToCanvas()` 读回当前帧（强制单帧权重 1.0，避免截到混合中间态）。
 */

import { gpuOf, requestPreferredAdapter, type GpuBufferLike, type GpuCanvasContextLike, type GpuDeviceLike, type GpuRenderPipelineLike, type GpuTextureLike } from "../webgpu";
import { anime4kLabelOf, createAnime4kStage, type Anime4kStage } from "./anime4kStage";
import { createFramePacer } from "./framePacer";
import {
  createGeneralEnhanceStage,
  needsGpuPipeline,
  resolveGeneralEnhancePlan,
  type GeneralEnhanceStage,
} from "./generalEnhanceStage";
import { computeVideoDrawRect, generateBlueNoise64 } from "./math";
import {
  fillDebandUniform,
  fillPostUniform,
  fillScaleUniforms,
  kernelIdOfDownscaler,
  kernelIdOfUpscaler,
} from "./pipelineUniforms";
import { DEBAND_COLOR_WGSL } from "./shaders/debandColor.wgsl";
import { POST_WGSL } from "./shaders/post.wgsl";
import { SCALE_WGSL } from "./shaders/scale.wgsl";
import { TEMPORAL_WGSL } from "./shaders/temporal.wgsl";
import {
  EMPTY_VIDEO_TELEMETRY,
  type VideoPacingState,
  type VideoPipelineConfig,
  type VideoPipelineTelemetry,
} from "./types";

const BUFFER_UNIFORM_DST = 0x0040 | 0x0008;
const BUFFER_MAP_READ_DST = 0x0001 | 0x0008;
const TEX_USAGE_INTERMEDIATE = 0x01 | 0x04 | 0x10; // COPY_SRC | TEXTURE_BINDING | RENDER_ATTACHMENT
const TEX_USAGE_LUT = 0x02 | 0x04; // COPY_DST | TEXTURE_BINDING
const TEX_USAGE_CAPTURE = 0x10 | 0x01; // RENDER_ATTACHMENT | COPY_SRC
const TELEMETRY_THROTTLE_MS = 250;

export const MAX_DEVICE_REBUILDS = 2;

export interface VideoPipelineCallbacks {
  onTelemetry: (telemetry: VideoPipelineTelemetry) => void;
  onFallbackToDom: (reason: string) => void;
}

export interface VideoPipelineController {
  updateConfig(config: VideoPipelineConfig): void;
  setVisible(visible: boolean): void;
  redrawPaused(): void;
  resetTemporalHistory(): void;
  captureFrameToCanvas(): Promise<HTMLCanvasElement | null>;
  destroy(): void;
}

type RvfcMeta = { mediaTime?: number };
type RvfcVideoElement = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: RvfcMeta) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
  preservesPitch?: boolean;
};

interface TelemetryPacingMetrics {
  nominalFps: number;
  effectiveFps: number;
  displayHz: number;
  jitterMs: number;
  clockSyncDeltaPct: number;
}

export function createVideoPipeline(
  host: HTMLElement,
  video: HTMLVideoElement,
  initialConfig: VideoPipelineConfig,
  callbacks: VideoPipelineCallbacks,
): VideoPipelineController {
  let config: VideoPipelineConfig = { ...initialConfig };
  let visible = true;
  let destroyed = false;
  let rebuildCount = 0;
  let frameIndex = 0;
  let ingestedFrameSeq = 0;
  let configVersion = 0;

  let canvas: HTMLCanvasElement | null = null;
  let device: GpuDeviceLike | null = null;
  let context: GpuCanvasContextLike | null = null;
  let swapFormat = "bgra8unorm";
  let midFormat: "rgba16float" | "rgba8unorm" = "rgba16float";

  let pDeband: GpuRenderPipelineLike | null = null;
  let pTemporal: GpuRenderPipelineLike | null = null;
  let pScale: GpuRenderPipelineLike | null = null;
  let pPost: GpuRenderPipelineLike | null = null;
  let anime4kStage: Anime4kStage | null = null;
  let generalStage: GeneralEnhanceStage | null = null;
  let linearSampler: unknown = null;
  let blueNoiseTex: GpuTextureLike | null = null;

  let uDeband: GpuBufferLike | null = null;
  let uTemporal: GpuBufferLike | null = null;
  let uScaleH: GpuBufferLike | null = null;
  let uScaleV: GpuBufferLike | null = null;
  let uPost: GpuBufferLike | null = null;

  // 2-slot 源分辨率环缓冲 + 惰性混合纹理 + 缩放中间纹理
  const frameRing: [GpuTextureLike | null, GpuTextureLike | null] = [null, null];
  let currSlot = 0;
  let hasCurrFrame = false;
  let hasPrevFrame = false;
  let mixedTex: GpuTextureLike | null = null;
  let midTex: GpuTextureLike | null = null;
  let dstTex: GpuTextureLike | null = null;
  let allocSrcW = 0;
  let allocSrcH = 0;
  let allocDstW = 0;
  let allocDstH = 0;

  const pacer = createFramePacer(config.probedFps);
  let rvfcHandle = 0;
  let rafHandle = 0;
  let pausedRenderRaf = 0;
  let initInFlight = false;
  let contextUnconfigured = false;
  let cachedHostWidth = Math.max(1, host.clientWidth || 1);
  let cachedHostHeight = Math.max(1, host.clientHeight || 1);
  let lastStructuralKey = "";
  let lastNumericKey = "";
  let lastTelemetryEmitMs = 0;

  let lastPresentedSeq = -1;
  let lastPresentedQAlpha = -1;
  let lastPresentedCfgVer = -1;
  let lastPresentedSizeKey = "";
  let appliedClockRate: number | null = null;

  const debandData = new Float32Array(16);
  const temporalData = new Float32Array(4);
  const scaleHData = new Float32Array(8);
  const scaleVData = new Float32Array(8);
  const postData = new Float32Array(16);

  const restorePlaybackRate = () => {
    if (appliedClockRate === null) return;
    appliedClockRate = null;
    try {
      if (Math.abs(video.playbackRate - config.userPlaybackRate) > 1e-4) {
        video.playbackRate = config.userPlaybackRate;
      }
    } catch {
      /* 忽略 */
    }
  };

  const applyClockSyncRate = (targetRate: number, active: boolean) => {
    if (!active || video.paused) {
      restorePlaybackRate();
      return;
    }
    const v = video as RvfcVideoElement;
    if (Math.abs(targetRate - config.userPlaybackRate) < 1e-5) {
      restorePlaybackRate();
      return;
    }
    if (typeof v.preservesPitch === "boolean" && !v.preservesPitch) {
      v.preservesPitch = true;
    }
    if (appliedClockRate === null || Math.abs(appliedClockRate - targetRate) > 5e-5) {
      appliedClockRate = targetRate;
      video.playbackRate = targetRate;
    }
  };

  const emitTelemetry = (t: VideoPipelineTelemetry, force = false) => {
    const structKey = `${t.backend}|${t.intermediateFormat}|${t.scaleDirection}|${t.activeScaler}|${t.activeEnhance}|${t.sourceWidth}x${t.sourceHeight}|${t.renderWidth}x${t.renderHeight}|${t.debandActive}|${t.ditherActive}|${t.pacingState}|${t.fallbackReason ?? ""}`;
    const numKey = `${t.nominalFps.toFixed(2)}|${t.effectiveFps.toFixed(1)}|${Math.round(t.displayHz)}|${t.jitterMs.toFixed(1)}|${t.clockSyncDeltaPct.toFixed(3)}`;
    const now = performance.now();
    if (force || structKey !== lastStructuralKey) {
      lastStructuralKey = structKey;
      lastNumericKey = numKey;
      lastTelemetryEmitMs = now;
      callbacks.onTelemetry(t);
      return;
    }
    if (numKey !== lastNumericKey && now - lastTelemetryEmitMs >= TELEMETRY_THROTTLE_MS) {
      lastNumericKey = numKey;
      lastTelemetryEmitMs = now;
      callbacks.onTelemetry(t);
    }
  };

  const destroyIntermediates = () => {
    frameRing[0]?.destroy();
    frameRing[1]?.destroy();
    frameRing[0] = null;
    frameRing[1] = null;
    mixedTex?.destroy();
    mixedTex = null;
    midTex?.destroy();
    midTex = null;
    dstTex?.destroy();
    dstTex = null;
    allocSrcW = 0;
    allocSrcH = 0;
    allocDstW = 0;
    allocDstH = 0;
    hasCurrFrame = false;
    hasPrevFrame = false;
  };

  const destroyGpu = () => {
    destroyIntermediates();
    anime4kStage?.destroy();
    generalStage?.destroy();
    anime4kStage = null;
    generalStage = null;
    blueNoiseTex?.destroy();
    blueNoiseTex = null;
    uDeband?.destroy();
    uTemporal?.destroy();
    uScaleH?.destroy();
    uScaleV?.destroy();
    uPost?.destroy();
    uDeband = null;
    uTemporal = null;
    uScaleH = null;
    uScaleV = null;
    uPost = null;
    pDeband = null;
    pTemporal = null;
    pScale = null;
    pPost = null;
    linearSampler = null;
    context = null;
    if (device) {
      try {
        device.destroy();
      } catch {
        /* 忽略重复销毁 */
      }
      device = null;
    }
    if (canvas) {
      canvas.remove();
      canvas = null;
    }
  };

  const stopLoops = () => {
    const v = video as RvfcVideoElement;
    if (rvfcHandle && typeof v.cancelVideoFrameCallback === "function") {
      try {
        v.cancelVideoFrameCallback(rvfcHandle);
      } catch {
        /* 忽略 */
      }
    }
    rvfcHandle = 0;
    if (rafHandle) {
      window.cancelAnimationFrame(rafHandle);
      rafHandle = 0;
    }
    if (pausedRenderRaf) {
      window.cancelAnimationFrame(pausedRenderRaf);
      pausedRenderRaf = 0;
    }
  };

  const isVideoPlaying = (): boolean => !video.paused && !video.ended;

  const syncCanvasSize = (): { cw: number; ch: number } => {
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const cssW = cachedHostWidth;
    const cssH = cachedHostHeight;
    const cw = Math.max(1, Math.round(cssW * dpr));
    const ch = Math.max(1, Math.round(cssH * dpr));
    if (canvas && (canvas.width !== cw || canvas.height !== ch)) {
      canvas.width = cw;
      canvas.height = ch;
    }
    return { cw, ch };
  };

  const releaseEnhanceStagesForConfig = (cfg: VideoPipelineConfig) => {
    if (cfg.superResEngine !== "anime4k" && anime4kStage) {
      anime4kStage.destroy();
      anime4kStage = null;
    }
    if (cfg.superResEngine !== "general" && generalStage) {
      generalStage.destroy();
      generalStage = null;
    }
  };

  const ensureEnhanceStagesForConfig = (cfg: VideoPipelineConfig) => {
    if (!device) return;
    if (cfg.superResEngine === "anime4k" && midFormat === "rgba16float" && !anime4kStage) {
      anime4kStage = createAnime4kStage(device);
    }
    if (cfg.superResEngine === "general" && !generalStage) {
      generalStage = createGeneralEnhanceStage(device, midFormat);
    }
  };

  const ensureSourceRing = (sw: number, sh: number): boolean => {
    if (!device) return false;
    if (frameRing[0] && frameRing[1] && allocSrcW === sw && allocSrcH === sh) {
      return true;
    }
    destroyIntermediates();
    frameRing[0] = device.createTexture({ size: [sw, sh, 1], format: midFormat, usage: TEX_USAGE_INTERMEDIATE });
    frameRing[1] = device.createTexture({ size: [sw, sh, 1], format: midFormat, usage: TEX_USAGE_INTERMEDIATE });
    allocSrcW = sw;
    allocSrcH = sh;
    return true;
  };

  const ensureScaleTargets = (dw: number, dh: number): boolean => {
    if (!device || allocSrcH <= 0) return false;
    if (midTex && dstTex && allocDstW === dw && allocDstH === dh) {
      return true;
    }
    midTex?.destroy();
    dstTex?.destroy();
    midTex = device.createTexture({ size: [dw, allocSrcH, 1], format: midFormat, usage: TEX_USAGE_INTERMEDIATE });
    dstTex = device.createTexture({ size: [dw, dh, 1], format: midFormat, usage: TEX_USAGE_INTERMEDIATE });
    allocDstW = dw;
    allocDstH = dh;
    return true;
  };

  const ensureMixedTex = (sw: number, sh: number): GpuTextureLike | null => {
    if (!device) return null;
    if (mixedTex && allocSrcW === sw && allocSrcH === sh) {
      return mixedTex;
    }
    mixedTex?.destroy();
    mixedTex = device.createTexture({ size: [sw, sh, 1], format: midFormat, usage: TEX_USAGE_INTERMEDIATE });
    return mixedTex;
  };

  const ingestVideoFrame = (
    advanceSlot: boolean,
    nowMs?: number,
    meta?: RvfcMeta,
    sharedEncoder?: ReturnType<GpuDeviceLike["createCommandEncoder"]>,
  ): boolean => {
    if (destroyed || !device || !pDeband || !uDeband || !linearSampler) return false;
    if (typeof device.importExternalTexture !== "function") return false;
    if (video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) return false;

    const sw = video.videoWidth;
    const sh = video.videoHeight;
    if (!ensureSourceRing(sw, sh)) return false;

    const targetSlot = advanceSlot ? (currSlot ^ 1) : currSlot;
    const targetTex = frameRing[targetSlot];
    if (!targetTex) return false;

    const debandIters = config.debandPreset === "off" ? 0 : Math.max(0, Math.min(4, Math.round(config.debandIterations)));
    fillDebandUniform(debandData, config, sw, sh, frameIndex, debandIters);
    device.queue.writeBuffer(uDeband, 0, debandData);

    try {
      const extTex = device.importExternalTexture({ source: video });
      const bgDeband = device.createBindGroup({
        layout: pDeband.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: extTex },
          { binding: 1, resource: linearSampler },
          { binding: 2, resource: { buffer: uDeband } },
        ],
      });
      const encoder = sharedEncoder ?? device.createCommandEncoder();
      const pass1 = encoder.beginRenderPass({
        colorAttachments: [{ view: targetTex.createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
      });
      pass1.setPipeline(pDeband);
      pass1.setBindGroup(0, bgDeband);
      pass1.draw(3);
      pass1.end();
      if (!sharedEncoder) {
        device.queue.submit([encoder.finish()]);
      }

      if (advanceSlot) {
        hasPrevFrame = hasCurrFrame;
        currSlot = targetSlot;
        hasCurrFrame = true;
        ingestedFrameSeq += 1;
        pacer.onVideoFrame(
          typeof nowMs === "number" ? nowMs : performance.now(),
          meta?.mediaTime ?? null,
          config.probedFps,
          config.userPlaybackRate,
        );
      } else {
        hasCurrFrame = true;
        configVersion += 1;
      }
      return true;
    } catch {
      return false;
    }
  };

  const presentFrame = (
    mixAlpha: number,
    pacingState: VideoPacingState,
    metrics: TelemetryPacingMetrics,
    overrideTarget?: GpuTextureLike,
    sharedEncoder?: ReturnType<GpuDeviceLike["createCommandEncoder"]>,
  ): boolean => {
    if (destroyed || !device || !context || !canvas || !pScale || !pPost || !pTemporal) return false;
    if (!uTemporal || !uScaleH || !uScaleV || !uPost || !blueNoiseTex || !linearSampler) return false;
    if (!hasCurrFrame || allocSrcW <= 0 || allocSrcH <= 0) return false;

    const currTex = frameRing[currSlot];
    const prevTex = frameRing[currSlot ^ 1];
    if (!currTex) return false;

    const { cw, ch } = syncCanvasSize();
    const sw = allocSrcW;
    const sh = allocSrcH;
    const draw = computeVideoDrawRect(cw, ch, sw, sh, config.aspectRatio, config.rotation);
    const rotated = config.rotation === 90 || config.rotation === 270;
    const targetTexW = Math.max(1, Math.min(4096, rotated ? draw.height : draw.width));
    const targetTexH = Math.max(1, Math.min(4096, rotated ? draw.width : draw.height));
    const needsScale = targetTexW !== sw || targetTexH !== sh;

    if (needsScale && (!ensureScaleTargets(targetTexW, targetTexH) || !midTex || !dstTex)) {
      return false;
    }

    const isDown = draw.direction === "downscale";
    const kernelId = isDown ? kernelIdOfDownscaler(config.downscaler) : kernelIdOfUpscaler(config.upscaler);
    const activeScalerName = needsScale ? (isDown ? config.downscaler : config.upscaler) : "native";
    const debandIters = config.debandPreset === "off" ? 0 : Math.max(0, Math.min(4, Math.round(config.debandIterations)));
    const flags =
      (config.antiRinging ? 1 : 0) |
      (config.sigmoidUpscaling && !isDown ? 2 : 0) |
      (config.linearDownscaling && isDown ? 4 : 0);

    const isEwa = needsScale && kernelId === 4;
    fillScaleUniforms(scaleHData, scaleVData, sw, sh, targetTexW, targetTexH, kernelId, flags, isEwa);
    device.queue.writeBuffer(uScaleH, 0, scaleHData);
    device.queue.writeBuffer(uScaleV, 0, scaleVData);

    const quantLevels =
      config.ditherDepth === "10"
        ? 1023
        : config.ditherDepth === "8"
          ? 255
          : swapFormat.includes("16") || swapFormat.includes("10")
            ? 1023
            : 255;

    try {
      const encoder = sharedEncoder ?? device.createCommandEncoder();
      const useBlend = !overrideTarget && hasPrevFrame && Boolean(prevTex) && mixAlpha > 0.01 && mixAlpha < 0.99;
      let inputTex: GpuTextureLike = currTex;

      if (useBlend && prevTex) {
        const mTex = ensureMixedTex(sw, sh);
        if (mTex) {
          temporalData[0] = mixAlpha;
          temporalData[1] = Math.max(0.1, Math.min(0.6, config.sceneCutThreshold / 100));
          temporalData[2] = 0;
          temporalData[3] = 0;
          device.queue.writeBuffer(uTemporal, 0, temporalData);

          const bgTemp = device.createBindGroup({
            layout: pTemporal.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: prevTex.createView() },
              { binding: 1, resource: currTex.createView() },
              { binding: 2, resource: linearSampler },
              { binding: 3, resource: { buffer: uTemporal } },
            ],
          });
          const passTemp = encoder.beginRenderPass({
            colorAttachments: [{ view: mTex.createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
          });
          passTemp.setPipeline(pTemporal);
          passTemp.setBindGroup(0, bgTemp);
          passTemp.draw(3);
          passTemp.end();
          inputTex = mTex;
        }
      } else if (!overrideTarget && hasPrevFrame && prevTex && mixAlpha <= 0.01) {
        inputTex = prevTex;
      }

      let finalTex: GpuTextureLike = inputTex;
      let activeEnhanceLabel = "off";
      let enhanceHandledScale = false;
      const outW = needsScale ? targetTexW : sw;
      const outH = needsScale ? targetTexH : sh;

      // 优先走 Anime4K（独立 Compute 管线）或通用增强（FSR 1.0 EASU+RCAS）
      if (config.superResEngine === "anime4k" && midFormat === "rgba16float" && anime4kStage) {
        const a4kOut = anime4kStage.encode(
          encoder,
          inputTex,
          sw,
          sh,
          outW,
          outH,
          config.anime4kMode,
          config.anime4kClampHighlights,
        );
        if (a4kOut) {
          const a4kW = a4kOut.width ?? outW;
          const a4kH = a4kOut.height ?? outH;
          activeEnhanceLabel = anime4kLabelOf(config.anime4kMode);
          if (isDown && needsScale && a4kW === sw && a4kH === sh) {
            // 缩小场景 Anime4K 仅做原分辨率复原，保留标准下采样 Pass 获得更佳抗混叠。
            inputTex = a4kOut;
          } else {
            finalTex = a4kOut;
            enhanceHandledScale = true;
          }
        }
      } else if (config.superResEngine === "general" && generalStage) {
        const plan = resolveGeneralEnhancePlan(
          config.generalEnhanceMode,
          sw,
          sh,
          outW,
          outH,
          config.generalEnhanceStrength,
          config.generalEnhanceClarity,
        );
        if (plan.kind === "fsr_easu_rcas") {
          const fsrOut = generalStage.encodeEasuRcas(
            encoder,
            inputTex,
            linearSampler,
            sw,
            sh,
            outW,
            outH,
            plan.strengthNorm,
          );
          if (fsrOut) {
            finalTex = fsrOut;
            activeEnhanceLabel = plan.label;
            enhanceHandledScale = true;
          }
        }
      }

      if (!enhanceHandledScale) {
        if (needsScale && isEwa && dstTex) {
          const bgEwa = device.createBindGroup({
            layout: pScale.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: inputTex.createView() },
              { binding: 1, resource: linearSampler },
              { binding: 2, resource: { buffer: uScaleH } },
            ],
          });
          const passEwa = encoder.beginRenderPass({
            colorAttachments: [{ view: dstTex.createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
          });
          passEwa.setPipeline(pScale);
          passEwa.setBindGroup(0, bgEwa);
          passEwa.draw(3);
          passEwa.end();
          finalTex = dstTex;
        } else if (needsScale && midTex && dstTex) {
          const bgH = device.createBindGroup({
            layout: pScale.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: inputTex.createView() },
              { binding: 1, resource: linearSampler },
              { binding: 2, resource: { buffer: uScaleH } },
            ],
          });
          const passH = encoder.beginRenderPass({
            colorAttachments: [{ view: midTex.createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
          });
          passH.setPipeline(pScale);
          passH.setBindGroup(0, bgH);
          passH.draw(3);
          passH.end();

          const bgV = device.createBindGroup({
            layout: pScale.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: midTex.createView() },
              { binding: 1, resource: linearSampler },
              { binding: 2, resource: { buffer: uScaleV } },
            ],
          });
          const passV = encoder.beginRenderPass({
            colorAttachments: [{ view: dstTex.createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
          });
          passV.setPipeline(pScale);
          passV.setBindGroup(0, bgV);
          passV.draw(3);
          passV.end();
          finalTex = dstTex;
        }

        // 通用增强后置锐化（FSR RCAS / Adaptive Sharpen + Clarity）
        if (config.superResEngine === "general" && generalStage) {
          const plan = resolveGeneralEnhancePlan(
            config.generalEnhanceMode,
            sw,
            sh,
            outW,
            outH,
            config.generalEnhanceStrength,
            config.generalEnhanceClarity,
          );
          const enhancedOut =
            plan.kind === "fsr_rcas"
              ? generalStage.encodeRcas(encoder, finalTex, linearSampler, outW, outH, plan.strengthNorm)
              : generalStage.encodeAdaptiveSharpen(
                  encoder,
                  finalTex,
                  linearSampler,
                  outW,
                  outH,
                  plan.strengthNorm,
                  plan.clarityNorm,
                );
          if (enhancedOut) {
            finalTex = enhancedOut;
            activeEnhanceLabel = plan.label;
          }
        }
      }

      const finalTexW = finalTex.width ?? outW;
      const finalTexH = finalTex.height ?? outH;
      fillPostUniform(
        postData,
        config,
        draw,
        cw,
        ch,
        finalTexW,
        finalTexH,
        frameIndex,
        quantLevels,
      );
      device.queue.writeBuffer(uPost, 0, postData);

      const bgPost = device.createBindGroup({
        layout: pPost.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: finalTex.createView() },
          { binding: 1, resource: linearSampler },
          { binding: 2, resource: blueNoiseTex.createView() },
          { binding: 3, resource: { buffer: uPost } },
        ],
      });
      const outTex = overrideTarget ?? context.getCurrentTexture();
      const passPost = encoder.beginRenderPass({
        colorAttachments: [{ view: outTex.createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
      });
      passPost.setPipeline(pPost);
      passPost.setBindGroup(0, bgPost);
      passPost.draw(3);
      passPost.end();

      device.queue.submit([encoder.finish()]);
      if (!overrideTarget) {
        frameIndex = (frameIndex + 1) % 65536;
        lastPresentedSeq = ingestedFrameSeq;
        lastPresentedQAlpha = Math.round(mixAlpha * 256);
        lastPresentedCfgVer = configVersion;
        lastPresentedSizeKey = `${cw}x${ch}`;
      }

      emitTelemetry({
        backend: "webgpu",
        intermediateFormat: midFormat,
        scaleDirection: draw.direction,
        activeScaler: activeScalerName,
        activeEnhance: activeEnhanceLabel,
        sourceWidth: sw,
        sourceHeight: sh,
        renderWidth: draw.width,
        renderHeight: draw.height,
        debandActive: debandIters > 0,
        ditherActive: config.ditherMode === "off" ? "off" : `${config.ditherMode}-${quantLevels === 1023 ? "10b" : "8b"}`,
        nominalFps: metrics.nominalFps,
        effectiveFps: metrics.effectiveFps,
        displayHz: metrics.displayHz,
        jitterMs: metrics.jitterMs,
        pacingState,
        clockSyncDeltaPct: metrics.clockSyncDeltaPct,
      });
      return true;
    } catch {
      return false;
    }
  };

  const zeroMetrics = (): TelemetryPacingMetrics => {
    const s = pacer.sampleDisplayTick(performance.now(), "off", config.userPlaybackRate, false);
    return {
      nominalFps: s.nominalFps,
      effectiveFps: s.effectiveFps,
      displayHz: s.displayHz,
      jitterMs: s.jitterMs,
      clockSyncDeltaPct: 0,
    };
  };

  const redrawSingleFrame = () => {
    if (destroyed || !visible || !device || !needsGpuPipeline(config)) return;
    if (config.framePacingMode === "off" && typeof device.createCommandEncoder === "function") {
      const sharedEncoder = device.createCommandEncoder();
      if (!ingestVideoFrame(false, undefined, undefined, sharedEncoder)) return;
      if (!presentFrame(1, "off", zeroMetrics(), undefined, sharedEncoder)) {
        // Fallback: commit nothing invalid
      }
      return;
    }
    if (!ingestVideoFrame(false)) return;
    presentFrame(1, config.framePacingMode === "off" ? "off" : "locked", zeroMetrics());
  };

  const scheduleSinglePausedRender = () => {
    if (destroyed || !visible || !device || !needsGpuPipeline(config)) return;
    if (pausedRenderRaf) return;
    pausedRenderRaf = window.requestAnimationFrame(() => {
      pausedRenderRaf = 0;
      if (destroyed || !visible || !device || !needsGpuPipeline(config)) return;
      redrawSingleFrame();
    });
  };

  const startRafLoopIfNeeded = () => {
    if (destroyed || !visible || !device || !needsGpuPipeline(config)) return;
    if (config.framePacingMode === "off") {
      restorePlaybackRate();
      return;
    }
    if (!isVideoPlaying()) {
      if (rafHandle) {
        window.cancelAnimationFrame(rafHandle);
        rafHandle = 0;
      }
      restorePlaybackRate();
      return;
    }
    if (rafHandle) return;
    const tick = (now: number) => {
      rafHandle = 0;
      if (
        destroyed ||
        !visible ||
        !device ||
        !needsGpuPipeline(config) ||
        config.framePacingMode === "off" ||
        !isVideoPlaying()
      ) {
        restorePlaybackRate();
        return;
      }
      const sample = pacer.sampleDisplayTick(
        now,
        config.framePacingMode,
        config.userPlaybackRate,
        config.audioClockSync,
      );
      applyClockSyncRate(sample.clockSyncRate, config.audioClockSync && !video.paused);

      const { cw, ch } = syncCanvasSize();
      const sizeKey = `${cw}x${ch}`;
      const qAlpha = Math.round(sample.mixAlpha * 256);
      if (
        hasCurrFrame &&
        (ingestedFrameSeq !== lastPresentedSeq ||
          qAlpha !== lastPresentedQAlpha ||
          configVersion !== lastPresentedCfgVer ||
          sizeKey !== lastPresentedSizeKey)
      ) {
        presentFrame(sample.mixAlpha, sample.pacingState, sample);
      }
      rafHandle = window.requestAnimationFrame(tick);
    };
    rafHandle = window.requestAnimationFrame(tick);
  };

  const scheduleNextRvfc = () => {
    if (destroyed || !visible || !device || !needsGpuPipeline(config) || !isVideoPlaying()) return;
    const v = video as RvfcVideoElement;
    if (typeof v.requestVideoFrameCallback === "function") {
      rvfcHandle = v.requestVideoFrameCallback((now, meta) => {
        rvfcHandle = 0;
        if (config.framePacingMode === "off") {
          const sharedEncoder = device?.createCommandEncoder();
          const ok = ingestVideoFrame(true, now, meta, sharedEncoder);
          if (ok && sharedEncoder) {
            presentFrame(1, "off", zeroMetrics(), undefined, sharedEncoder);
          }
        } else {
          ingestVideoFrame(true, now, meta);
        }
        scheduleNextRvfc();
      });
    } else if (!rafHandle) {
      rafHandle = window.requestAnimationFrame((now) => {
        rafHandle = 0;
        if (ingestVideoFrame(true, now)) {
          presentFrame(1, config.framePacingMode === "off" ? "off" : "locked", zeroMetrics());
        }
        scheduleNextRvfc();
      });
    }
  };

  const startLoops = () => {
    if (!isVideoPlaying()) return;
    scheduleNextRvfc();
    startRafLoopIfNeeded();
  };

  const onVideoPlay = () => {
    if (!visible || destroyed || !device || !needsGpuPipeline(config)) return;
    startLoops();
  };
  const onVideoPauseOrEnd = () => {
    stopLoops();
    restorePlaybackRate();
  };
  const onVideoSeekOrData = () => {
    if (!visible || destroyed || !device || !needsGpuPipeline(config)) return;
    if (!isVideoPlaying()) {
      scheduleSinglePausedRender();
    }
  };
  video.addEventListener("play", onVideoPlay);
  video.addEventListener("pause", onVideoPauseOrEnd);
  video.addEventListener("ended", onVideoPauseOrEnd);
  video.addEventListener("seeked", onVideoSeekOrData);
  video.addEventListener("loadeddata", onVideoSeekOrData);

  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver((entries) => {
          const rect = entries[0]?.contentRect;
          const nextW = Math.max(1, Math.round(rect ? rect.width : host.clientWidth || 1));
          const nextH = Math.max(1, Math.round(rect ? rect.height : host.clientHeight || 1));
          if (nextW === cachedHostWidth && nextH === cachedHostHeight) return;
          cachedHostWidth = nextW;
          cachedHostHeight = nextH;
          if (visible && device && needsGpuPipeline(config) && !isVideoPlaying()) {
            scheduleSinglePausedRender();
          }
        })
      : null;
  resizeObserver?.observe(host);

  const detachObserversAndVideo = () => {
    resizeObserver?.disconnect();
    video.removeEventListener("play", onVideoPlay);
    video.removeEventListener("pause", onVideoPauseOrEnd);
    video.removeEventListener("ended", onVideoPauseOrEnd);
    video.removeEventListener("seeked", onVideoSeekOrData);
    video.removeEventListener("loadeddata", onVideoSeekOrData);
  };

  const fallbackToDom = (reason: string) => {
    stopLoops();
    restorePlaybackRate();
    destroyGpu();
    emitTelemetry({ ...EMPTY_VIDEO_TELEMETRY, backend: "dom-fallback", fallbackReason: reason }, true);
    callbacks.onFallbackToDom(reason);
  };

  const initGpu = async () => {
    if (destroyed || initInFlight || device || !needsGpuPipeline(config)) return;
    const gpu = gpuOf(globalThis.navigator);
    if (!gpu) {
      fallbackToDom("no-webgpu-api");
      return;
    }
    initInFlight = true;
    try {
      const adapter = await requestPreferredAdapter(gpu, "high_performance");
      if (!adapter || destroyed) {
        if (!destroyed) fallbackToDom("no-adapter");
        return;
      }
      const dev = await adapter.requestDevice();
      if (destroyed) {
        dev.destroy();
        return;
      }
      if (typeof dev.importExternalTexture !== "function") {
        dev.destroy();
        fallbackToDom("no-external-texture");
        return;
      }

      const el = document.createElement("canvas");
      el.className = "player-gpu-canvas";
      const ctx = el.getContext("webgpu") as unknown as GpuCanvasContextLike | null;
      if (!ctx) {
        dev.destroy();
        fallbackToDom("no-webgpu-context");
        return;
      }

      const fmt = gpu.getPreferredCanvasFormat();
      ctx.configure({ device: dev, format: fmt, alphaMode: "opaque" });

      const buildPipelines = (interFmt: "rgba16float" | "rgba8unorm") => {
        const mDeband = dev.createShaderModule({ code: DEBAND_COLOR_WGSL });
        const mTemporal = dev.createShaderModule({ code: TEMPORAL_WGSL });
        const mScale = dev.createShaderModule({ code: SCALE_WGSL });
        const mPost = dev.createShaderModule({ code: POST_WGSL });
        return {
          pp1: dev.createRenderPipeline({
            layout: "auto",
            vertex: { module: mDeband, entryPoint: "vs" },
            fragment: { module: mDeband, entryPoint: "fs", targets: [{ format: interFmt }] },
            primitive: { topology: "triangle-list" },
          }),
          ppT: dev.createRenderPipeline({
            layout: "auto",
            vertex: { module: mTemporal, entryPoint: "vs" },
            fragment: { module: mTemporal, entryPoint: "fs", targets: [{ format: interFmt }] },
            primitive: { topology: "triangle-list" },
          }),
          pp2: dev.createRenderPipeline({
            layout: "auto",
            vertex: { module: mScale, entryPoint: "vs" },
            fragment: { module: mScale, entryPoint: "fs", targets: [{ format: interFmt }] },
            primitive: { topology: "triangle-list" },
          }),
          pp3: dev.createRenderPipeline({
            layout: "auto",
            vertex: { module: mPost, entryPoint: "vs" },
            fragment: { module: mPost, entryPoint: "fs", targets: [{ format: fmt }] },
            primitive: { topology: "triangle-list" },
          }),
        };
      };

      let chosenFmt: "rgba16float" | "rgba8unorm" = "rgba16float";
      let pipelines: ReturnType<typeof buildPipelines>;
      try {
        pipelines = buildPipelines("rgba16float");
      } catch {
        chosenFmt = "rgba8unorm";
        pipelines = buildPipelines("rgba8unorm");
      }

      const sampler = dev.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
      const lut = generateBlueNoise64();
      const lutTex = dev.createTexture({ size: [64, 64, 1], format: "r32float", usage: TEX_USAGE_LUT });
      dev.queue.writeTexture({ texture: lutTex }, lut, { bytesPerRow: 64 * 4, rowsPerImage: 64 }, { width: 64, height: 64 });

      host.appendChild(el);
      canvas = el;
      device = dev;
      context = ctx;
      swapFormat = fmt;
      midFormat = chosenFmt;
      pDeband = pipelines.pp1;
      pTemporal = pipelines.ppT;
      pScale = pipelines.pp2;
      pPost = pipelines.pp3;
      anime4kStage = chosenFmt === "rgba16float" ? createAnime4kStage(dev) : null;
      generalStage = createGeneralEnhanceStage(dev, chosenFmt);
      linearSampler = sampler;
      blueNoiseTex = lutTex;
      uDeband = dev.createBuffer({ size: 64, usage: BUFFER_UNIFORM_DST });
      uTemporal = dev.createBuffer({ size: 16, usage: BUFFER_UNIFORM_DST });
      uScaleH = dev.createBuffer({ size: 32, usage: BUFFER_UNIFORM_DST });
      uScaleV = dev.createBuffer({ size: 32, usage: BUFFER_UNIFORM_DST });
      uPost = dev.createBuffer({ size: 64, usage: BUFFER_UNIFORM_DST });

      void dev.lost.then((info) => {
        if (destroyed || info?.reason === "destroyed") return;
        stopLoops();
        restorePlaybackRate();
        destroyGpu();
        if (rebuildCount < MAX_DEVICE_REBUILDS) {
          rebuildCount += 1;
          void initGpu();
        } else {
          fallbackToDom(info?.message ?? info?.reason ?? "device-lost");
        }
      });

      redrawSingleFrame();
      startLoops();
    } catch (err) {
      if (!destroyed) {
        fallbackToDom(err instanceof Error ? err.message : "init-failed");
      }
    } finally {
      initInFlight = false;
    }
  };

  if (!needsGpuPipeline(config)) {
    emitTelemetry({ ...EMPTY_VIDEO_TELEMETRY, backend: "dom-passthrough" }, true);
  } else {
    void initGpu();
  }

  return {
    updateConfig(next: VideoPipelineConfig) {
      const prevNeedsGpu = needsGpuPipeline(config);
      const nextNeedsGpu = needsGpuPipeline(next);
      const prevPacing = config.framePacingMode;
      const prevSync = config.audioClockSync;
      config = { ...next };
      configVersion += 1;
      if (!nextNeedsGpu) {
        stopLoops();
        restorePlaybackRate();
        destroyGpu();
        emitTelemetry({ ...EMPTY_VIDEO_TELEMETRY, backend: "dom-passthrough" }, true);
        return;
      }
      if (!prevNeedsGpu || (!device && !initInFlight)) {
        rebuildCount = 0;
        void initGpu();
        return;
      }
      if (!next.audioClockSync && prevSync) {
        restorePlaybackRate();
      }
      if (next.framePacingMode === "off" && prevPacing !== "off") {
        if (rafHandle) {
          window.cancelAnimationFrame(rafHandle);
          rafHandle = 0;
        }
        restorePlaybackRate();
      } else if (next.framePacingMode !== "off" && prevPacing === "off") {
        startRafLoopIfNeeded();
      }
      releaseEnhanceStagesForConfig(next);
      ensureEnhanceStagesForConfig(next);
      scheduleSinglePausedRender();
    },
    setVisible(nextVisible: boolean) {
      if (visible === nextVisible) return;
      visible = nextVisible;
      if (!visible) {
        stopLoops();
        restorePlaybackRate();
        destroyIntermediates();
        anime4kStage?.destroy();
        generalStage?.destroy();
        anime4kStage = null;
        generalStage = null;
        if (context) {
          try {
            (context as unknown as { unconfigure?: () => void }).unconfigure?.();
            contextUnconfigured = true;
          } catch {
            /* 忽略反配置异常 */
          }
        }
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
        }
      } else if (device && needsGpuPipeline(config)) {
        if (context && contextUnconfigured) {
          try {
            context.configure({ device, format: swapFormat, alphaMode: "opaque" });
            contextUnconfigured = false;
          } catch {
            /* 忽略 */
          }
        }
        ensureEnhanceStagesForConfig(config);
        syncCanvasSize();
        if (isVideoPlaying()) {
          startLoops();
        } else {
          scheduleSinglePausedRender();
        }
      }
    },
    redrawPaused() {
      if (device && visible && needsGpuPipeline(config) && !isVideoPlaying()) {
        scheduleSinglePausedRender();
      }
    },
    resetTemporalHistory() {
      hasPrevFrame = false;
      lastPresentedSeq = -1;
      pacer.reset(config.probedFps);
      restorePlaybackRate();
    },
    async captureFrameToCanvas(): Promise<HTMLCanvasElement | null> {
      if (destroyed || !device || !canvas || !needsGpuPipeline(config)) return null;
      const w = canvas.width;
      const h = canvas.height;
      if (w <= 0 || h <= 0) return null;
      const bytesPerRow = Math.ceil((w * 4) / 256) * 256;
      const capTex = device.createTexture({ size: [w, h, 1], format: swapFormat, usage: TEX_USAGE_CAPTURE });
      const readBuf = device.createBuffer({ size: bytesPerRow * h, usage: BUFFER_MAP_READ_DST });
      try {
        if (!hasCurrFrame && !ingestVideoFrame(false)) {
          return null;
        }
        if (!presentFrame(1, config.framePacingMode === "off" ? "off" : "locked", zeroMetrics(), capTex)) {
          return null;
        }
        const encoder = device.createCommandEncoder();
        encoder.copyTextureToBuffer({ texture: capTex }, { buffer: readBuf, bytesPerRow }, { width: w, height: h });
        device.queue.submit([encoder.finish()]);
        await readBuf.mapAsync(1);
        const mapped = new Uint8Array(readBuf.getMappedRange());
        const outCanvas = document.createElement("canvas");
        outCanvas.width = w;
        outCanvas.height = h;
        const ctx2d = outCanvas.getContext("2d");
        if (!ctx2d) return null;
        const imgData = ctx2d.createImageData(w, h);
        const isBgra = swapFormat.startsWith("bgra");
        for (let y = 0; y < h; y += 1) {
          const srcRow = y * bytesPerRow;
          const dstRow = y * w * 4;
          if (isBgra) {
            for (let x = 0; x < w; x += 1) {
              const si = srcRow + x * 4;
              const di = dstRow + x * 4;
              imgData.data[di] = mapped[si + 2];
              imgData.data[di + 1] = mapped[si + 1];
              imgData.data[di + 2] = mapped[si];
              imgData.data[di + 3] = 255;
            }
          } else {
            imgData.data.set(mapped.subarray(srcRow, srcRow + w * 4), dstRow);
          }
        }
        ctx2d.putImageData(imgData, 0, 0);
        return outCanvas;
      } catch {
        return null;
      } finally {
        try {
          readBuf.unmap();
        } catch {
          /* 忽略 */
        }
        readBuf.destroy();
        capTex.destroy();
      }
    },
    destroy() {
      destroyed = true;
      detachObserversAndVideo();
      stopLoops();
      restorePlaybackRate();
      destroyGpu();
    },
  };
}