/**
 * 画面角落轻量实时性能统计 OSD（`pointer-events: none`，不挡单击与拖动）。
 */

import type { JSX } from "react";
import type { Translate } from "../../i18n";
import type { PlayerRuntimeStats } from "./usePlayerStats";
import { formatBitrate, formatCodecUpper } from "./playerSettings";

export interface PlayerPerformanceOsdProps {
  visible: boolean;
  stats: PlayerRuntimeStats;
  formatName?: string | null;
  videoCodec?: string | null;
  bitDepth?: number | null;
  audioCodec?: string | null;
  bitRate?: number | null;
  decodeLabel: string;
  t: Translate;
}

export function PlayerPerformanceOsd({
  visible,
  stats,
  formatName,
  videoCodec,
  bitDepth,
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

  return (
    <div className="player-osd mono" aria-hidden="true">
      <div>{`${t("player.stats.decodeMode")}: ${decodeLabel}`}</div>
      <div>{`${t("player.stats.videoCodec")}: ${codecLine}`}</div>
      <div>{`${t("player.stats.audioCodec")}: ${audioCodec ? formatCodecUpper(audioCodec) : "—"}`}</div>
      <div>{`${t("player.stats.format")}: ${formatName ?? "—"} · ${formatBitrate(bitRate)}`}</div>
      <div>{`${t("player.stats.fps")}: ${stats.fps} · ${t("player.stats.dropped")}: ${stats.droppedFrames}`}</div>
    </div>
  );
}
