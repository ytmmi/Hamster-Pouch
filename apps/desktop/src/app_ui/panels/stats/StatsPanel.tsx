/** 数据统计面板（`stats`）：总览、分类统计、日历系统、图表切换与排行明细。 */

import { useEffect, useMemo, useState, type JSX } from "react";

import { useApp } from "../../core/AppContext";
import type { PanelRenderCtx } from "../../core/panelRegistry";
import {
  statsCalendar,
  statsDayDetail,
  statsHeatmap,
  statsOverview,
  statsRanking,
  statsTimeseries,
} from "../../shared/api";
import { usePanelActivity } from "../../shared/panelActivity";
import { usePanelSettingValue } from "../../shared/settingValue";
import type {
  StatsCalendarDay,
  StatsCategory,
  StatsDayDetailResult,
  StatsOverviewResult,
  StatsRankingItem,
  StatsRankingKind,
  StatsTimeseriesPoint,
  StatsWeekdayHourCell,
} from "../../shared/types";
import { StatsCalendar } from "./StatsCalendar";
import { StatsCharts } from "./StatsCharts";
import { StatsDayDetail } from "./StatsDayDetail";
import { StatsOverviewCards } from "./StatsOverviewCards";
import {
  dateRangeFromPreset,
  formatBytes,
  formatDuration,
  toLocalDateStr,
  type StatsChartKind,
  type StatsDatePreset,
  type StatsMainCategory,
} from "./statsFormat";
import "./stats.css";

const CATEGORIES: StatsMainCategory[] = ["overview", "import", "audio", "program", "curation"];
const PRESETS: StatsDatePreset[] = ["7d", "30d", "month", "year", "all"];

function toBackendCategory(cat: StatsMainCategory): StatsCategory {
  if (cat === "overview" || cat === "import") return "import";
  if (cat === "curation") return "annotation";
  return cat;
}

function toRankingKinds(cat: StatsMainCategory): [StatsRankingKind, StatsRankingKind] {
  if (cat === "audio") return ["audio", "mediaType"];
  if (cat === "program") return ["program", "source"];
  if (cat === "curation") return ["tag", "rating"];
  if (cat === "import") return ["mediaType", "source"];
  return ["audio", "program"];
}

export function StatsPanel({ api }: { api: PanelRenderCtx["api"] }): JSX.Element {
  const app = useApp();
  const { t, repoId } = app;
  const [active, setActive] = useState(() => api?.isVisible ?? true);
  usePanelActivity(api, (state) => setActive(state.isVisible));

  const rawDefaultCategory = usePanelSettingValue("stats", "defaultCategory", api);
  const rawDefaultChart = usePanelSettingValue("stats", "defaultChartType", api);
  const rawWeekStart = usePanelSettingValue("stats", "weekStart", api);

  const defaultCategory: StatsMainCategory =
    typeof rawDefaultCategory === "string" && CATEGORIES.includes(rawDefaultCategory as StatsMainCategory)
      ? (rawDefaultCategory as StatsMainCategory)
      : "overview";
  const defaultChart: StatsChartKind =
    typeof rawDefaultChart === "string"
      ? (rawDefaultChart as StatsChartKind)
      : "bar";
  const weekStart: "monday" | "sunday" = rawWeekStart === "sunday" ? "sunday" : "monday";

  const [category, setCategory] = useState<StatsMainCategory>(defaultCategory);
  const [chartType, setChartType] = useState<StatsChartKind>(defaultChart);
  const [preset, setPreset] = useState<StatsDatePreset>("30d");
  const [granularity, setGranularity] = useState<"day" | "week" | "month">("day");
  const [selectedDate, setSelectedDate] = useState<string | null>(() => toLocalDateStr(new Date()));
  const [manualRefreshTick, setManualRefreshTick] = useState(0);

  const [overview, setOverview] = useState<StatsOverviewResult | null>(null);
  const [calendarDays, setCalendarDays] = useState<StatsCalendarDay[]>([]);
  const [points, setPoints] = useState<StatsTimeseriesPoint[]>([]);
  const [heatmapCells, setHeatmapCells] = useState<StatsWeekdayHourCell[]>([]);
  const [dayDetail, setDayDetail] = useState<StatsDayDetailResult | null>(null);
  const [dayLoading, setDayLoading] = useState(false);
  const [rankLeft, setRankLeft] = useState<{ kind: StatsRankingKind; items: StatsRankingItem[] }>({
    kind: "audio",
    items: [],
  });
  const [rankRight, setRankRight] = useState<{ kind: StatsRankingKind; items: StatsRankingItem[] }>({
    kind: "program",
    items: [],
  });

  useEffect(() => {
    setCategory(defaultCategory);
  }, [defaultCategory]);

  useEffect(() => {
    setChartType(defaultChart);
  }, [defaultChart]);

  const range = useMemo(() => dateRangeFromPreset(preset), [preset]);
  const backendCat = toBackendCategory(category);
  const calCat = category === "overview" ? "all" : backendCat;
  const hmCat = backendCat === "annotation" ? "import" : backendCat;
  const [leftKind, rightKind] = toRankingKinds(category);

  // 1. 仓库总览：仅在仓库切换 / 面板回到前台 / 手动刷新时拉取
  useEffect(() => {
    if (!active || !repoId) return;
    let cancelled = false;
    void statsOverview(repoId)
      .then((ov) => {
        if (!cancelled) setOverview(ov);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [active, repoId, manualRefreshTick]);

  // 2. 日历热力：仅在分类变更 / 仓库切换 / 手动刷新时拉取
  useEffect(() => {
    if (!active || !repoId) return;
    let cancelled = false;
    void statsCalendar({ repoId, category: calCat })
      .then((cal) => {
        if (!cancelled) setCalendarDays(cal.days);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [active, repoId, calCat, manualRefreshTick]);

  // 3. 时间序列：随分类 / 粒度 / 日期范围按需拉取
  useEffect(() => {
    if (!active || !repoId) return;
    let cancelled = false;
    void statsTimeseries({
      repoId,
      category: backendCat,
      granularity,
      startDate: range.startDate,
      endDate: range.endDate,
    })
      .then((ts) => {
        if (!cancelled) setPoints(ts.points);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [active, repoId, backendCat, granularity, range.startDate, range.endDate, manualRefreshTick]);

  // 4. 时段热力与双榜排行：不随粒度切换重查
  useEffect(() => {
    if (!active || !repoId) return;
    let cancelled = false;
    void Promise.all([
      statsHeatmap({
        repoId,
        category: hmCat,
        startDate: range.startDate,
        endDate: range.endDate,
      }),
      statsRanking({
        repoId,
        kind: leftKind,
        startDate: range.startDate,
        endDate: range.endDate,
        limit: 10,
      }),
      statsRanking({
        repoId,
        kind: rightKind,
        startDate: range.startDate,
        endDate: range.endDate,
        limit: 10,
      }),
    ])
      .then(([hm, rl, rr]) => {
        if (cancelled) return;
        setHeatmapCells(hm);
        setRankLeft({ kind: leftKind, items: rl.items });
        setRankRight({ kind: rightKind, items: rr.items });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [active, repoId, hmCat, leftKind, rightKind, range.startDate, range.endDate, manualRefreshTick]);

  useEffect(() => {
    if (!active || !repoId || !selectedDate) {
      setDayDetail(null);
      return;
    }
    setDayLoading(true);
    statsDayDetail(repoId, selectedDate)
      .then((res) => setDayDetail(res))
      .catch(() => setDayDetail(null))
      .finally(() => setDayLoading(false));
  }, [active, repoId, selectedDate]);

  const donutItems = useMemo(() => {
    if (category === "overview" || category === "import") {
      return (overview?.media_type_breakdown ?? []).map((m) => ({
        id: m.media_type,
        label: m.media_type,
        sub_label: null,
        count: m.count,
        value: m.size_bytes,
        secondary_value: 0,
        last_at: null,
      }));
    }
    return rankLeft.items;
  }, [category, overview, rankLeft.items]);

  if (!repoId) {
    return (
      <div className="stats-panel">
        <div className="stats-empty-msg">{t("stats.noRepo")}</div>
      </div>
    );
  }

  return (
    <div className="stats-panel">
      <div className="stats-toolbar">
        <div className="stats-toolbar-group">
          <div className="stats-segmented">
            {CATEGORIES.map((c) => (
              <button
                key={c}
                type="button"
                className={category === c ? "is-active" : ""}
                onClick={() => setCategory(c)}
              >
                {t(`stats.category.${c}`)}
              </button>
            ))}
          </div>
        </div>

        <div className="stats-toolbar-group">
          <div className="stats-segmented">
            {PRESETS.map((p) => (
              <button
                key={p}
                type="button"
                className={preset === p ? "is-active" : ""}
                onClick={() => setPreset(p)}
              >
                {t(`stats.range.${p}`)}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="stats-refresh-btn"
            onClick={() => setManualRefreshTick((n) => n + 1)}
          >
            {t("stats.refresh")}
          </button>
        </div>
      </div>

      <div className="stats-scroll-body">
        {overview ? <StatsOverviewCards overview={overview} t={t} /> : null}

        <div className="stats-main-grid">
          <StatsCalendar
            days={calendarDays}
            selectedDate={selectedDate}
            onSelectDate={setSelectedDate}
            weekStart={weekStart}
            t={t}
          />
          <StatsDayDetail
            selectedDate={selectedDate}
            detail={dayDetail}
            loading={dayLoading}
            t={t}
          />
        </div>

        <StatsCharts
          category={category}
          chartType={chartType}
          onChangeChartType={setChartType}
          granularity={granularity}
          onChangeGranularity={setGranularity}
          points={points}
          heatmapCells={heatmapCells}
          donutItems={donutItems}
          weekStart={weekStart}
          t={t}
        />

        <div className="stats-ranking-grid">
          {[rankLeft, rankRight].map((block) => {
            const maxV = block.items.reduce((m, it) => Math.max(m, it.value || it.count), 1);
            return (
              <div key={block.kind} className="stats-card">
                <div className="stats-card-header">
                  <div className="stats-card-title">{t(`stats.ranking.${block.kind}`)}</div>
                </div>
                {block.items.length === 0 ? (
                  <div className="stats-empty-msg">{t("stats.empty")}</div>
                ) : (
                  <ul className="stats-ranking-list">
                    {block.items.map((item) => {
                      const metric = item.value || item.count;
                      const pct = Math.max(4, Math.round((metric / maxV) * 100));
                      const valText =
                        block.kind === "audio" || block.kind === "program"
                          ? `${formatDuration(item.value)} · ${item.count}`
                          : block.kind === "mediaType" || block.kind === "source"
                            ? `${item.count} (${formatBytes(item.value)})`
                            : `${item.count}`;
                      return (
                        <li key={item.id} className="stats-ranking-row">
                          <div className="stats-ranking-top">
                            <span className="stats-detail-name" title={item.sub_label ?? item.label}>
                              {item.label}
                            </span>
                            <span className="stats-detail-meta">{valText}</span>
                          </div>
                          <div className="stats-ranking-bar-bg">
                            <div className="stats-ranking-bar-fill" style={{ width: `${pct}%` }} />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
