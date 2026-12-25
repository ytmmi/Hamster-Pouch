/**
 * WebGPU 浮点视频渲染管线类型定义（纯类型，零 DOM / WebGPU 依赖）。
 * 供 `render/video/`、`panels/player/playerSettings.ts` 与单元测试共用。
 */

export type VideoQualityPreset = "high" | "balanced" | "passthrough" | "custom";
export type VideoDecodeMode = "auto" | "hw" | "sw";
export type VideoDeinterlaceMode = "auto" | "off" | "on" | "bob";
export type VideoDebandPreset = "off" | "light" | "medium" | "strong" | "custom";
export type VideoUpscaler = "bilinear" | "bicubic" | "lanczos2" | "lanczos3" | "ewa_lanczos";
export type VideoDownscaler = "hermite" | "mitchell" | "lanczos2";
export type VideoColorRangeMode = "auto" | "limited" | "full";
export type VideoDitherMode = "blue_noise" | "ign_tpdf" | "ordered" | "off";
export type VideoDitherDepth = "auto" | "8" | "10";
export type VideoSuperResEngine = "off" | "anime4k" | "general";
export type VideoAnime4kMode = "modeA" | "modeB" | "modeC" | "modeAA" | "modeBB" | "modeCA";
export type VideoGeneralEnhanceMode = "auto" | "fsr" | "detail";
export type VideoFramePacingMode = "oversample_auto" | "cadence_lock" | "off";
export type VideoPacingState = "off" | "bypass" | "locked" | "blending";
export type VideoAspectMode = "contain" | "cover" | "fill" | "16:9" | "4:3" | "original";
export type VideoRotationDeg = 0 | 90 | 180 | 270;

export interface VideoPipelineConfig {
  qualityPreset: VideoQualityPreset;
  // 去色带（源分辨率空间，缩放前）
  debandPreset: VideoDebandPreset;
  debandIterations: number;
  debandThreshold: number;
  debandRange: number;
  debandGrain: number;
  // 色彩范围与 16-bit 浮点调色
  colorRange: VideoColorRangeMode;
  sourceColorRange: string | null;
  enhanceEnabled: boolean;
  brightness: number;
  contrast: number;
  saturation: number;
  hue: number;
  gamma: number;
  sharpen: number;
  // 视频增强（Anime4K / 通用增强 FSR 1.0 & Adaptive Sharpen）
  superResEngine: VideoSuperResEngine;
  anime4kMode: VideoAnime4kMode;
  anime4kClampHighlights: boolean;
  generalEnhanceMode: VideoGeneralEnhanceMode;
  generalEnhanceStrength: number;
  generalEnhanceClarity: number;
  // 缩放
  upscaler: VideoUpscaler;
  downscaler: VideoDownscaler;
  antiRinging: boolean;
  sigmoidUpscaling: boolean;
  linearDownscaling: boolean;
  // 抖动
  ditherMode: VideoDitherMode;
  ditherDepth: VideoDitherDepth;
  // 插帧对齐（帧节拍稳定）与音频时钟微同步
  framePacingMode: VideoFramePacingMode;
  sceneCutThreshold: number;
  audioClockSync: boolean;
  probedFps: number | null;
  userPlaybackRate: number;
  // 几何
  aspectRatio: VideoAspectMode;
  rotation: VideoRotationDeg;
  flipH: boolean;
  flipV: boolean;
}

export type VideoPipelineBackend = "webgpu" | "dom-passthrough" | "dom-fallback";
export type VideoScaleDirection = "upscale" | "downscale" | "native";

export interface VideoPipelineTelemetry {
  backend: VideoPipelineBackend;
  intermediateFormat: "rgba16float" | "rgba8unorm" | "none";
  scaleDirection: VideoScaleDirection;
  activeScaler: string;
  activeEnhance: string;
  sourceWidth: number;
  sourceHeight: number;
  renderWidth: number;
  renderHeight: number;
  debandActive: boolean;
  ditherActive: string;
  nominalFps: number;
  effectiveFps: number;
  displayHz: number;
  jitterMs: number;
  pacingState: VideoPacingState;
  clockSyncDeltaPct: number;
  fallbackReason?: string;
}

export const EMPTY_VIDEO_TELEMETRY: VideoPipelineTelemetry = {
  backend: "dom-passthrough",
  intermediateFormat: "none",
  scaleDirection: "native",
  activeScaler: "none",
  activeEnhance: "off",
  sourceWidth: 0,
  sourceHeight: 0,
  renderWidth: 0,
  renderHeight: 0,
  debandActive: false,
  ditherActive: "off",
  nominalFps: 0,
  effectiveFps: 0,
  displayHz: 0,
  jitterMs: 0,
  pacingState: "off",
  clockSyncDeltaPct: 0,
};
