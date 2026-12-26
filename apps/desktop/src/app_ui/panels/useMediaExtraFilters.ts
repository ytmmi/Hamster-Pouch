/**
 * 媒体预览面板的扩展筛选状态：关键词搜索、最低评分筛选（按需批量查询 `rating.batch`）与标记筛选。
 *
 * 单独抽成 hook 以避免 `MediaPreviewPanel.tsx` 膨胀接近 1200 行硬上限。
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import { ratingBatch } from "../shared/api";
import type { FileItem } from "../shared/types";

export interface MediaFilterableEntry {
  file: FileItem;
}

export function useMediaExtraFilters<T extends MediaFilterableEntry>(
  repoId: string | null,
  items: readonly T[],
  refreshKey: number,
  foreground = true,
) {
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedMarks, setSelectedMarks] = useState<string[]>([]);
  const [minRating, setMinRating] = useState(0);
  const [ratingsById, setRatingsById] = useState<Record<string, number>>({});

  // 仅在启用最低评分筛选且面板可见时才分块拉取批量评分，避免大列表首屏与后台无谓 IPC。
  useEffect(() => {
    if (!foreground || !repoId || minRating <= 0 || items.length === 0) {
      return;
    }
    let cancelled = false;
    const CHUNK_SIZE = 500;
    const ids = items.map((it) => it.file.id);
    void (async () => {
      try {
        const merged: Record<string, number> = {};
        for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
          if (cancelled) return;
          const chunk = ids.slice(i, i + CHUNK_SIZE);
          const part = await ratingBatch(repoId, chunk);
          Object.assign(merged, part);
        }
        if (!cancelled) setRatingsById(merged);
      } catch {
        if (!cancelled) setRatingsById({});
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [foreground, repoId, minRating, items, refreshKey]);

  const toggleMark = useCallback((mark: string) => {
    setSelectedMarks((prev) =>
      prev.includes(mark) ? prev.filter((m) => m !== mark) : [...prev, mark],
    );
  }, []);

  const clearExtraFilters = useCallback(() => {
    setSearchQuery("");
    setSelectedMarks([]);
    setMinRating(0);
  }, []);

  const needle = useMemo(() => searchQuery.trim().toLowerCase(), [searchQuery]);

  const hasExtraFilters =
    needle.length > 0 || selectedMarks.length > 0 || minRating > 0;

  const filterItem = useCallback(
    (entry: T): boolean => {
      const item = entry.file;
      if (needle && !item.relative_path.toLowerCase().includes(needle)) {
        return false;
      }
      if (selectedMarks.length > 0) {
        const marks = item.marks;
        if (!marks || marks.length === 0) {
          return false;
        }
        for (const m of selectedMarks) {
          if (!marks.includes(m)) {
            return false;
          }
        }
      }
      if (minRating > 0) {
        const r = ratingsById[item.id] ?? 0;
        if (r < minRating) {
          return false;
        }
      }
      return true;
    },
    [needle, selectedMarks, minRating, ratingsById],
  );

  const availableMarks = useMemo(() => {
    const set = new Set<string>();
    for (const entry of items) {
      for (const m of entry.file.marks ?? []) set.add(m);
    }
    return [...set].sort();
  }, [items]);

  return {
    searchQuery,
    setSearchQuery,
    selectedMarks,
    toggleMark,
    minRating,
    setMinRating,
    availableMarks,
    hasExtraFilters,
    clearExtraFilters,
    filterItem,
  };
}
