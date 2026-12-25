/**
 * 从 `PlayerSettings` 与当前媒体轨道/几何态组装 `VideoPipelineConfig`。
 * 从 `MediaPlayerPanel.tsx` 抽离以守住单文件 1200 行上限。
 */

import type { VideoPipelineConfig } from "../../render/video/types";
import type { PlayerRotation } from "./playerSettings";
import type { PlayerSettings } from "./usePlayerSettings";

export interface BuildVideoPipelineConfigInput {
  settings: PlayerSettings;
  sourceColorRange: string | null;
  probedFps: number | null;
  rotation: PlayerRotation;
  flipH: boolean;
  flipV: boolean;
}

export function buildVideoPipelineConfig({
  settings,
  sourceColorRange,
  probedFps,
  rotation,
  flipH,
  flipV,
}: BuildVideoPipelineConfigInput): VideoPipelineConfig {
  return {
    qualityPreset: settings.qualityPreset,
    debandPreset: settings.debandPreset,
    debandIterations: settings.debandIterations,
    debandThreshold: settings.debandThreshold,
    debandRange: settings.debandRange,
    debandGrain: settings.debandGrain,
    colorRange: settings.colorRange,
    sourceColorRange,
    enhanceEnabled: settings.videoEnhanceEnabled,
    brightness: settings.brightness,
    contrast: settings.contrast,
    saturation: settings.saturation,
    hue: settings.hue,
    gamma: settings.gamma,
    sharpen: settings.sharpen,
    superResEngine: settings.superResEngine,
    anime4kMode: settings.anime4kMode,
    anime4kClampHighlights: settings.anime4kClampHighlights,
    generalEnhanceMode: settings.generalEnhanceMode,
    generalEnhanceStrength: settings.generalEnhanceStrength,
    generalEnhanceClarity: settings.generalEnhanceClarity,
    upscaler: settings.upscaler,
    downscaler: settings.downscaler,
    antiRinging: settings.antiRinging,
    sigmoidUpscaling: settings.sigmoidUpscaling,
    linearDownscaling: settings.linearDownscaling,
    ditherMode: settings.ditherMode,
    ditherDepth: settings.ditherDepth,
    framePacingMode: settings.framePacingMode,
    sceneCutThreshold: settings.sceneCutThreshold,
    audioClockSync: settings.audioClockSync,
    probedFps,
    userPlaybackRate: settings.playbackRate,
    aspectRatio: settings.aspectRatio,
    rotation,
    flipH,
    flipV,
  };
}
