/**
 * 画面角落轻量实时性能统计 OSD（`pointer-events: none`，不挡单击与拖动）。
 */

import type { JSX } from "react";
import type { Translate } from "../../i18n";
import type { VideoPipelineTelemetry } from "../../render/video/types";
import type { PlayerRuntimeStats } from "./usePlayerStats";
import { formatBitrate, formatCodecUpper } from "./playerSettings";

export interface PlayerPerformanceOsdProps {
  visible: boolean;
  stats: PlayerRuntimeStats;
  telemetry: VideoPipelineTelemetry;
  formatName?: string | null;
  videoCodec?: string | null;
  bitDepth?: number | null;
  colorRange?: string | null;
  colorSpace?: string | null;
  isInterlaced?: boolean;
  isVfr?: boolean;
  isHdr?: boolean;
  audioCodec?: string | null;
  bitRate?: number | null;
  decodeLabel: string;
  t: Translate;
}

export function PlayerPerformanceOsd({
  visible,
  stats,
  telemetry,
  formatName,
  videoCodec,
  bitDepth,
  colorRange,
  colorSpace,
  isInterlaced,
  isVfr,
  isHdr,
  audioCodec,
  bitRate,
  decodeLabel,
  t,
}: PlayerPerformanceOsdProps): JSX.Element | null {
  if (!visible) {
    return null;
  }
  const codecLine = [
    videoCodec ? formatCodecUpper(videoCodec) : "—",
    bitDepth ? `${bitDepth}-bit` : "",
    stats.videoWidth > 0 ? `${stats.videoWidth}×${stats.videoHeight}` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const backendText =
    telemetry.backend === "webgpu"
      ? `${t("player.pipeline.backend.gpu")} (${telemetry.intermediateFormat})`
      : telemetry.backend === "dom-fallback"
        ? `${t("player.pipeline.backend.fallback")}${telemetry.fallbackReason ? ` (${telemetry.fallbackReason})` : ""}`
        : t("player.pipeline.backend.passthrough");

  const colorFlags = [
    colorSpace ?? "",
    colorRange ? colorRange.toUpperCase() : "",
    isInterlaced ? "INTERLACED" : "",
    isVfr ? "VFR" : "",
    isHdr ? "HDR" : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const scaleLine =
    telemetry.backend === "webgpu"
      ? `${telemetry.sourceWidth}×${telemetry.sourceHeight} → ${telemetry.renderWidth}×${telemetry.renderHeight} (${telemetry.activeScaler})`
      : "—";

  const showPacingLine = telemetry.backend === "webgpu" || telemetry.displayHz > 0;
  const pacingLine = [
    `${telemetry.nominalFps > 0 ? telemetry.nominalFps.toFixed(2) : "—"} → ${telemetry.displayHz || "—"}Hz`,
    `${t("player.stats.jitter")} ${telemetry.jitterMs.toFixed(1)}ms`,
    t(`player.pipeline.pacingState.${telemetry.pacingState}` as Parameters<Translate>[0]),
    Math.abs(telemetry.clockSyncDeltaPct) >= 0.001
      ? `${t("player.stats.clockSync")} ${telemetry.clockSyncDeltaPct > 0 ? "+" : ""}${telemetry.clockSyncDeltaPct.toFixed(2)}%`
      : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="player-osd mono" aria-hidden="true">
      <div>{`${t("player.stats.decodeMode")}: ${decodeLabel}`}</div>
      <div>{`${t("player.stats.renderBackend")}: ${backendText}`}</div>
      <div>{`${t("player.stats.videoCodec")}: ${codecLine}`}</div>
      {colorFlags && <div>{`${t("player.stats.colorFlags")}: ${colorFlags}`}</div>}
      <div>{`${t("player.stats.scaler")}: ${scaleLine}`}</div>
      {telemetry.activeEnhance !== "off" && (
        <div>{`${t("player.stats.enhance")}: ${telemetry.activeEnhance}`}</div>
      )}
      <div>{`${t("player.stats.deband")}: ${telemetry.debandActive ? t("player.switchOn") : t("player.switchOff")} · ${t("player.stats.dither")}: ${telemetry.ditherActive}`}</div>
      {showPacingLine && <div>{`${t("player.stats.pacing")}: ${pacingLine}`}</div>}
      <div>{`${t("player.stats.audioCodec")}: ${audioCodec ? formatCodecUpper(audioCodec) : "—"}`}</div>
      <div>{`${t("player.stats.format")}: ${formatName ?? "—"} · ${formatBitrate(bitRate)}`}</div>
      <div>{`${t("player.stats.fps")}: ${stats.fps} · ${t("player.stats.dropped")}: ${stats.droppedFrames}`}</div>
    </div>
  );
}
