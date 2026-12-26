/** 统计面板日历系统：月历网格 + 年贡献热力图双模式，支持点击日期下钻。 */

import { memo, useMemo, useState, type JSX } from "react";

import type { Translate } from "../../i18n";
import type { StatsCalendarDay } from "../../shared/types";
import { formatDuration, toLocalDateStr } from "./statsFormat";

export type CalendarMode = "month" | "year";

export interface StatsCalendarProps {
  days: StatsCalendarDay[];
  selectedDate: string | null;
  onSelectDate: (date: string) => void;
  weekStart: "monday" | "sunday";
  t: Translate;
}

function heatLevel(score: number, maxScore: number): number {
  if (score <= 0 || maxScore <= 0) return 0;
  const ratio = score / maxScore;
  if (ratio <= 0.25) return 1;
  if (ratio <= 0.5) return 2;
  if (ratio <= 0.75) return 3;
  return 4;
}

function dayTooltip(day: StatsCalendarDay | undefined, date: string): string {
  if (!day || day.score <= 0) return date;
  const parts: string[] = [date];
  if (day.import_count > 0) parts.push(`+${day.import_count}`);
  if (day.audio_seconds > 0) parts.push(`♪ ${formatDuration(day.audio_seconds)}`);
  if (day.program_seconds > 0) parts.push(`▶ ${formatDuration(day.program_seconds)}`);
  if (day.annotation_count > 0) parts.push(`✎ ${day.annotation_count}`);
  return parts.join(" · ");
}

export const StatsCalendar = memo(function StatsCalendar({
  days,
  selectedDate,
  onSelectDate,
  weekStart,
  t,
}: StatsCalendarProps): JSX.Element {
  const now = new Date();
  const [mode, setMode] = useState<CalendarMode>("month");
  const [cursorYear, setCursorYear] = useState(now.getFullYear());
  const [cursorMonth, setCursorMonth] = useState(now.getMonth()); // 0..11

  const dayMap = useMemo(() => {
    const map = new Map<string, StatsCalendarDay>();
    for (const d of days) {
      map.set(d.date, d);
    }
    return map;
  }, [days]);

  const maxScore = useMemo(() => {
    let m = 0;
    for (const d of days) {
      if (d.score > m) m = d.score;
    }
    return m;
  }, [days]);

  const weekdayLabels = useMemo(() => {
    const raw =
      weekStart === "sunday" ? t("stats.calendar.weekdaysSun") : t("stats.calendar.weekdaysMon");
    return raw.split(",");
  }, [weekStart, t]);

  const monthCells = useMemo(() => {
    const first = new Date(cursorYear, cursorMonth, 1);
    const daysInMonth = new Date(cursorYear, cursorMonth + 1, 0).getDate();
    const jsDay = first.getDay(); // 0=Sun..6=Sat
    const leading = weekStart === "sunday" ? jsDay : (jsDay + 6) % 7;
    const cells: Array<{ date: string | null; dayNum: number | null }> = [];
    for (let i = 0; i < leading; i++) cells.push({ date: null, dayNum: null });
    for (let d = 1; d <= daysInMonth; d++) {
      const dateStr = `${cursorYear}-${String(cursorMonth + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      cells.push({ date: dateStr, dayNum: d });
    }
    return cells;
  }, [cursorYear, cursorMonth, weekStart]);

  const yearWeeks = useMemo(() => {
    const jan1 = new Date(cursorYear, 0, 1);
    const dec31 = new Date(cursorYear, 11, 31);
    const startOffset = weekStart === "sunday" ? jan1.getDay() : (jan1.getDay() + 6) % 7;
    const gridStart = new Date(jan1);
    gridStart.setDate(gridStart.getDate() - startOffset);

    const weeks: Array<Array<{ date: string; inYear: boolean }>> = [];
    const cur = new Date(gridStart);
    while (cur <= dec31 || weeks.length < 52) {
      const week: Array<{ date: string; inYear: boolean }> = [];
      for (let i = 0; i < 7; i++) {
        week.push({
          date: toLocalDateStr(cur),
          inYear: cur.getFullYear() === cursorYear,
        });
        cur.setDate(cur.getDate() + 1);
      }
      weeks.push(week);
      if (cur > dec31 && cur.getFullYear() > cursorYear) break;
    }
    return weeks;
  }, [cursorYear, weekStart]);

  const todayStr = toLocalDateStr(now);

  const stepPeriod = (delta: number) => {
    if (mode === "year") {
      setCursorYear((y) => y + delta);
      return;
    }
    const next = new Date(cursorYear, cursorMonth + delta, 1);
    setCursorYear(next.getFullYear());
    setCursorMonth(next.getMonth());
  };

  const goToday = () => {
    setCursorYear(now.getFullYear());
    setCursorMonth(now.getMonth());
    onSelectDate(todayStr);
  };

  return (
    <div className="stats-card stats-calendar-card">
      <div className="stats-card-header">
        <div className="stats-card-title">{t("stats.section.calendar")}</div>
        <div className="stats-calendar-controls">
          <div className="stats-segmented">
            <button
              type="button"
              className={mode === "month" ? "is-active" : ""}
              onClick={() => setMode("month")}
            >
              {t("stats.calendar.monthView")}
            </button>
            <button
              type="button"
              className={mode === "year" ? "is-active" : ""}
              onClick={() => setMode("year")}
            >
              {t("stats.calendar.yearView")}
            </button>
          </div>
          <div className="stats-nav-group">
            <button type="button" onClick={() => stepPeriod(-1)} title={t("stats.calendar.prev")}>
              ‹
            </button>
            <span className="stats-calendar-label">
              {mode === "month"
                ? `${cursorYear}-${String(cursorMonth + 1).padStart(2, "0")}`
                : String(cursorYear)}
            </span>
            <button type="button" onClick={() => stepPeriod(1)} title={t("stats.calendar.next")}>
              ›
            </button>
            <button type="button" onClick={goToday}>
              {t("stats.calendar.today")}
            </button>
          </div>
        </div>
      </div>

      {mode === "month" ? (
        <div className="stats-month-grid-wrap">
          <div className="stats-weekday-row">
            {weekdayLabels.map((lbl, idx) => (
              <div key={idx} className="stats-weekday-cell">
                {lbl}
              </div>
            ))}
          </div>
          <div className="stats-month-grid">
            {monthCells.map((cell, idx) => {
              if (!cell.date) {
                return <div key={`empty-${idx}`} className="stats-day-cell is-empty" />;
              }
              const info = dayMap.get(cell.date);
              const lvl = heatLevel(info?.score ?? 0, maxScore);
              const isSelected = selectedDate === cell.date;
              const isToday = todayStr === cell.date;
              return (
                <button
                  key={cell.date}
                  type="button"
                  className={`stats-day-cell heat-${lvl}${isSelected ? " is-selected" : ""}${isToday ? " is-today" : ""}`}
                  title={dayTooltip(info, cell.date)}
                  onClick={() => onSelectDate(cell.date!)}
                >
                  <span className="stats-day-num">{cell.dayNum}</span>
                  {info && info.score > 0 ? (
                    <span className="stats-day-dots">
                      {info.import_count > 0 ? <span className="dot-import" /> : null}
                      {info.audio_seconds > 0 ? <span className="dot-audio" /> : null}
                      {info.program_seconds > 0 ? <span className="dot-program" /> : null}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="stats-year-heatmap-wrap">
          <div className="stats-year-grid">
            {yearWeeks.map((week, wIdx) => (
              <div key={wIdx} className="stats-year-col">
                {week.map((cell) => {
                  if (!cell.inYear) {
                    return <div key={cell.date} className="stats-heat-cell is-outside" />;
                  }
                  const info = dayMap.get(cell.date);
                  const lvl = heatLevel(info?.score ?? 0, maxScore);
                  const isSelected = selectedDate === cell.date;
                  return (
                    <button
                      key={cell.date}
                      type="button"
                      className={`stats-heat-cell heat-${lvl}${isSelected ? " is-selected" : ""}`}
                      title={dayTooltip(info, cell.date)}
                      onClick={() => onSelectDate(cell.date)}
                    />
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="stats-heat-legend">
        <span>{t("stats.calendar.less")}</span>
        <span className="stats-legend-box heat-0" />
        <span className="stats-legend-box heat-1" />
        <span className="stats-legend-box heat-2" />
        <span className="stats-legend-box heat-3" />
        <span className="stats-legend-box heat-4" />
        <span>{t("stats.calendar.more")}</span>
      </div>
    </div>
  );
});
