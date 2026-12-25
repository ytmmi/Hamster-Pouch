/**
 * 图书预览面板纯逻辑筛选与排序助手。
 */

import type { FileItem, WorkReadingStats } from "../../shared/types";
import type {
  BookReadStatusFilter,
  BookSortDir,
  BookSortKey,
} from "./BookPreviewToolbar";

export function fileExtensionOf(relativePath: string): string {
  const base = relativePath.split(/[\\/]/).pop() ?? relativePath;
  const dot = base.lastIndexOf(".");
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : "";
}

export function classifyReadStatus(stats: WorkReadingStats | undefined): "unread" | "reading" | "finished" {
  if (!stats || stats.readCount <= 0) {
    return "unread";
  }
  if (stats.lastProgress >= 0.99) {
    return "finished";
  }
  return "reading";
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

export function collectPresentMarks(
  items: readonly Pick<FileItem, "marks">[],
  selectedMarks: readonly string[] = [],
): string[] {
  const set = new Set<string>();
  for (const item of items) {
    for (const mark of item.marks ?? []) {
      const trimmed = mark.trim();
      if (trimmed) set.add(trimmed);
    }
  }
  for (const mark of selectedMarks) {
    const trimmed = mark.trim();
    if (trimmed) set.add(trimmed);
  }
  return [...set].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
}

export function filterAndSortBooks<T extends Pick<FileItem, "id" | "relative_path" | "size" | "mtime" | "marks">>(
  items: readonly T[],
  opts: {
    query: string;
    selectedFormats: readonly string[];
    readStatus: BookReadStatusFilter;
    selectedMarks: readonly string[];
    sortKey: BookSortKey;
    sortDir: BookSortDir;
    statsById: Readonly<Record<string, WorkReadingStats | undefined>>;
  },
): T[] {
  const needle = opts.query.trim().toLowerCase();
  const formatSet = new Set(opts.selectedFormats.map((f) => f.toLowerCase()));
  const filtered = items.filter((item) => {
    if (needle && !item.relative_path.toLowerCase().includes(needle)) {
      return false;
    }
    if (formatSet.size > 0 && !formatSet.has(fileExtensionOf(item.relative_path))) {
      return false;
    }
    if (opts.readStatus !== "all") {
      if (classifyReadStatus(opts.statsById[item.id]) !== opts.readStatus) {
        return false;
      }
    }
    if (opts.selectedMarks.length > 0) {
      const marks = new Set(item.marks ?? []);
      if (!opts.selectedMarks.every((m) => marks.has(m))) {
        return false;
      }
    }
    return true;
  });

  const sign = opts.sortDir === "desc" ? -1 : 1;
  return [...filtered].sort((a, b) => {
    if (opts.sortKey === "name") {
      return (
        a.relative_path.localeCompare(b.relative_path, undefined, {
          numeric: true,
          sensitivity: "base",
        }) * sign
      );
    }
    let av = 0;
    let bv = 0;
    if (opts.sortKey === "mtime") {
      av = mtimeOrderValue(a.mtime);
      bv = mtimeOrderValue(b.mtime);
    } else if (opts.sortKey === "size") {
      av = a.size ?? 0;
      bv = b.size ?? 0;
    } else {
      av = mtimeOrderValue(opts.statsById[a.id]?.lastReadAt);
      bv = mtimeOrderValue(opts.statsById[b.id]?.lastReadAt);
    }
    if (av === bv) {
      return a.relative_path.localeCompare(b.relative_path, undefined, {
        numeric: true,
        sensitivity: "base",
      });
    }
    return (av - bv) * sign;
  });
}
