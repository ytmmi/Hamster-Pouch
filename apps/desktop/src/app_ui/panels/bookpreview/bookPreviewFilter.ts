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

const NATURAL_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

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
  return [...set].sort((a, b) => NATURAL_COLLATOR.compare(a, b));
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
  const formatSet = opts.selectedFormats.length > 0
    ? new Set(opts.selectedFormats.map((f) => f.toLowerCase()))
    : null;
  const filtered = items.filter((item) => {
    if (needle && !item.relative_path.toLowerCase().includes(needle)) {
      return false;
    }
    if (formatSet && !formatSet.has(fileExtensionOf(item.relative_path))) {
      return false;
    }
    if (opts.readStatus !== "all") {
      if (classifyReadStatus(opts.statsById[item.id]) !== opts.readStatus) {
        return false;
      }
    }
    if (opts.selectedMarks.length > 0) {
      const marks = item.marks;
      if (!marks || marks.length === 0) {
        return false;
      }
      for (const m of opts.selectedMarks) {
        if (!marks.includes(m)) {
          return false;
        }
      }
    }
    return true;
  });

  const sign = opts.sortDir === "desc" ? -1 : 1;
  if (opts.sortKey === "name") {
    return [...filtered].sort((a, b) => NATURAL_COLLATOR.compare(a.relative_path, b.relative_path) * sign);
  }
  const keyed = filtered.map((item) => {
    let sortValue = 0;
    if (opts.sortKey === "mtime") {
      sortValue = mtimeOrderValue(item.mtime);
    } else if (opts.sortKey === "size") {
      sortValue = item.size ?? 0;
    } else {
      sortValue = mtimeOrderValue(opts.statsById[item.id]?.lastReadAt);
    }
    return { item, sortValue };
  });
  keyed.sort((a, b) => {
    if (a.sortValue === b.sortValue) {
      return NATURAL_COLLATOR.compare(a.item.relative_path, b.item.relative_path);
    }
    return (a.sortValue - b.sortValue) * sign;
  });
  return keyed.map((entry) => entry.item);
}
