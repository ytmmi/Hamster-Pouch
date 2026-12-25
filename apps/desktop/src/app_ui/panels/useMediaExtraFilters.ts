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
) {
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedMarks, setSelectedMarks] = useState<string[]>([]);
  const [minRating, setMinRating] = useState(0);
  const [ratingsById, setRatingsById] = useState<Record<string, number>>({});

  // 仅在启用最低评分筛选时才拉取批量评分，避免大列表首屏无谓 IPC。
  useEffect(() => {
    if (!repoId || minRating <= 0 || items.length === 0) {
      return;
    }
    let cancelled = false;
    void ratingBatch(
      repoId,
      items.map((it) => it.file.id),
    )
      .then((map) => {
        if (!cancelled) setRatingsById(map);
      })
      .catch(() => {
        if (!cancelled) setRatingsById({});
      });
    return () => {
      cancelled = true;
    };
  }, [repoId, minRating, items, refreshKey]);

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

  const hasExtraFilters =
    searchQuery.trim().length > 0 || selectedMarks.length > 0 || minRating > 0;

  const filterItem = useCallback(
    (entry: T): boolean => {
      const item = entry.file;
      const needle = searchQuery.trim().toLowerCase();
      if (needle && !item.relative_path.toLowerCase().includes(needle)) {
        return false;
      }
      if (selectedMarks.length > 0) {
        const marks = new Set(item.marks ?? []);
        if (!selectedMarks.every((m) => marks.has(m))) {
          return false;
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
    [searchQuery, selectedMarks, minRating, ratingsById],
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
