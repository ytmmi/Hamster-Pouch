/**
 * WebGPU 视频渲染管线 uniform 打包与核 ID 映射纯函数（从 `videoPipeline.ts` 拆出，保持主控制器精简）。
 */

import type { VideoDownscaler, VideoPipelineConfig, VideoUpscaler } from "./types";

export function kernelIdOfUpscaler(scaler: VideoUpscaler): number {
  switch (scaler) {
    case "bilinear": return 0;
    case "bicubic": return 1;
    case "lanczos2": return 2;
    case "lanczos3": return 3;
    case "ewa_lanczos": return 4;
  }
}

export function kernelIdOfDownscaler(scaler: VideoDownscaler): number {
  switch (scaler) {
    case "hermite": return 5;
    case "mitchell": return 6;
    case "lanczos2": return 2;
  }
}

export function ditherModeIdOf(mode: VideoPipelineConfig["ditherMode"]): number {
  switch (mode) {
    case "blue_noise": return 1;
    case "ign_tpdf": return 2;
    case "ordered": return 3;
    case "off": return 0;
  }
}

export function colorRangeModeOf(cfg: VideoPipelineConfig): number {
  if (cfg.colorRange === "limited") return 1;
  if (cfg.colorRange === "full") return 2;
  return 0;
}

export function rotationStepsOf(deg: VideoPipelineConfig["rotation"]): number {
  if (deg === 90) return 1;
  if (deg === 180) return 2;
  if (deg === 270) return 3;
  return 0;
}

export function fillDebandUniform(
  out: Float32Array,
  cfg: VideoPipelineConfig,
  sw: number,
  sh: number,
  frameIndex: number,
  debandIters: number,
): void {
  out[0] = sw;
  out[1] = sh;
  out[2] = frameIndex;
  out[3] = debandIters;
  out[4] = cfg.debandThreshold / 255;
  out[5] = cfg.debandRange;
  out[6] = cfg.debandGrain / 512;
  out[7] = colorRangeModeOf(cfg);
  out[8] = cfg.brightness / 100;
  out[9] = cfg.contrast / 100;
  out[10] = cfg.saturation / 100;
  out[11] = (cfg.hue * Math.PI) / 180;
  out[12] = Math.max(0.25, Math.min(4, 100 / Math.max(25, cfg.gamma)));
  out[13] = cfg.enhanceEnabled ? 1 : 0;
  out[14] = 0;
  out[15] = 0;
}

export function fillScaleUniforms(
  outH: Float32Array,
  outV: Float32Array,
  sw: number,
  sh: number,
  targetTexW: number,
  targetTexH: number,
  kernelId: number,
  flags: number,
  isEwa: boolean,
): void {
  outH[0] = sw;
  outH[1] = sh;
  outH[2] = targetTexW;
  outH[3] = isEwa ? targetTexH : sh;
  outH[4] = 1;
  outH[5] = 0;
  outH[6] = kernelId;
  outH[7] = flags;

  outV[0] = targetTexW;
  outV[1] = sh;
  outV[2] = targetTexW;
  outV[3] = targetTexH;
  outV[4] = 0;
  outV[5] = 1;
  outV[6] = kernelId;
  outV[7] = flags;
}

export function fillPostUniform(
  out: Float32Array,
  cfg: VideoPipelineConfig,
  draw: { x: number; y: number; width: number; height: number },
  cw: number,
  ch: number,
  srcTexW: number,
  srcTexH: number,
  frameIndex: number,
  quantLevels: number,
): void {
  out[0] = draw.x / cw;
  out[1] = draw.y / ch;
  out[2] = draw.width / cw;
  out[3] = draw.height / ch;
  out[4] = cw;
  out[5] = ch;
  out[6] = frameIndex;
  out[7] = rotationStepsOf(cfg.rotation);
  out[8] = cfg.flipH ? 1 : 0;
  out[9] = cfg.flipV ? 1 : 0;
  out[10] = cfg.enhanceEnabled ? Math.max(0, Math.min(1, cfg.sharpen / 100)) : 0;
  out[11] = ditherModeIdOf(cfg.ditherMode);
  out[12] = quantLevels;
  out[13] = srcTexW;
  out[14] = srcTexH;
  out[15] = 0;
}