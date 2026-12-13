/** 数据统计面板格式化与日期区间工具。 */

export type StatsMainCategory = "overview" | "import" | "audio" | "program" | "curation";
export type StatsChartKind = "bar" | "heatmap" | "line" | "donut" | "table";
export type StatsDatePreset = "7d" | "30d" | "month" | "year" | "all";

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return remS > 0 ? `${m}m ${remS}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM > 0 ? `${h}h ${remM}m` : `${h}h`;
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

export function toLocalDateStr(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function dateRangeFromPreset(preset: StatsDatePreset): {
  startDate?: string;
  endDate?: string;
} {
  if (preset === "all") return {};
  const now = new Date();
  const endDate = toLocalDateStr(now);
  if (preset === "7d") {
    const start = new Date(now);
    start.setDate(start.getDate() - 6);
    return { startDate: toLocalDateStr(start), endDate };
  }
  if (preset === "30d") {
    const start = new Date(now);
    start.setDate(start.getDate() - 29);
    return { startDate: toLocalDateStr(start), endDate };
  }
  if (preset === "month") {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    return { startDate: toLocalDateStr(start), endDate };
  }
  const start = new Date(now.getFullYear(), 0, 1);
  return { startDate: toLocalDateStr(start), endDate };
}

export const MEDIA_TYPE_COLORS: Record<string, string> = {
  image: "#4f8ef7",
  video: "#9b6bff",
  audio: "#26b888",
  text: "#f0a030",
  pdf: "#e85d5d",
  program: "#3bc4d6",
};

export function colorForKey(key: string, idx: number): string {
  if (MEDIA_TYPE_COLORS[key]) return MEDIA_TYPE_COLORS[key];
  const palette = ["#4f8ef7", "#26b888", "#f0a030", "#9b6bff", "#e85d5d", "#3bc4d6", "#ec6ca8"];
  return palette[idx % palette.length];
}
