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
      <span className="pf-stat">
        {t("program.profile.launchCount")}：{parts.launches}
      </span>
      <span className="pf-stat">
        {t("program.profile.totalRun")}：{parts.duration}
      </span>
      <span className="pf-stat">
        {t("program.profile.lastLaunched")}：{parts.last}
      </span>
    </section>
  );
}
