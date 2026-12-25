/**
 * 视频增强管线激活判定与通用增强路由纯函数（零 DOM / WebGPU / 着色器依赖）。
 */

import type { VideoGeneralEnhanceMode, VideoPipelineConfig } from "./types";

export function needsGpuPipeline(
  cfg: Pick<VideoPipelineConfig, "qualityPreset" | "superResEngine">,
): boolean {
  return cfg.qualityPreset !== "passthrough" || cfg.superResEngine !== "off";
}

export type GeneralEnhancePlanKind = "fsr_easu_rcas" | "fsr_rcas" | "adaptive_sharpen";

export interface GeneralEnhancePlan {
  kind: GeneralEnhancePlanKind;
  label: string;
  usesEasu: boolean;
  strengthNorm: number;
  clarityNorm: number;
}

/**
 * 按用户模式与缩放倍率决策通用增强执行路径：
 * - `auto`：放大 → `FSR 1.0 (EASU+RCAS)`；等比/缩小 → `Adaptive Sharpen`；
 * - `fsr`：放大 → `FSR 1.0 (EASU+RCAS)`；等比/缩小 → `FSR RCAS`；
 * - `detail`：任意倍率 → `Adaptive Sharpen`（常规缩放后执行自适应锐化 + 微对比度）。
 */
export function resolveGeneralEnhancePlan(
  mode: VideoGeneralEnhanceMode,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  strength: number,
  clarity: number,
): GeneralEnhancePlan {
  const isUpscale = dstW > srcW || dstH > srcH;
  const strengthNorm = Math.max(0, Math.min(1, strength / 100));
  const clarityNorm = Math.max(0, Math.min(1, clarity / 100));

  if (mode === "fsr") {
    return isUpscale
      ? {
          kind: "fsr_easu_rcas",
          label: "FSR 1.0 (EASU+RCAS)",
          usesEasu: true,
          strengthNorm,
          clarityNorm,
        }
      : {
          kind: "fsr_rcas",
          label: "FSR RCAS",
          usesEasu: false,
          strengthNorm,
          clarityNorm,
        };
  }

  if (mode === "detail") {
    return {
      kind: "adaptive_sharpen",
      label: "Adaptive Sharpen",
      usesEasu: false,
      strengthNorm,
      clarityNorm,
    };
  }

  return isUpscale
    ? {
        kind: "fsr_easu_rcas",
        label: "FSR 1.0 (EASU+RCAS)",
        usesEasu: true,
        strengthNorm,
        clarityNorm,
      }
    : {
        kind: "adaptive_sharpen",
        label: "Adaptive Sharpen",
        usesEasu: false,
        strengthNorm,
        clarityNorm,
      };
}
