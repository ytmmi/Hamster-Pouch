/** 统计面板顶部 KPI 指标卡与近期动态摘要。 */

import { memo, type JSX } from "react";

import type { Translate } from "../../i18n";
import type { StatsOverviewResult } from "../../shared/types";
import { formatBytes, formatDuration } from "./statsFormat";

export interface StatsOverviewCardsProps {
  overview: StatsOverviewResult;
  t: Translate;
}

export const StatsOverviewCards = memo(function StatsOverviewCards({ overview, t }: StatsOverviewCardsProps): JSX.Element {
  return (
    <div className="stats-overview-section">
      <div className="stats-kpi-grid">
        <div className="stats-kpi-card">
          <div className="stats-kpi-label">{t("stats.kpi.totalFiles")}</div>
          <div className="stats-kpi-value">{overview.total_files.toLocaleString()}</div>
          <div className="stats-kpi-sub">
            {overview.missing_files > 0
              ? `${t("stats.kpi.missing")}: ${overview.missing_files}`
              : `${t("stats.kpi.sources")}: ${overview.source_count}`}
          </div>
        </div>

        <div className="stats-kpi-card">
          <div className="stats-kpi-label">{t("stats.kpi.totalSize")}</div>
          <div className="stats-kpi-value">{formatBytes(overview.total_size_bytes)}</div>
          <div className="stats-kpi-sub">
            {t("stats.kpi.albums")}: {overview.album_count} · {t("stats.kpi.tags")}: {overview.tag_count}
          </div>
        </div>

        <div className="stats-kpi-card">
          <div className="stats-kpi-label">{t("stats.kpi.audioTime")}</div>
          <div className="stats-kpi-value">{formatDuration(overview.audio_play_seconds)}</div>
          <div className="stats-kpi-sub">
            {t("stats.kpi.playCount", { n: overview.audio_play_count })}
          </div>
        </div>

        <div className="stats-kpi-card">
          <div className="stats-kpi-label">{t("stats.kpi.programTime")}</div>
          <div className="stats-kpi-value">{formatDuration(overview.program_run_seconds)}</div>
          <div className="stats-kpi-sub">
            {t("stats.kpi.launchCount", { n: overview.program_launch_count })}
            {overview.program_estimated_seconds > 0
              ? ` · ${t("stats.kpi.estimatedHint", { time: formatDuration(overview.program_estimated_seconds) })}`
              : ""}
          </div>
        </div>
      </div>

      <div className="stats-recent-strip">
        <div className="stats-recent-pill">
          <span className="stats-recent-title">{t("stats.kpi.todaySummary")}</span>
          <span>{t("stats.kpi.importedCount", { n: overview.today.imported_count })}</span>
          <span>·</span>
          <span>{formatDuration(overview.today.audio_seconds)}</span>
          <span>·</span>
          <span>{formatDuration(overview.today.program_seconds)}</span>
        </div>
        <div className="stats-recent-pill">
          <span className="stats-recent-title">{t("stats.kpi.weekSummary")}</span>
          <span>{t("stats.kpi.importedCount", { n: overview.recent_7d.imported_count })}</span>
          <span>·</span>
          <span>{formatDuration(overview.recent_7d.audio_seconds)}</span>
          <span>·</span>
          <span>{formatDuration(overview.recent_7d.program_seconds)}</span>
        </div>
        <div className="stats-recent-pill">
          <span>
            {t("stats.kpi.annotations")}: {overview.annotation_count}
          </span>
          {overview.video_play_count > 0 ? (
            <>
              <span>·</span>
              <span>
                {t("stats.kpi.videoTime")}: {formatDuration(overview.video_play_seconds)}
              </span>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
});
