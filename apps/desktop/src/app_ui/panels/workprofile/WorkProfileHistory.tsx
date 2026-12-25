/**
 * 作品档案：近期阅读历史区块（调用 `work.readingSessions`，点击条目直达对应进度）。
 */

import { useEffect, useState, type JSX } from "react";

import type { Translate } from "../../i18n";
import { workReadingSessions } from "../../shared/api";
import type { ReadingSessionItem } from "../../shared/types";
import {
  clampProgressPercent,
  formatLastReadTime,
  formatReadingDuration,
} from "./workProfileHelpers";

export interface WorkProfileHistoryProps {
  repoId: string | null;
  fileId: string;
  refreshKey: number;
  onJump: (chapterKey: string | null, pageIndex: number) => void;
  t: Translate;
}

export function WorkProfileHistory({
  repoId,
  fileId,
  refreshKey,
  onJump,
  t,
}: WorkProfileHistoryProps): JSX.Element | null {
  const [sessions, setSessions] = useState<ReadingSessionItem[]>([]);

  useEffect(() => {
    if (!repoId || !fileId) {
      setSessions([]);
      return;
    }
    let cancelled = false;
    void workReadingSessions(repoId, fileId, 8)
      .then((list) => {
        if (!cancelled) setSessions(list);
      })
      .catch(() => {
        if (!cancelled) setSessions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [repoId, fileId, refreshKey]);

  if (sessions.length === 0) {
    return null;
  }

  return (
    <section className="wp-card" data-block="history">
      <h2 className="wp-section-title">{t("work.profile.history")}</h2>
      <div className="wp-history-list">
        {sessions.map((s) => {
          const pct = clampProgressPercent(s.progress);
          const dur = formatReadingDuration(s.durationSec, {
            hours: (h, m) => t("work.profile.durationHours", { hours: h, minutes: m }),
            minutes: (m) => t("work.profile.durationMinutes", { minutes: m }),
            seconds: (sec) => t("work.profile.durationSeconds", { seconds: sec }),
            empty: "—",
          });
          return (
            <button
              key={s.id}
              type="button"
              className="wp-history-row"
              onClick={() => onJump(s.chapterKey ?? null, s.pageIndex)}
            >
              <span className="wp-history-time">{formatLastReadTime(s.endedAt, "—")}</span>
              <span className="wp-history-pct">{pct}%</span>
              <span className="wp-history-page">
                {t("work.profile.previewPageBadge", { page: s.pageIndex + 1 })}
              </span>
              <span className="wp-history-dur">{dur}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
