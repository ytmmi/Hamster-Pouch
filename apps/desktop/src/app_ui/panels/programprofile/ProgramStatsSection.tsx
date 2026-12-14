/**
 * 程序档案的运行统计区（`showStats` 控制显隐）。
 */

import type { JSX } from "react";

import { useApp } from "../../core/AppContext";
import { runStatsParts } from "../programpreview/programView";
import type { ProgramRunStats } from "../../shared/types";

export interface ProgramStatsSectionProps {
  stats: ProgramRunStats;
}

export function ProgramStatsSection({ stats }: ProgramStatsSectionProps): JSX.Element {
  const { t } = useApp();
  const parts = runStatsParts(stats);

  return (
    <section className="pf-stats">
      <div className="pf-stat">
        <span className="pf-stat-label">{t("program.profile.launchCount")}</span>
        <span className="pf-stat-value">{parts.launches}</span>
      </div>
      <div className="pf-stat">
        <span className="pf-stat-label">{t("program.profile.totalRun")}</span>
        <span className="pf-stat-value">{parts.duration}</span>
      </div>
      <div className="pf-stat">
        <span className="pf-stat-label">{t("program.profile.lastLaunched")}</span>
        <span className="pf-stat-value">{parts.last}</span>
      </div>
    </section>
  );
}
