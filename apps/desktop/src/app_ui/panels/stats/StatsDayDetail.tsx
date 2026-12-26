/** 日历点击下钻：单日导入媒体、音乐播放、程序运行与批注明细。 */

import { memo, type JSX } from "react";

import type { Translate } from "../../i18n";
import type { StatsDayDetailResult } from "../../shared/types";
import { formatBytes, formatDuration } from "./statsFormat";

export interface StatsDayDetailProps {
  selectedDate: string | null;
  detail: StatsDayDetailResult | null;
  loading: boolean;
  t: Translate;
}

export const StatsDayDetail = memo(function StatsDayDetail({
  selectedDate,
  detail,
  loading,
  t,
}: StatsDayDetailProps): JSX.Element {
  const isEmpty =
    detail &&
    detail.imported_total === 0 &&
    detail.audio_sessions.length === 0 &&
    detail.video_sessions.length === 0 &&
    detail.program_runs.length === 0 &&
    detail.annotation_count === 0;

  return (
    <div className="stats-card stats-day-detail-card">
      <div className="stats-card-header">
        <div className="stats-card-title">
          {t("stats.section.dayDetail")}
          {selectedDate ? ` · ${selectedDate}` : ""}
        </div>
      </div>

      {!selectedDate ? (
        <div className="stats-empty-msg">{t("stats.dayDetail.selectHint")}</div>
      ) : loading ? (
        <div className="stats-empty-msg">…</div>
      ) : !detail || isEmpty ? (
        <div className="stats-empty-msg">{t("stats.dayDetail.empty")}</div>
      ) : (
        <div className="stats-day-detail-body">
          {detail.imported_total > 0 ? (
            <div className="stats-detail-group">
              <div className="stats-detail-heading">
                {t("stats.dayDetail.imports", { n: detail.imported_total })}
              </div>
              <div className="stats-chip-row">
                {detail.imported_by_type.map((mt) => (
                  <span key={mt.media_type} className="stats-chip">
                    {mt.media_type}: {mt.count} ({formatBytes(mt.size_bytes)})
                  </span>
                ))}
              </div>
              <ul className="stats-detail-list">
                {detail.imported_files.slice(0, 12).map((f) => (
                  <li key={f.file_id} title={f.relative_path}>
                    <span className="stats-detail-name">{f.relative_path}</span>
                    <span className="stats-detail-meta">
                      {f.media_type} · {formatBytes(f.size)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {detail.audio_sessions.length > 0 ? (
            <div className="stats-detail-group">
              <div className="stats-detail-heading">
                {t("stats.dayDetail.audio", { n: detail.audio_sessions.length })}
              </div>
              <ul className="stats-detail-list">
                {detail.audio_sessions.map((s) => (
                  <li key={s.file_id} title={s.relative_path}>
                    <span className="stats-detail-name">{s.relative_path}</span>
                    <span className="stats-detail-meta">
                      {formatDuration(s.duration_seconds)} · {s.play_count} {t("stats.unit.plays")}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {detail.video_sessions.length > 0 ? (
            <div className="stats-detail-group">
              <div className="stats-detail-heading">
                {t("stats.dayDetail.video", { n: detail.video_sessions.length })}
              </div>
              <ul className="stats-detail-list">
                {detail.video_sessions.map((s) => (
                  <li key={s.file_id} title={s.relative_path}>
                    <span className="stats-detail-name">{s.relative_path}</span>
                    <span className="stats-detail-meta">{formatDuration(s.duration_seconds)}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {detail.program_runs.length > 0 ? (
            <div className="stats-detail-group">
              <div className="stats-detail-heading">
                {t("stats.dayDetail.programs", { n: detail.program_runs.length })}
              </div>
              <ul className="stats-detail-list">
                {detail.program_runs.map((r) => (
                  <li key={r.run_id} title={r.relative_path}>
                    <span className="stats-detail-name">{r.display_name}</span>
                    <span className="stats-detail-meta">
                      {r.estimated ? "≈ " : ""}
                      {formatDuration(r.seconds)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {detail.annotation_count > 0 ? (
            <div className="stats-detail-note">
              {t("stats.dayDetail.annotations", { n: detail.annotation_count })}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
});
