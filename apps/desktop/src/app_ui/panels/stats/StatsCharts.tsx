/** 可切换数据显示系统：柱状图 / 时段热力图 / 折线图 / 占比环形图 / 明细表。 */

import { memo, useMemo, useState, type JSX } from "react";

import type { Translate } from "../../i18n";
import type {
  StatsRankingItem,
  StatsTimeseriesPoint,
  StatsWeekdayHourCell,
} from "../../shared/types";
import {
  colorForKey,
  formatBytes,
  formatDuration,
  type StatsChartKind,
  type StatsMainCategory,
} from "./statsFormat";

export interface StatsChartsProps {
  category: StatsMainCategory;
  chartType: StatsChartKind;
  onChangeChartType: (next: StatsChartKind) => void;
  granularity: "day" | "week" | "month";
  onChangeGranularity: (next: "day" | "week" | "month") => void;
  points: StatsTimeseriesPoint[];
  heatmapCells: StatsWeekdayHourCell[];
  donutItems: StatsRankingItem[];
  weekStart: "monday" | "sunday";
  t: Translate;
}

const CHART_TYPES: StatsChartKind[] = ["bar", "heatmap", "line", "donut", "table"];

function pointMetric(category: StatsMainCategory, p: StatsTimeseriesPoint): number {
  if (category === "import" || category === "curation") return p.count;
  return p.value; // seconds for audio/program
}

function formatMetricValue(category: StatsMainCategory, val: number): string {
  if (category === "audio" || category === "program") return formatDuration(val);
  return val.toLocaleString();
}

export const StatsCharts = memo(function StatsCharts({
  category,
  chartType,
  onChangeChartType,
  granularity,
  onChangeGranularity,
  points,
  heatmapCells,
  donutItems,
  weekStart,
  t,
}: StatsChartsProps): JSX.Element {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [sortAsc, setSortAsc] = useState(false);

  const chartSeries = useMemo(
    () =>
      points.map((p) => ({
        bucket: p.bucket,
        metric: pointMetric(category, p),
        count: p.count,
        value: p.value,
        secondary: p.secondary_value,
        breakdown: p.breakdown,
      })),
    [points, category],
  );

  const maxMetric = useMemo(() => {
    let m = 0;
    for (const item of chartSeries) {
      if (item.metric > m) m = item.metric;
    }
    return m || 1;
  }, [chartSeries]);

  const heatmapGrid = useMemo(() => {
    const map = new Map<string, StatsWeekdayHourCell>();
    let maxV = 0;
    for (const c of heatmapCells) {
      map.set(`${c.weekday}-${c.hour}`, c);
      if (c.value > maxV) maxV = c.value;
    }
    const order = weekStart === "sunday" ? [6, 0, 1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6];
    const labels = (
      weekStart === "sunday" ? t("stats.calendar.weekdaysSun") : t("stats.calendar.weekdaysMon")
    ).split(",");
    return { map, maxV: maxV || 1, order, labels };
  }, [heatmapCells, weekStart, t]);

  const donutSlices = useMemo(() => {
    const total = donutItems.reduce((acc, it) => acc + Math.max(0, it.count), 0);
    if (total <= 0) return { total: 0, slices: [] };
    let angle = -Math.PI / 2;
    const slices = donutItems.slice(0, 8).map((item, idx) => {
      const val = Math.max(0, item.count);
      const frac = val / total;
      const sweep = frac * Math.PI * 2;
      const startAngle = angle;
      const endAngle = angle + sweep;
      angle = endAngle;
      return {
        item,
        frac,
        startAngle,
        endAngle,
        color: colorForKey(item.id, idx),
      };
    });
    return { total, slices };
  }, [donutItems]);

  const sortedRows = useMemo(() => {
    const copy = [...chartSeries];
    copy.sort((a, b) =>
      sortAsc ? a.bucket.localeCompare(b.bucket) : b.bucket.localeCompare(a.bucket),
    );
    return copy;
  }, [chartSeries, sortAsc]);

  return (
    <div className="stats-card stats-charts-card">
      <div className="stats-card-header">
        <div className="stats-card-title">{t("stats.section.charts")}</div>
        <div className="stats-chart-toolbar">
          {chartType === "bar" || chartType === "line" || chartType === "table" ? (
            <div className="stats-segmented">
              {(["day", "week", "month"] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  className={granularity === g ? "is-active" : ""}
                  onClick={() => onChangeGranularity(g)}
                >
                  {t(`stats.granularity.${g}`)}
                </button>
              ))}
            </div>
          ) : null}

          <div className="stats-segmented">
            {CHART_TYPES.map((ct) => (
              <button
                key={ct}
                type="button"
                className={chartType === ct ? "is-active" : ""}
                onClick={() => onChangeChartType(ct)}
              >
                {t(`stats.chart.${ct}`)}
              </button>
            ))}
          </div>
        </div>
      </div>

      {chartType === "bar" ? (
        chartSeries.length === 0 ? (
          <div className="stats-empty-msg">{t("stats.empty")}</div>
        ) : (
          <div className="stats-svg-wrap">
            <svg viewBox="0 0 640 220" className="stats-svg-chart" role="img">
              {[0.25, 0.5, 0.75, 1].map((ratio) => {
                const y = 185 - ratio * 155;
                return (
                  <g key={ratio}>
                    <line x1="42" y1={y} x2="626" y2={y} className="stats-grid-line" />
                    <text x="36" y={y + 4} textAnchor="end" className="stats-axis-text">
                      {formatMetricValue(category, Math.round(maxMetric * ratio))}
                    </text>
                  </g>
                );
              })}
              {chartSeries.map((pt, idx) => {
                const slotW = (626 - 48) / chartSeries.length;
                const barW = Math.max(4, Math.min(34, slotW * 0.68));
                const x = 48 + idx * slotW + (slotW - barW) / 2;
                const totalH = (pt.metric / maxMetric) * 155;
                const y = 185 - totalH;
                const isHover = hoverIdx === idx;

                if (category === "import" && pt.breakdown.length > 0) {
                  let curY = 185;
                  return (
                    <g
                      key={pt.bucket}
                      onMouseEnter={() => setHoverIdx(idx)}
                      onMouseLeave={() => setHoverIdx(null)}
                    >
                      {pt.breakdown.map((b, bIdx) => {
                        const segH = (b.count / maxMetric) * 155;
                        curY -= segH;
                        return (
                          <rect
                            key={b.key}
                            x={x}
                            y={curY}
                            width={barW}
                            height={Math.max(1, segH)}
                            rx={1}
                            fill={colorForKey(b.key, bIdx)}
                            opacity={isHover ? 1 : 0.88}
                          />
                        );
                      })}
                      {(idx === 0 ||
                        idx === chartSeries.length - 1 ||
                        idx % Math.max(1, Math.ceil(chartSeries.length / 8)) === 0) && (
                        <text x={x + barW / 2} y="206" textAnchor="middle" className="stats-axis-text">
                          {pt.bucket.slice(5)}
                        </text>
                      )}
                    </g>
                  );
                }

                return (
                  <g
                    key={pt.bucket}
                    onMouseEnter={() => setHoverIdx(idx)}
                    onMouseLeave={() => setHoverIdx(null)}
                  >
                    <rect
                      x={x}
                      y={y}
                      width={barW}
                      height={Math.max(2, totalH)}
                      rx={3}
                      className={`stats-bar-rect${isHover ? " is-hover" : ""}`}
                    />
                    {(idx === 0 ||
                      idx === chartSeries.length - 1 ||
                      idx % Math.max(1, Math.ceil(chartSeries.length / 8)) === 0) && (
                      <text x={x + barW / 2} y="206" textAnchor="middle" className="stats-axis-text">
                        {pt.bucket.slice(5)}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
            {hoverIdx !== null && chartSeries[hoverIdx] ? (
              <div className="stats-hover-tip">
                <strong>{chartSeries[hoverIdx].bucket}</strong>:{" "}
                {formatMetricValue(category, chartSeries[hoverIdx].metric)}
                {category === "import"
                  ? ` (${formatBytes(chartSeries[hoverIdx].value)})`
                  : ` (${chartSeries[hoverIdx].count} ${category === "audio" ? t("stats.unit.plays") : t("stats.unit.runs")})`}
              </div>
            ) : null}
          </div>
        )
      ) : chartType === "line" ? (
        chartSeries.length === 0 ? (
          <div className="stats-empty-msg">{t("stats.empty")}</div>
        ) : (
          <div className="stats-svg-wrap">
            <svg viewBox="0 0 640 220" className="stats-svg-chart" role="img">
              {[0.25, 0.5, 0.75, 1].map((ratio) => {
                const y = 185 - ratio * 155;
                return (
                  <g key={ratio}>
                    <line x1="42" y1={y} x2="626" y2={y} className="stats-grid-line" />
                    <text x="36" y={y + 4} textAnchor="end" className="stats-axis-text">
                      {formatMetricValue(category, Math.round(maxMetric * ratio))}
                    </text>
                  </g>
                );
              })}
              {(() => {
                const coords = chartSeries.map((pt, idx) => {
                  const x =
                    chartSeries.length === 1
                      ? 337
                      : 48 + (idx / (chartSeries.length - 1)) * (626 - 48);
                  const y = 185 - (pt.metric / maxMetric) * 155;
                  return { x, y, pt };
                });
                const linePath = coords
                  .map((c, i) => `${i === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
                  .join(" ");
                const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} 185 L ${coords[0].x.toFixed(1)} 185 Z`;
                return (
                  <>
                    <path d={areaPath} className="stats-area-path" />
                    <path d={linePath} className="stats-line-path" />
                    {coords.map((c, idx) => (
                      <g
                        key={c.pt.bucket}
                        onMouseEnter={() => setHoverIdx(idx)}
                        onMouseLeave={() => setHoverIdx(null)}
                      >
                        <circle
                          cx={c.x}
                          cy={c.y}
                          r={hoverIdx === idx ? 5 : 3}
                          className="stats-line-dot"
                        />
                        {(idx === 0 ||
                          idx === coords.length - 1 ||
                          idx % Math.max(1, Math.ceil(coords.length / 8)) === 0) && (
                          <text x={c.x} y="206" textAnchor="middle" className="stats-axis-text">
                            {c.pt.bucket.slice(5)}
                          </text>
                        )}
                      </g>
                    ))}
                  </>
                );
              })()}
            </svg>
            {hoverIdx !== null && chartSeries[hoverIdx] ? (
              <div className="stats-hover-tip">
                <strong>{chartSeries[hoverIdx].bucket}</strong>:{" "}
                {formatMetricValue(category, chartSeries[hoverIdx].metric)}
              </div>
            ) : null}
          </div>
        )
      ) : chartType === "heatmap" ? (
        <div className="stats-hour-heatmap">
          <div className="stats-hour-heatmap-title">{t("stats.heatmap.weekdayHourTitle")}</div>
          <div className="stats-hour-grid">
            <div className="stats-hour-header-row">
              <div className="stats-hour-row-label" />
              {Array.from({ length: 24 }, (_, h) => (
                <div key={h} className="stats-hour-col-label">
                  {h % 3 === 0 ? h : ""}
                </div>
              ))}
            </div>
            {heatmapGrid.order.map((wd, rIdx) => (
              <div key={wd} className="stats-hour-row">
                <div className="stats-hour-row-label">{heatmapGrid.labels[rIdx]}</div>
                {Array.from({ length: 24 }, (_, hr) => {
                  const cell = heatmapGrid.map.get(`${wd}-${hr}`);
                  const val = cell?.value ?? 0;
                  const ratio = val / heatmapGrid.maxV;
                  const lvl =
                    val <= 0 ? 0 : ratio <= 0.25 ? 1 : ratio <= 0.5 ? 2 : ratio <= 0.75 ? 3 : 4;
                  return (
                    <div
                      key={hr}
                      className={`stats-hour-cell heat-${lvl}`}
                      title={`${heatmapGrid.labels[rIdx]} ${t("stats.heatmap.hourLabel", { h: hr })}: ${formatMetricValue(category, val)} (${cell?.count ?? 0})`}
                    />
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      ) : chartType === "donut" ? (
        donutSlices.total === 0 ? (
          <div className="stats-empty-msg">{t("stats.empty")}</div>
        ) : (
          <div className="stats-donut-wrap">
            <svg viewBox="0 0 180 180" className="stats-donut-svg" role="img">
              {donutSlices.slices.map((s) => {
                const r = 64;
                const cx = 90;
                const cy = 90;
                if (s.frac >= 0.999) {
                  return (
                    <circle
                      key={s.item.id}
                      cx={cx}
                      cy={cy}
                      r={r}
                      fill="none"
                      stroke={s.color}
                      strokeWidth="26"
                    />
                  );
                }
                const x1 = cx + r * Math.cos(s.startAngle);
                const y1 = cy + r * Math.sin(s.startAngle);
                const x2 = cx + r * Math.cos(s.endAngle);
                const y2 = cy + r * Math.sin(s.endAngle);
                const largeArc = s.endAngle - s.startAngle > Math.PI ? 1 : 0;
                return (
                  <path
                    key={s.item.id}
                    d={`M ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2}`}
                    fill="none"
                    stroke={s.color}
                    strokeWidth="26"
                  />
                );
              })}
              <text x="90" y="94" textAnchor="middle" className="stats-donut-center">
                {donutSlices.total.toLocaleString()}
              </text>
            </svg>
            <ul className="stats-donut-legend">
              {donutSlices.slices.map((s) => (
                <li key={s.item.id}>
                  <span className="stats-legend-dot" style={{ background: s.color }} />
                  <span className="stats-legend-name">{s.item.label}</span>
                  <span className="stats-legend-val">
                    {s.item.count.toLocaleString()} ({Math.round(s.frac * 100)}%)
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )
      ) : (
        <div className="stats-table-wrap">
          {sortedRows.length === 0 ? (
            <div className="stats-empty-msg">{t("stats.empty")}</div>
          ) : (
            <table className="stats-table">
              <thead>
                <tr>
                  <th>
                    <button
                      type="button"
                      className="stats-sort-btn"
                      onClick={() => setSortAsc((v) => !v)}
                    >
                      {t("stats.table.bucket")} {sortAsc ? "▲" : "▼"}
                    </button>
                  </th>
                  <th>{t("stats.table.count")}</th>
                  <th>{t("stats.table.value")}</th>
                </tr>
              </thead>
              <tbody>
                {sortedRows.map((row) => (
                  <tr key={row.bucket}>
                    <td>{row.bucket}</td>
                    <td>{row.count.toLocaleString()}</td>
                    <td>
                      {category === "import"
                        ? formatBytes(row.value)
                        : category === "audio" || category === "program"
                          ? formatDuration(row.value)
                          : row.value.toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
});
