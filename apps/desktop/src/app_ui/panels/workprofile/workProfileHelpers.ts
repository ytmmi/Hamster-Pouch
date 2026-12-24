/**
 * 作品档案共享纯逻辑助手：进度归一化、时长/时间格式化、章节筛选与排序。
 */

export interface DurationUnits {
  hours: (h: number, m: number) => string;
  minutes: (m: number) => string;
  seconds: (s: number) => string;
  empty: string;
}

/** 将阅读进度（0..1 浮点）转换为 0..100 整数百分比。 */
export function clampProgressPercent(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value * 100)));
}

/** 格式化累计阅读时长（秒 → 小时/分 或 分 或 秒）。 */
export function formatReadingDuration(
  seconds: number | null | undefined,
  units: DurationUnits,
): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
    return units.empty;
  }
  const total = Math.floor(seconds);
  if (total < 60) return units.seconds(total);
  const mins = Math.floor(total / 60);
  if (mins < 60) return units.minutes(mins);
  const hours = Math.floor(mins / 60);
  return units.hours(hours, mins % 60);
}

/** 格式化最近阅读时间（兼容秒/毫秒时间戳与 ISO 字符串）。 */
export function formatLastReadTime(
  raw: string | number | null | undefined,
  emptyLabel: string,
): string {
  if (raw === null || raw === undefined || raw === "") return emptyLabel;
  let date: Date;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) return emptyLabel;
    // 小于 1e12 视为秒级时间戳，否则视为毫秒级。
    date = new Date(raw < 1_000_000_000_000 ? raw * 1000 : raw);
  } else {
    date = new Date(raw);
  }
  if (Number.isNaN(date.getTime())) return emptyLabel;
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export interface SearchableChapter {
  title: string;
  subtitle?: string;
}

/** 按关键词筛选章节，并支持一键正序/倒序切换。 */
export function filterAndOrderChapters<T extends SearchableChapter>(
  chapters: readonly T[],
  query: string,
  descending: boolean,
): T[] {
  const needle = query.trim().toLowerCase();
  const filtered = needle
    ? chapters.filter(
        (ch) =>
          ch.title.toLowerCase().includes(needle) ||
          (ch.subtitle?.toLowerCase().includes(needle) ?? false),
      )
    : [...chapters];
  return descending ? [...filtered].reverse() : filtered;
}
