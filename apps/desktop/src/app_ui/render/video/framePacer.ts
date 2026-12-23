/**
 * 纯函数帧节拍对齐（Frame Pacing）与音频时钟微同步核心（零 DOM / WebGPU 依赖）。
 *
 * 设计目标（非 24→60 光流/AI 补帧）：
 * - 对齐视频帧数波动与 VSync 边界（如 22→24fps 卡顿抖动、23.976fps @ 60Hz pulldown）；
 * - `oversample_auto`：参考 mpv `tscale=oversample`，仅在 VSync 跨越合成帧边界时混合前后两帧，
 *   并在显示刷新率为视频帧率整数倍且低抖动时自动旁路（`bypass`）；
 * - `cadence_lock`：均匀节拍锁定释放，混合权重严格为 0 或 1（绝不混合像素）；
 * - `computeAudioClockRate`：仅在 1x 播放且刷新率与帧率接近整数倍（≤ 0.2%）时微调 ±0.1%。
 */

import type { VideoFramePacingMode, VideoPacingState } from "./types";

export const STANDARD_FPS = [
  23.976023976,
  24,
  25,
  29.97002997,
  30,
  48,
  50,
  59.94005994,
  60,
] as const;

export const STANDARD_DISPLAY_HZ = [
  48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 180, 240,
] as const;

const MAX_MEDIA_DELTAS = 16;
const MAX_WALL_DELTAS = 16;
const MAX_RAF_DELTAS = 12;

function medianOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function meanOf(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i];
  }
  return sum / values.length;
}

function snapToStandardFps(fps: number): number | null {
  let best: number | null = null;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (let i = 0; i < STANDARD_FPS.length; i += 1) {
    const std = STANDARD_FPS[i];
    const relDiff = Math.abs(fps - std) / std;
    if (relDiff <= 0.04 && relDiff < bestDiff) {
      bestDiff = relDiff;
      best = std;
    }
  }
  return best;
}

/**
 * 将实测帧率吸附到标准节拍（优先参考 ffprobe 标称帧率以锚定 22fps 波动回 24fps）。
 */
export function snapNominalFps(measuredFps: number, probedFps?: number | null): number {
  const validProbed =
    typeof probedFps === "number" && Number.isFinite(probedFps) && probedFps > 10 && probedFps <= 240
      ? (snapToStandardFps(probedFps) ?? probedFps)
      : null;

  const validMeasured = Number.isFinite(measuredFps) && measuredFps > 0 ? measuredFps : 0;

  if (validProbed !== null) {
    if (validMeasured <= 0 || Math.abs(validMeasured - validProbed) / validProbed <= 0.15) {
      return validProbed;
    }
  }

  if (validMeasured > 0) {
    const snapped = snapToStandardFps(validMeasured);
    if (snapped !== null) return snapped;
    return Math.max(1, Math.min(240, validMeasured));
  }

  return 24;
}

/** 将实测 rAF 刷新率吸附到常见显示器刷新率。 */
export function snapDisplayHz(measuredHz: number): number {
  if (!Number.isFinite(measuredHz) || measuredHz < 20 || measuredHz > 480) {
    return 60;
  }
  for (let i = 0; i < STANDARD_DISPLAY_HZ.length; i += 1) {
    const std = STANDARD_DISPLAY_HZ[i];
    if (Math.abs(measuredHz - std) / std <= 0.035) {
      return std;
    }
  }
  return Math.round(measuredHz);
}

/**
 * 计算音频时钟微同步倍速（±0.1% 限幅），仅在用户倍速为 1x 且刷新率/帧率接近整数倍（≤ 0.2%）时生效。
 */
export function computeAudioClockRate(
  userRate: number,
  nominalFps: number,
  displayHz: number,
  enabled: boolean,
): { rate: number; deltaPct: number } {
  if (
    !enabled ||
    !Number.isFinite(userRate) ||
    Math.abs(userRate - 1) >= 1e-4 ||
    !Number.isFinite(nominalFps) ||
    nominalFps <= 10 ||
    !Number.isFinite(displayHz) ||
    displayHz < 24
  ) {
    return { rate: userRate, deltaPct: 0 };
  }

  const ratio = displayHz / nominalFps;
  const nearest = Math.round(ratio);
  if (nearest < 1) {
    return { rate: userRate, deltaPct: 0 };
  }

  const targetRate = displayHz / nearest / nominalFps;
  if (Math.abs(targetRate - 1) > 0.002) {
    return { rate: userRate, deltaPct: 0 };
  }

  const rate = Math.max(0.999, Math.min(1.001, targetRate));
  return { rate, deltaPct: (rate - 1) * 100 };
}

export interface FramePacingSample {
  mixAlpha: number;
  pacingState: VideoPacingState;
  nominalFps: number;
  effectiveFps: number;
  displayHz: number;
  jitterMs: number;
  clockSyncRate: number;
  clockSyncDeltaPct: number;
}

export interface FramePacer {
  onVideoFrame(
    wallMs: number,
    mediaTimeSec: number | null,
    probedFps: number | null,
    playbackRate: number,
  ): void;
  sampleDisplayTick(
    nowMs: number,
    mode: VideoFramePacingMode,
    playbackRate: number,
    audioClockSync: boolean,
  ): FramePacingSample;
  reset(probedFps?: number | null): void;
}

export function createFramePacer(initialProbedFps?: number | null): FramePacer {
  let nominalFps = snapNominalFps(0, initialProbedFps);
  let effectiveFps = 0;
  let displayHz = 60;
  let jitterMs = 0;

  let hasCurrFrame = false;
  let hasPrevFrame = false;
  let lastFrameWallMs = 0;
  let lastMediaTimeSec: number | null = null;
  let lastRafMs = 0;
  let syntheticEdgeMs = 0;

  const mediaDeltas: number[] = [];
  const wallDeltas: number[] = [];
  const rafDeltas: number[] = [];

  const pushBounded = (arr: number[], value: number, limit: number) => {
    arr.push(value);
    if (arr.length > limit) {
      arr.shift();
    }
  };

  return {
    onVideoFrame(
      wallMs: number,
      mediaTimeSec: number | null,
      probedFps: number | null,
      playbackRate: number,
    ) {
      if (!Number.isFinite(wallMs) || wallMs < 0) return;

      const safeRate = Math.max(0.25, Number.isFinite(playbackRate) ? playbackRate : 1);

      if (hasCurrFrame) {
        const wallDt = wallMs - lastFrameWallMs;
        if (wallDt > 2 && wallDt <= 250) {
          pushBounded(wallDeltas, wallDt, MAX_WALL_DELTAS);
          const meanWallDt = meanOf(wallDeltas);
          effectiveFps = meanWallDt > 0 ? 1000 / meanWallDt : 0;
        }

        if (typeof mediaTimeSec === "number" && Number.isFinite(mediaTimeSec)) {
          if (lastMediaTimeSec !== null) {
            const mediaDt = mediaTimeSec - lastMediaTimeSec;
            if (mediaDt > 0 && mediaDt <= 0.25) {
              pushBounded(mediaDeltas, mediaDt, MAX_MEDIA_DELTAS);
            }
          }
          lastMediaTimeSec = mediaTimeSec;
        }

        let measuredFps = 0;
        if (mediaDeltas.length >= 2) {
          const medMedia = medianOf(mediaDeltas);
          if (medMedia > 0) measuredFps = 1 / medMedia;
        } else if (wallDeltas.length >= 2) {
          const medWall = medianOf(wallDeltas);
          if (medWall > 0) measuredFps = (1000 / medWall) / safeRate;
        }
        nominalFps = snapNominalFps(measuredFps, probedFps);

        const nominalIntervalMs = 1000 / Math.max(1, nominalFps * safeRate);
        if (wallDt > 2 && wallDt <= 250) {
          const err = Math.abs(wallDt - nominalIntervalMs);
          jitterMs = jitterMs === 0 ? err : jitterMs * 0.8 + err * 0.2;
        }

        if (
          syntheticEdgeMs <= 0 ||
          wallMs - syntheticEdgeMs > nominalIntervalMs * 2.5 ||
          wallMs < syntheticEdgeMs - nominalIntervalMs * 2
        ) {
          syntheticEdgeMs = wallMs;
        } else {
          syntheticEdgeMs += nominalIntervalMs;
          syntheticEdgeMs += (wallMs - syntheticEdgeMs) * 0.15;
        }

        hasPrevFrame = true;
      } else {
        nominalFps = snapNominalFps(0, probedFps);
        syntheticEdgeMs = wallMs;
        if (typeof mediaTimeSec === "number" && Number.isFinite(mediaTimeSec)) {
          lastMediaTimeSec = mediaTimeSec;
        }
      }

      hasCurrFrame = true;
      lastFrameWallMs = wallMs;
    },

    sampleDisplayTick(
      nowMs: number,
      mode: VideoFramePacingMode,
      playbackRate: number,
      audioClockSync: boolean,
    ): FramePacingSample {
      if (Number.isFinite(nowMs) && nowMs > 0) {
        if (lastRafMs > 0) {
          const dt = nowMs - lastRafMs;
          if (dt > 2 && dt < 100) {
            pushBounded(rafDeltas, dt, MAX_RAF_DELTAS);
            const medRaf = medianOf(rafDeltas);
            if (medRaf > 0) {
              displayHz = snapDisplayHz(1000 / medRaf);
            }
          }
        }
        lastRafMs = nowMs;
      }

      const safeRate = Math.max(0.25, Number.isFinite(playbackRate) ? playbackRate : 1);
      const clockSync = computeAudioClockRate(
        playbackRate,
        nominalFps,
        displayHz,
        audioClockSync && mode !== "off",
      );

      if (mode === "off" || !hasCurrFrame) {
        return {
          mixAlpha: 1,
          pacingState: "off",
          nominalFps,
          effectiveFps,
          displayHz,
          jitterMs,
          clockSyncRate: playbackRate,
          clockSyncDeltaPct: 0,
        };
      }

      const displayIntervalMs = 1000 / displayHz;
      const effectiveNominalFps = Math.max(1, nominalFps * safeRate);
      const nominalIntervalMs = 1000 / effectiveNominalFps;
      const sinceLast = nowMs - lastFrameWallMs;
      const isGapStall = sinceLast > nominalIntervalMs * 1.15 && sinceLast < nominalIntervalMs * 4;
      const ratio = displayHz / effectiveNominalFps;
      const isIntegerMultiple = ratio >= 0.98 && Math.abs(ratio - Math.round(ratio)) <= 0.015;

      // 智能旁路：整数倍刷新率 + 低抖动 + 无掉帧/迟到间隙
      if (mode === "oversample_auto" && isIntegerMultiple && jitterMs < 2.5 && !isGapStall) {
        return {
          mixAlpha: 1,
          pacingState: "bypass",
          nominalFps,
          effectiveFps,
          displayHz,
          jitterMs,
          clockSyncRate: clockSync.rate,
          clockSyncDeltaPct: clockSync.deltaPct,
        };
      }

      // 节拍锁定：严格二值权重（0 或 1），绝不混合像素
      if (mode === "cadence_lock") {
        const mixAlpha =
          hasPrevFrame && nowMs < syntheticEdgeMs - 0.5 * displayIntervalMs ? 0 : 1;
        return {
          mixAlpha,
          pacingState: "locked",
          nominalFps,
          effectiveFps,
          displayHz,
          jitterMs,
          clockSyncRate: clockSync.rate,
          clockSyncDeltaPct: clockSync.deltaPct,
        };
      }

      // oversample_auto 激活对齐：仅在 VSync 窗口 [t0, t1] 跨越合成帧边界时混合
      const t0 = nowMs;
      const t1 = nowMs + displayIntervalMs;
      const tEdge = syntheticEdgeMs;
      let mixAlpha = 1;
      let pacingState: VideoPacingState = "locked";

      if (!hasPrevFrame || tEdge <= t0) {
        mixAlpha = 1;
        pacingState = "locked";
      } else if (tEdge >= t1) {
        mixAlpha = 0;
        pacingState = "locked";
      } else {
        const rawAlpha = (t1 - tEdge) / displayIntervalMs;
        if (rawAlpha > 0.02 && rawAlpha < 0.98) {
          mixAlpha = rawAlpha;
          pacingState = "blending";
        } else {
          mixAlpha = rawAlpha >= 0.5 ? 1 : 0;
          pacingState = "locked";
        }
      }

      return {
        mixAlpha,
        pacingState,
        nominalFps,
        effectiveFps,
        displayHz,
        jitterMs,
        clockSyncRate: clockSync.rate,
        clockSyncDeltaPct: clockSync.deltaPct,
      };
    },

    reset(probedFps?: number | null) {
      hasCurrFrame = false;
      hasPrevFrame = false;
      lastFrameWallMs = 0;
      lastMediaTimeSec = null;
      syntheticEdgeMs = 0;
      jitterMs = 0;
      effectiveFps = 0;
      mediaDeltas.length = 0;
      wallDeltas.length = 0;
      if (probedFps !== undefined) {
        nominalFps = snapNominalFps(0, probedFps);
      }
    },
  };
}