/**
 * 漫画预览面板纯逻辑助手：封面尺寸裁剪、筛选与自然排序。
 */

import type { WorkReadingStats } from "../../shared/types";

export const MANGA_COVER_SIZE_MIN = 104;
export const MANGA_COVER_SIZE_MAX = 280;
export const MANGA_COVER_SIZE_DEFAULT = 152;
export const MANGA_COVER_SIZE_STEP = 8;

export type MangaFilter = "all" | "folder" | "archive" | "pdf";
export type MangaSortKey = "name" | "mtime" | "size" | "lastRead";
export type MangaSortDir = "asc" | "desc";
export type MangaReadStatus = "all" | "unread" | "reading" | "finished";

export interface MangaSortableItem {
  id?: string;
  display_name: string;
  media_type: string;
  mtime: string | number | null | undefined;
  size: number | null | undefined;
  marks?: readonly string[];
}

function mtimeOrderValue(raw: string | number | null | undefined): number {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return 0;
    const asNum = Number(trimmed);
    if (Number.isFinite(asNum)) return asNum;
    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  return 0;
}

export function clampMangaCoverSize(size: number): number {
  if (!Number.isFinite(size)) return MANGA_COVER_SIZE_DEFAULT;
  const clamped = Math.min(MANGA_COVER_SIZE_MAX, Math.max(MANGA_COVER_SIZE_MIN, size));
  const stepped =
    MANGA_COVER_SIZE_MIN +
    Math.round((clamped - MANGA_COVER_SIZE_MIN) / MANGA_COVER_SIZE_STEP) * MANGA_COVER_SIZE_STEP;
  return Math.min(MANGA_COVER_SIZE_MAX, Math.max(MANGA_COVER_SIZE_MIN, stepped));
}

export function mangaReadStatusOf(
  stats: WorkReadingStats | undefined,
): "unread" | "reading" | "finished" {
  if (!stats || stats.readCount <= 0) return "unread";
  if (stats.lastProgress >= 0.99) return "finished";
  return "reading";
}

const NATURAL_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

export function filterAndSortMangaItems<T extends MangaSortableItem>(
  items: readonly T[],
  filter: MangaFilter,
  query: string,
  sortKey: MangaSortKey,
  sortDir: MangaSortDir,
  extra?: {
    readStatus?: MangaReadStatus;
    selectedMarks?: readonly string[];
    statsById?: Readonly<Record<string, WorkReadingStats | undefined>>;
  },
): T[] {
  const needle = query.trim().toLowerCase();
  const readStatus = extra?.readStatus ?? "all";
  const selectedMarks = extra?.selectedMarks ?? [];
  const statsById = extra?.statsById ?? {};

  const filtered = items.filter((item) => {
    if (filter !== "all" && item.media_type !== filter) return false;
    if (needle && !item.display_name.toLowerCase().includes(needle)) return false;
    if (readStatus !== "all") {
      const id = item.id ?? "";
      if (mangaReadStatusOf(statsById[id]) !== readStatus) return false;
    }
    if (selectedMarks.length > 0) {
      const marks = item.marks;
      if (!marks || marks.length === 0) return false;
      for (const m of selectedMarks) {
        if (!marks.includes(m)) return false;
      }
    }
    return true;
  });

  const sign = sortDir === "desc" ? -1 : 1;
  if (sortKey === "name") {
    return [...filtered].sort((a, b) => NATURAL_COLLATOR.compare(a.display_name, b.display_name) * sign);
  }
  const keyed = filtered.map((item) => {
    let sortValue = 0;
    if (sortKey === "mtime") {
      sortValue = mtimeOrderValue(item.mtime);
    } else if (sortKey === "size") {
      sortValue = item.size ?? 0;
    } else {
      sortValue = mtimeOrderValue(statsById[item.id ?? ""]?.lastReadAt);
    }
    return { item, sortValue };
  });
  keyed.sort((a, b) => {
    if (a.sortValue === b.sortValue) {
      return NATURAL_COLLATOR.compare(a.item.display_name, b.item.display_name);
    }
    return (a.sortValue - b.sortValue) * sign;
  });
  return keyed.map((entry) => entry.item);
}
