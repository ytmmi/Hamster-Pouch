/**
 * 漫画预览面板纯逻辑助手：封面尺寸裁剪、筛选与自然排序。
 */

export const MANGA_COVER_SIZE_MIN = 104;
export const MANGA_COVER_SIZE_MAX = 280;
export const MANGA_COVER_SIZE_DEFAULT = 152;
export const MANGA_COVER_SIZE_STEP = 8;

export type MangaFilter = "all" | "folder" | "archive" | "pdf";
export type MangaSortKey = "name" | "mtime" | "size";
export type MangaSortDir = "asc" | "desc";

export interface MangaSortableItem {
  display_name: string;
  media_type: string;
  mtime: string | number | null | undefined;
  size: number | null | undefined;
}

/** 将 mtime（数字时间戳 / 数字字符串 / ISO 日期字符串）转为可比较的数值。 */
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

/** 将封面宽度限制在允许范围内，并对齐到步进值。 */
export function clampMangaCoverSize(size: number): number {
  if (!Number.isFinite(size)) return MANGA_COVER_SIZE_DEFAULT;
  const clamped = Math.min(MANGA_COVER_SIZE_MAX, Math.max(MANGA_COVER_SIZE_MIN, size));
  const stepped =
    MANGA_COVER_SIZE_MIN +
    Math.round((clamped - MANGA_COVER_SIZE_MIN) / MANGA_COVER_SIZE_STEP) * MANGA_COVER_SIZE_STEP;
  return Math.min(MANGA_COVER_SIZE_MAX, Math.max(MANGA_COVER_SIZE_MIN, stepped));
}

/** 筛选（类型 + 关键词）并按自然数字 / 时间 / 大小排序。 */
export function filterAndSortMangaItems<T extends MangaSortableItem>(
  items: readonly T[],
  filter: MangaFilter,
  query: string,
  sortKey: MangaSortKey,
  sortDir: MangaSortDir,
): T[] {
  const needle = query.trim().toLowerCase();
  const filtered = items.filter((item) => {
    if (filter !== "all" && item.media_type !== filter) return false;
    if (needle && !item.display_name.toLowerCase().includes(needle)) return false;
    return true;
  });

  const sign = sortDir === "desc" ? -1 : 1;
  return [...filtered].sort((a, b) => {
    if (sortKey === "name") {
      return (
        a.display_name.localeCompare(b.display_name, undefined, {
          numeric: true,
          sensitivity: "base",
        }) * sign
      );
    }
    const av = sortKey === "mtime" ? mtimeOrderValue(a.mtime) : (a.size ?? 0);
    const bv = sortKey === "mtime" ? mtimeOrderValue(b.mtime) : (b.size ?? 0);
    if (av === bv) {
      return a.display_name.localeCompare(b.display_name, undefined, {
        numeric: true,
        sensitivity: "base",
      });
    }
    return (av - bv) * sign;
  });
}
