/**
 * 漫画条漫无限懒加载舞台：
 * - 基于 `IntersectionObserver` 监听可见页，完全移除 24 页硬上限；
 * - 自动按 `[visible - 2, visible + preloadAhead + 4]` 窗口请求图片；
 * - 滚动时实时回传当前可见 `pageIndex`，与底栏滑条/阅读进度双向同步。
 */

import { memo, useEffect, useRef, useState, type JSX } from "react";

export interface MangaStripStageProps {
  pages: string[];
  pageUrls: Record<string, string>;
  pageIndex: number;
  preloadAhead: number;
  onVisibleRangeChange: (indices: number[]) => void;
  onActivePageChange: (index: number) => void;
}

export const MangaStripStage = memo(function MangaStripStage({
  pages,
  pageUrls,
  pageIndex,
  preloadAhead,
  onVisibleRangeChange,
  onActivePageChange,
}: MangaStripStageProps): JSX.Element {
  const slotRefs = useRef<(HTMLDivElement | null)[]>([]);
  const measuredHeightsRef = useRef<Map<number, number>>(new Map());
  const lastJumpRef = useRef<number>(pageIndex);
  const lastRangeRef = useRef<[number, number]>([-1, -1]);
  const [renderWindow, setRenderWindow] = useState<[number, number]>(() => [
    Math.max(0, pageIndex - 2),
    Math.min(Math.max(0, pages.length - 1), pageIndex + preloadAhead + 4),
  ]);

  useEffect(() => {
    slotRefs.current = slotRefs.current.slice(0, pages.length);
    measuredHeightsRef.current.clear();
    lastRangeRef.current = [-1, -1];
  }, [pages.length]);

  useEffect(() => {
    if (pages.length === 0) return;
    const visibleSet = new Set<number>();

    const reportWindow = (anchor: number) => {
      const start = Math.max(0, anchor - 2);
      const end = Math.min(pages.length - 1, anchor + preloadAhead + 4);
      if (lastRangeRef.current[0] === start && lastRangeRef.current[1] === end) return;
      lastRangeRef.current = [start, end];
      setRenderWindow([start, end]);
      const indices: number[] = [];
      for (let i = start; i <= end; i += 1) indices.push(i);
      onVisibleRangeChange(indices);
    };

    reportWindow(pageIndex);

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const idx = Number(el.dataset.pageIndex);
          if (!Number.isInteger(idx)) continue;
          if (entry.isIntersecting) {
            visibleSet.add(idx);
          } else {
            visibleSet.delete(idx);
            const h = el.offsetHeight;
            if (h > 40) measuredHeightsRef.current.set(idx, h);
          }
        }
        if (visibleSet.size === 0) return;
        const sorted = Array.from(visibleSet).sort((a, b) => a - b);
        const top = sorted[0];
        lastJumpRef.current = top;
        onActivePageChange(top);
        reportWindow(top);
      },
      { rootMargin: "480px 0px", threshold: 0.01 },
    );

    for (const el of slotRefs.current) {
      if (el) observer.observe(el);
    }

    return () => observer.disconnect();
  }, [pages.length, preloadAhead, onActivePageChange, onVisibleRangeChange]);

  // 外部跳转（滑条 / 书签 / 目录页码）时滚动到目标页。
  useEffect(() => {
    if (Math.abs(pageIndex - lastJumpRef.current) <= 1) return;
    lastJumpRef.current = pageIndex;
    const target = slotRefs.current[pageIndex];
    target?.scrollIntoView({ behavior: "auto", block: "start" });
  }, [pageIndex]);

  const [winStart, winEnd] = renderWindow;

  return (
    <div className="mr-strip-list">
      {pages.map((key, idx) => {
        const inWindow = idx >= winStart && idx <= winEnd;
        const url = inWindow ? pageUrls[key] : undefined;
        const measuredH = measuredHeightsRef.current.get(idx);
        return (
          <div
            key={key}
            ref={(el) => {
              slotRefs.current[idx] = el;
            }}
            data-page-index={idx}
            className="mr-page-slot mr-strip-slot"
            style={!url && measuredH ? { minHeight: `${measuredH}px` } : undefined}
          >
            {url ? (
              <img
                src={url}
                alt={`${idx + 1}`}
                className="mr-page-img"
                draggable={false}
                onLoad={(e) => {
                  const h = e.currentTarget.parentElement?.offsetHeight ?? e.currentTarget.offsetHeight;
                  if (h > 40) measuredHeightsRef.current.set(idx, h);
                }}
              />
            ) : (
              <div
                className="mr-page-loading mr-strip-placeholder"
                style={measuredH ? { height: `${measuredH}px` } : undefined}
              >
                {idx + 1}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
});
