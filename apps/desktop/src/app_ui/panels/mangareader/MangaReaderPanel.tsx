/**
 * 漫画阅读器面板（`mangareader`）：
 * - 100% 全画布阅读舞台 + 3 档背景（跟随主题 / 沉浸暗灰 / 纯黑），设置持久化至 `panel.mangareader.*`；
 * - 三区点击交互（单/双页左右 30% 按 RTL/LTR 翻页，中央 40% 显隐悬浮 HUD；条漫中央显隐）；
 * - 条漫模式采用 `IntersectionObserver` 无限懒加载（无 24 页上限），滚动双向同步页码；
 * - 支持自动续读、无缝跨章翻页、双页封面单独成页、全屏切换（`F`）、放大平移拖拽与双击重置；
 * - 左栏支持章节 / 页码跳转 / 书签（复用 `reader_annotations`）。
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type WheelEvent,
} from "react";

import { useApp } from "../../core/AppContext";
import { getMangaReadRequest, subscribeMangaRead } from "../../core/mangaReadStore";
import type { PanelRenderCtx } from "../../core/panelRegistry";
import { usePanelForeground } from "../../shared/panelForeground";
import { ReaderMoreMenu } from "../bookreader/ReaderMoreMenu";
import {
  mangaMeta,
  mangaPageImage,
  mangaPages,
  workProfile,
  workRecordReading,
} from "../../shared/api";
import { errorTextOf } from "../../shared/api/response";
import { assetUrl } from "../../shared/assetUrl";
import type { MangaMetaView } from "../../shared/types";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "../shared/icons";
import "../workPanels.css";
import "./mangaReader.css";
import { MangaBookmarksTab } from "./MangaBookmarksTab";
import { MangaStripStage } from "./MangaStripStage";
import {
  MAX_MANGA_ZOOM,
  MIN_MANGA_ZOOM,
  clampMangaPage,
  clampMangaZoom,
  mangaProgress,
  resolveMangaStageClick,
  stepMangaPage,
  visiblePageIndices,
} from "./mangaReaderHelpers";
import { useMangaReaderSettings } from "./useMangaReaderSettings";

type LeftRailTab = "chapters" | "pages" | "bookmarks";

export interface MangaReaderPanelProps {
  api?: PanelRenderCtx["api"];
}

export function MangaReaderPanel({ api: panelApi }: MangaReaderPanelProps = {}): JSX.Element {
  const app = useApp();
  const foreground = usePanelForeground(panelApi);
  const { t, repoId } = app;
  const { settings, updateSetting } = useMangaReaderSettings(panelApi);
  const { layoutMode: mode, direction, fitMode: fit, canvasBg, doubleCoverOffset, preloadAhead } =
    settings;

  const initialReq = getMangaReadRequest();
  const [fileId, setFileId] = useState<string | null>(
    () =>
      initialReq?.fileId ??
      (app.selectedFile?.marks.includes("manga") ? app.selectedFile.id : null),
  );
  const [chapterKey, setChapterKey] = useState<string | null>(
    () => initialReq?.chapterKey ?? null,
  );
  const [meta, setMeta] = useState<MangaMetaView | null>(null);
  const [pages, setPages] = useState<string[]>([]);
  const [pageIndex, setPageIndex] = useState<number>(() => initialReq?.pageIndex ?? 0);
  const [pageUrls, setPageUrls] = useState<Record<string, string>>({});
  const [stripWindow, setStripWindow] = useState<number[]>([]);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [leftTab, setLeftTab] = useState<LeftRailTab>("chapters");
  const [railsOpen, setRailsOpen] = useState(false);
  const [hudHovered, setHudHovered] = useState(false);
  const [edgeHovered, setEdgeHovered] = useState(false);
  const [hudPinned, setHudPinned] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const rootRectRef = useRef<{ top: number; bottom: number } | null>(null);
  const panRafRef = useRef<number | null>(null);
  const pendingPanRef = useRef<{ x: number; y: number } | null>(null);
  const openedAtRef = useRef<number>(Date.now());
  const loadedKeysRef = useRef<Set<string>>(new Set());
  const inflightKeysRef = useRef<Set<string>>(new Set());
  const explicitTargetRef = useRef<boolean>(
    initialReq?.chapterKey !== undefined || initialReq?.pageIndex !== undefined,
  );
  const pendingJumpEndRef = useRef<boolean>(false);
  const dragRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(
    null,
  );

  // 订阅来自漫画预览 / 漫画档案的打开请求。
  useEffect(() => {
    const apply = () => {
      const req = getMangaReadRequest();
      if (!req) return;
      explicitTargetRef.current = req.chapterKey !== undefined || req.pageIndex !== undefined;
      setFileId(req.fileId);
      setChapterKey(req.chapterKey ?? null);
      setPageIndex(req.pageIndex ?? 0);
      setPan({ x: 0, y: 0 });
      openedAtRef.current = Date.now();
    };
    return subscribeMangaRead(apply);
  }, []);

  // 同步全屏状态。
  useEffect(() => {
    const onFsChange = () => setIsFullscreen(document.fullscreenElement === rootRef.current);
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement === el) {
      void document.exitFullscreen?.();
    } else {
      void el.requestFullscreen?.();
    }
  }, []);

  // 缓存根节点上下边界，避免每次 mousemove 触发 getBoundingClientRect
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      rootRectRef.current = { top: rect.top, bottom: rect.bottom };
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 卸载时取消未执行的平移 rAF
  useEffect(
    () => () => {
      if (panRafRef.current !== null) {
        window.cancelAnimationFrame(panRafRef.current);
        panRafRef.current = null;
      }
    },
    [],
  );

  // 切入后台时释放所有已解码漫画页 URL 缓存，回前台时可见窗口自动按需恢复
  useEffect(() => {
    if (foreground) return;
    loadedKeysRef.current.clear();
    inflightKeysRef.current.clear();
    setPageUrls({});
  }, [foreground]);

  // 加载元信息并在无显式跳转时自动续读上次位置。
  useEffect(() => {
    if (!repoId || !fileId) {
      setMeta(null);
      setPages([]);
      return;
    }
    let cancelled = false;
    setError(null);
    void (async () => {
      try {
        const info = await mangaMeta(repoId, fileId);
        if (cancelled) return;
        setMeta(info);

        let resumeChapter: string | null = null;
        let resumePage: number | null = null;
        if (!explicitTargetRef.current) {
          try {
            const prof = await workProfile(repoId, fileId);
            resumeChapter = prof.reading.lastChapterKey ?? null;
            resumePage = prof.reading.lastPageIndex ?? null;
          } catch {
            // 续读失败静默回退到第一章首页
          }
        }
        explicitTargetRef.current = false;

        setChapterKey((prev) => {
          if (info.chapters.length === 0) return null;
          if (resumeChapter && info.chapters.some((ch) => ch.key === resumeChapter)) {
            return resumeChapter;
          }
          if (prev && info.chapters.some((ch) => ch.key === prev)) return prev;
          return info.chapters[0].key;
        });
        if (resumePage !== null && resumePage > 0) {
          setPageIndex(resumePage);
        }
      } catch (err) {
        if (!cancelled) setError(errorTextOf(t, err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [repoId, fileId, t]);

  // 加载页列表。
  useEffect(() => {
    if (!repoId || !fileId || meta?.encrypted) {
      setPages([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await mangaPages(repoId, fileId, chapterKey);
        if (cancelled) return;
        setPages(res.pages);
        if (pendingJumpEndRef.current) {
          pendingJumpEndRef.current = false;
          setPageIndex(Math.max(0, res.pages.length - 1));
        } else {
          setPageIndex((prev) => clampMangaPage(prev, res.pages.length));
        }
        setPan({ x: 0, y: 0 });
        loadedKeysRef.current.clear();
        inflightKeysRef.current.clear();
        setPageUrls({});
        setStripWindow([]);
      } catch (err) {
        if (!cancelled) setError(errorTextOf(t, err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [repoId, fileId, chapterKey, meta?.encrypted, t]);

  useEffect(() => {
    if (zoom <= 1) setPan({ x: 0, y: 0 });
  }, [zoom]);

  const currentVisible = useMemo(
    () =>
      mode === "strip"
        ? stripWindow
        : visiblePageIndices(pageIndex, pages.length, mode, doubleCoverOffset),
    [mode, stripWindow, pageIndex, pages.length, doubleCoverOffset],
  );

  // 按需解析可见页 + 预加载邻页（并发度 = 2 + 取消回滚防饥饿 + 有界窗口回收）。
  useEffect(() => {
    if (!foreground || !repoId || !fileId || pages.length === 0) return;
    let cancelled = false;
    const targets = new Set<number>(currentVisible);
    if (mode !== "strip") {
      targets.add(clampMangaPage(pageIndex - 1, pages.length));
      for (let d = 1; d <= preloadAhead; d += 1) {
        targets.add(clampMangaPage(pageIndex + d, pages.length));
      }
    }
    const keysToLoad = Array.from(targets)
      .map((idx) => pages[idx])
      .filter(
        (k): k is string =>
          Boolean(k) && !loadedKeysRef.current.has(k) && !inflightKeysRef.current.has(k),
      );
    if (keysToLoad.length === 0) return;
    for (const key of keysToLoad) inflightKeysRef.current.add(key);

    const maxResident = Math.max(16, preloadAhead * 3 + 8);
    const pageIndexByKey = new Map<string, number>();
    for (let i = 0; i < pages.length; i += 1) pageIndexByKey.set(pages[i], i);

    let cursor = 0;
    const workerCount = Math.min(2, keysToLoad.length);
    const runWorker = async () => {
      while (!cancelled && cursor < keysToLoad.length) {
        const key = keysToLoad[cursor];
        cursor += 1;
        try {
          const img = await mangaPageImage(repoId, fileId, key, chapterKey, 1800);
          inflightKeysRef.current.delete(key);
          if (cancelled) return;
          loadedKeysRef.current.add(key);
          const url = assetUrl(img.path);
          setPageUrls((prev) => {
            const next: Record<string, string> = { ...prev, [key]: url };
            const keys = Object.keys(next);
            if (keys.length > maxResident) {
              keys.sort((a, b) => {
                const da = Math.abs((pageIndexByKey.get(a) ?? 0) - pageIndex);
                const db = Math.abs((pageIndexByKey.get(b) ?? 0) - pageIndex);
                return db - da;
              });
              const evictCount = keys.length - maxResident;
              for (let i = 0; i < evictCount; i += 1) {
                const victim = keys[i];
                delete next[victim];
                loadedKeysRef.current.delete(victim);
              }
            }
            return next;
          });
        } catch {
          inflightKeysRef.current.delete(key);
        }
      }
    };
    for (let i = 0; i < workerCount; i += 1) {
      void runWorker();
    }
    return () => {
      cancelled = true;
      for (let i = cursor; i < keysToLoad.length; i += 1) {
        inflightKeysRef.current.delete(keysToLoad[i]);
      }
    };
  }, [foreground, repoId, fileId, chapterKey, pages, currentVisible, pageIndex, mode, preloadAhead]);

  // 进度防抖持久化。
  useEffect(() => {
    if (!repoId || !fileId || pages.length === 0) return;
    const timer = window.setTimeout(() => {
      const durationSec = Math.max(0, Math.round((Date.now() - openedAtRef.current) / 1000));
      void workRecordReading({
        repoId,
        fileId,
        kind: "manga",
        chapterKey,
        pageIndex,
        pageCount: pages.length,
        progress: mangaProgress(pageIndex, pages.length),
        durationSec,
      });
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [repoId, fileId, chapterKey, pageIndex, pages.length]);

  const chapters = meta?.chapters ?? [];
  const activeChapterIndex = chapters.findIndex((ch) => ch.key === chapterKey);

  const jumpChapter = useCallback(
    (delta: -1 | 1, toEnd = false) => {
      if (activeChapterIndex < 0) return;
      const target = chapters[activeChapterIndex + delta];
      if (!target) return;
      pendingJumpEndRef.current = toEnd;
      setChapterKey(target.key);
      if (!toEnd) setPageIndex(0);
    },
    [activeChapterIndex, chapters],
  );

  const turnPage = useCallback(
    (delta: -1 | 1) => {
      const next = stepMangaPage(pageIndex, pages.length, mode, delta, doubleCoverOffset);
      if (next === pageIndex && pages.length > 0) {
        if (delta === 1 && activeChapterIndex >= 0 && activeChapterIndex < chapters.length - 1) {
          jumpChapter(1, false);
          return;
        }
        if (delta === -1 && activeChapterIndex > 0) {
          jumpChapter(-1, true);
          return;
        }
      }
      setPageIndex(next);
      setPan({ x: 0, y: 0 });
    },
    [pageIndex, pages.length, mode, doubleCoverOffset, activeChapterIndex, chapters.length, jumpChapter],
  );

  const handleStageClick = useCallback(
    (e: MouseEvent<HTMLElement>) => {
      if (dragRef.current) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("button, input, select, a, textarea")) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const ratioX = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
      const action = resolveMangaStageClick(ratioX, mode, direction, railsOpen);
      if (action === "close-rails") setRailsOpen(false);
      else if (action === "prev") turnPage(-1);
      else if (action === "next") turnPage(1);
      else setHudPinned((pinned) => !pinned);
    },
    [mode, direction, railsOpen, turnPage],
  );

  const handleStageDoubleClick = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const handlePointerDown = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      if (zoom <= 1 || e.button !== 0) return;
      dragRef.current = { startX: e.clientX, startY: e.clientY, originX: pan.x, originY: pan.y };
      setIsPanning(true);
      e.currentTarget.setPointerCapture?.(e.pointerId);
    },
    [zoom, pan.x, pan.y],
  );

  const handlePointerMove = useCallback((e: PointerEvent<HTMLElement>) => {
    if (!dragRef.current) return;
    pendingPanRef.current = {
      x: dragRef.current.originX + (e.clientX - dragRef.current.startX),
      y: dragRef.current.originY + (e.clientY - dragRef.current.startY),
    };
    if (panRafRef.current !== null) return;
    panRafRef.current = window.requestAnimationFrame(() => {
      panRafRef.current = null;
      const next = pendingPanRef.current;
      pendingPanRef.current = null;
      if (next) setPan(next);
    });
  }, []);

  const handlePointerUp = useCallback(() => {
    if (!dragRef.current) return;
    window.setTimeout(() => {
      dragRef.current = null;
    }, 0);
    setIsPanning(false);
  }, []);

  const handleStageWheel = useCallback((e: WheelEvent<HTMLElement>) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    setZoom((z) => clampMangaZoom(z + (e.deltaY < 0 ? 0.12 : -0.12)));
  }, []);

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      if (railsOpen) {
        e.preventDefault();
        setRailsOpen(false);
        return;
      }
      if (hudPinned) {
        e.preventDefault();
        setHudPinned(false);
        return;
      }
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      turnPage(direction === "rtl" ? 1 : -1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      turnPage(direction === "rtl" ? -1 : 1);
    } else if (e.key === "ArrowDown" || e.key === " " || e.key === "PageDown") {
      e.preventDefault();
      turnPage(1);
    } else if (e.key === "ArrowUp" || e.key === "PageUp") {
      e.preventDefault();
      turnPage(-1);
    } else if (e.key === "Home") {
      e.preventDefault();
      setPageIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setPageIndex(Math.max(0, pages.length - 1));
    } else if (e.key.toLowerCase() === "f") {
      e.preventDefault();
      toggleFullscreen();
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      setZoom((z) => clampMangaZoom(z + 0.15));
    } else if (e.key === "-") {
      e.preventDefault();
      setZoom((z) => clampMangaZoom(z - 0.15));
    } else if (e.key === "0") {
      e.preventDefault();
      setZoom(1);
      setPan({ x: 0, y: 0 });
    }
  };

  const handleRootMouseMove = useCallback((e: MouseEvent<HTMLDivElement>) => {
    const cached = rootRectRef.current;
    const rect = cached ?? e.currentTarget.getBoundingClientRect();
    if (!cached) rootRectRef.current = { top: rect.top, bottom: rect.bottom };
    const next = e.clientY - rect.top <= 48 || rect.bottom - e.clientY <= 52;
    setEdgeHovered((prev) => (prev === next ? prev : next));
  }, []);

  const handleRootMouseLeave = useCallback(() => {
    setEdgeHovered(false);
    setHudHovered(false);
  }, []);

  if (!fileId) {
    return <div className="panel-empty">{t("manga.reader.empty")}</div>;
  }

  const hudVisible = railsOpen || hudHovered || edgeHovered || hudPinned;
  const orderedVisible =
    mode === "double" && direction === "rtl" ? [...currentVisible].reverse() : currentVisible;
  const activeChapter = chapters.find((ch) => ch.key === chapterKey);
  const fallbackTitle = app.selectedFile?.id === fileId ? app.selectedFile.relative_path : "";
  const modeLabel = t(
    mode === "single"
      ? "manga.reader.modeSingle"
      : mode === "double"
        ? "manga.reader.modeDouble"
        : "manga.reader.modeStrip",
  );
  const scrubberPct = pages.length > 1 ? `${(pageIndex / (pages.length - 1)) * 100}%` : "0%";
  const zoomPct = `${((zoom - MIN_MANGA_ZOOM) / (MAX_MANGA_ZOOM - MIN_MANGA_ZOOM)) * 100}%`;
  const stageTransform =
    zoom !== 1 || pan.x !== 0 || pan.y !== 0
      ? `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`
      : undefined;

  return (
    <div
      ref={rootRef}
      className={`panel-shell mr-root bg-${canvasBg}`}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onMouseMove={handleRootMouseMove}
      onMouseLeave={handleRootMouseLeave}
    >
      <header
        className={`mr-hud-top${hudVisible ? "" : " mr-hud-hidden"}`}
        onMouseEnter={() => setHudHovered(true)}
        onMouseLeave={() => setHudHovered(false)}
      >
        <div className="mr-hud-title">
          <strong>{activeChapter?.title ?? fallbackTitle}</strong>
          <span className="mr-mode-pill">{modeLabel}</span>
        </div>
        <div className="mr-hud-top-right">
          <button
            type="button"
            className="mr-chapter-nav-btn"
            onClick={toggleFullscreen}
            title={isFullscreen ? t("manga.reader.exitFullscreen") : t("manga.reader.fullscreen")}
          >
            {isFullscreen ? t("manga.reader.exitFullscreen") : t("manga.reader.fullscreen")}
          </button>
          <span className="mr-page-pill">
            {t("manga.reader.pageLabel", {
              current: pages.length > 0 ? pageIndex + 1 : 0,
              total: pages.length,
            })}
          </span>
          <ReaderMoreMenu
            expanded={railsOpen}
            anyActive={railsOpen}
            onToggle={() => setRailsOpen((o) => !o)}
            t={t}
          />
        </div>
      </header>

      {error && <div className="pf-error mr-error-toast">{error}</div>}

      <main
        className={`mr-stage mode-${mode} fit-${fit}${zoom > 1 ? " is-pannable" : ""}${isPanning ? " is-panning" : ""}`}
        onClick={handleStageClick}
        onDoubleClick={handleStageDoubleClick}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleStageWheel}
        title={zoom > 1 ? t("manga.reader.panHint") : t("manga.reader.hudHint")}
      >
        {meta?.encrypted ? (
          <div className="panel-empty">{t("manga.reader.encrypted")}</div>
        ) : mode === "strip" ? (
          <div className="mr-stage-inner" style={{ transform: stageTransform }}>
            <MangaStripStage
              pages={pages}
              pageUrls={pageUrls}
              pageIndex={pageIndex}
              preloadAhead={preloadAhead}
              onVisibleRangeChange={setStripWindow}
              onActivePageChange={setPageIndex}
            />
          </div>
        ) : (
          <div
            className={`mr-stage-inner${mode === "double" && orderedVisible.length === 2 ? " is-spread" : ""}`}
            style={{ transform: stageTransform }}
          >
            {orderedVisible.map((idx, pos) => {
              const key = pages[idx];
              const url = key ? pageUrls[key] : undefined;
              const isSpreadLeft = mode === "double" && orderedVisible.length === 2 && pos === 0;
              const isSpreadRight = mode === "double" && orderedVisible.length === 2 && pos === 1;
              return (
                <div
                  key={key ?? idx}
                  className={`mr-page-slot${isSpreadLeft ? " is-left" : ""}${isSpreadRight ? " is-right" : ""}`}
                >
                  {url ? (
                    <img src={url} alt={`${idx + 1}`} className="mr-page-img" draggable={false} />
                  ) : (
                    <div className="mr-page-loading">{idx + 1}</div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </main>

      <footer
        className={`mr-hud-bottom${hudVisible ? "" : " mr-hud-hidden"}`}
        onMouseEnter={() => setHudHovered(true)}
        onMouseLeave={() => setHudHovered(false)}
      >
        {chapters.length > 1 && (
          <button
            type="button"
            className="mr-chapter-nav-btn"
            disabled={activeChapterIndex <= 0}
            onClick={() => jumpChapter(-1, false)}
          >
            {t("manga.reader.prevChapter")}
          </button>
        )}
        <button
          type="button"
          className="mr-icon-btn"
          disabled={pageIndex <= 0 && activeChapterIndex <= 0}
          onClick={() => turnPage(-1)}
          title={t("manga.reader.prevPage")}
          aria-label={t("manga.reader.prevPage")}
        >
          <ChevronLeftIcon size={16} />
        </button>

        <div className="mr-scrubber-wrap">
          <input
            type="range"
            className="mp-size-range mr-scrubber"
            min={0}
            max={Math.max(0, pages.length - 1)}
            step={1}
            value={Math.min(pageIndex, Math.max(0, pages.length - 1))}
            disabled={pages.length <= 1}
            style={{ "--range-pct": scrubberPct } as CSSProperties}
            aria-label={t("manga.reader.jumpPage")}
            onChange={(e) => setPageIndex(clampMangaPage(Number(e.target.value), pages.length))}
          />
          <span className="mr-scrubber-text">
            {t("manga.reader.pageLabel", {
              current: pages.length > 0 ? pageIndex + 1 : 0,
              total: pages.length,
            })}
          </span>
        </div>

        <button
          type="button"
          className="mr-icon-btn"
          disabled={
            pageIndex >= Math.max(0, pages.length - 1) &&
            (activeChapterIndex < 0 || activeChapterIndex >= chapters.length - 1)
          }
          onClick={() => turnPage(1)}
          title={t("manga.reader.nextPage")}
          aria-label={t("manga.reader.nextPage")}
        >
          <ChevronRightIcon size={16} />
        </button>
        {chapters.length > 1 && (
          <button
            type="button"
            className="mr-chapter-nav-btn"
            disabled={activeChapterIndex < 0 || activeChapterIndex >= chapters.length - 1}
            onClick={() => jumpChapter(1, false)}
          >
            {t("manga.reader.nextChapter")}
          </button>
        )}

        <span className="mr-hud-sep" aria-hidden="true" />

        <div className="mr-zoom-controls">
          <button
            type="button"
            className="mr-icon-btn"
            onClick={() => setZoom((z) => clampMangaZoom(z - 0.15))}
            title={t("manga.reader.zoomOut")}
            aria-label={t("manga.reader.zoomOut")}
          >
            <ZoomOutIcon size={14} />
          </button>
          <button
            type="button"
            className="mr-zoom-btn"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
            title={t("manga.reader.zoomReset")}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            className="mr-icon-btn"
            onClick={() => setZoom((z) => clampMangaZoom(z + 0.15))}
            title={t("manga.reader.zoomIn")}
            aria-label={t("manga.reader.zoomIn")}
          >
            <ZoomInIcon size={14} />
          </button>
        </div>
      </footer>

      {railsOpen && (
        <aside className="mr-rail mr-rail-left">
          <div className="mr-rail-tabs">
            <button
              type="button"
              className={`mr-rail-tab${leftTab === "chapters" ? " active" : ""}`}
              onClick={() => setLeftTab("chapters")}
            >
              {t("manga.reader.chapters")}
            </button>
            <button
              type="button"
              className={`mr-rail-tab${leftTab === "pages" ? " active" : ""}`}
              onClick={() => setLeftTab("pages")}
            >
              {t("manga.reader.jumpPage")}
            </button>
            <button
              type="button"
              className={`mr-rail-tab${leftTab === "bookmarks" ? " active" : ""}`}
              onClick={() => setLeftTab("bookmarks")}
            >
              {t("manga.reader.bookmark")}
            </button>
          </div>
          <div className="mr-rail-scroll">
            {leftTab === "chapters" ? (
              chapters.length > 0 ? (
                chapters.map((ch) => (
                  <button
                    key={ch.key}
                    type="button"
                    className={`mr-rail-item${chapterKey === ch.key ? " active" : ""}`}
                    onClick={() => {
                      setChapterKey(ch.key);
                      setPageIndex(0);
                    }}
                  >
                    <span className="mr-rail-item-title">{ch.title}</span>
                    <span className="mr-rail-item-count">{ch.pageCount}</span>
                  </button>
                ))
              ) : (
                <div className="mr-rail-empty">{t("manga.reader.chapterListEmpty")}</div>
              )
            ) : leftTab === "pages" ? (
              <div className="mr-page-jump-grid">
                {pages.map((key, idx) => (
                  <button
                    key={key}
                    type="button"
                    className={`mr-page-jump-btn${pageIndex === idx ? " active" : ""}`}
                    onClick={() => setPageIndex(idx)}
                  >
                    {idx + 1}
                  </button>
                ))}
              </div>
            ) : (
              <MangaBookmarksTab
                repoId={repoId}
                fileId={fileId}
                chapterKey={chapterKey}
                chapterTitle={activeChapter?.title ?? ""}
                pageIndex={pageIndex}
                pageCount={pages.length}
                onJump={(ck, pi) => {
                  if (ck !== chapterKey) setChapterKey(ck);
                  setPageIndex(pi);
                }}
                t={t}
              />
            )}
          </div>
        </aside>
      )}

      {railsOpen && (
        <aside className="mr-rail mr-rail-right">
          <div className="mr-rail-head">{t("manga.reader.more")}</div>
          <div className="mr-rail-scroll">
            <div className="mr-opt-group">
              <div className="mr-opt-label">{t("manga.reader.layoutLabel")}</div>
              <div className="mr-seg">
                {(["single", "double", "strip"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`mr-seg-btn${mode === m ? " active" : ""}`}
                    onClick={() => updateSetting("layoutMode", m)}
                  >
                    {t(
                      m === "single"
                        ? "manga.reader.modeSingle"
                        : m === "double"
                          ? "manga.reader.modeDouble"
                          : "manga.reader.modeStrip",
                    )}
                  </button>
                ))}
              </div>
            </div>

            <div className="mr-opt-group">
              <label className="mr-opt-switch-row">
                <span>{t("manga.reader.doubleCoverOffset")}</span>
                <input
                  type="checkbox"
                  checked={doubleCoverOffset}
                  onChange={(e) => updateSetting("doubleCoverOffset", e.target.checked)}
                />
              </label>
            </div>

            <div className="mr-opt-group">
              <div className="mr-opt-label">{t("manga.reader.directionLabel")}</div>
              <div className="mr-seg">
                {(["rtl", "ltr"] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    className={`mr-seg-btn${direction === d ? " active" : ""}`}
                    onClick={() => updateSetting("direction", d)}
                  >
                    {t(d === "rtl" ? "manga.reader.dirRtl" : "manga.reader.dirLtr")}
                  </button>
                ))}
              </div>
            </div>

            <div className="mr-opt-group">
              <div className="mr-opt-label">{t("manga.reader.fitLabel")}</div>
              <div className="mr-seg mr-seg-wrap">
                {(["contain", "width", "height", "original"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    className={`mr-seg-btn${fit === f ? " active" : ""}`}
                    onClick={() => updateSetting("fitMode", f)}
                  >
                    {t(
                      f === "contain"
                        ? "manga.reader.fitContain"
                        : f === "width"
                          ? "manga.reader.fitWidth"
                          : f === "height"
                            ? "manga.reader.fitHeight"
                            : "manga.reader.fitOriginal",
                    )}
                  </button>
                ))}
              </div>
            </div>

            <div className="mr-opt-group">
              <div className="mr-opt-label">{t("manga.reader.bgLabel")}</div>
              <div className="mr-seg">
                {(
                  [
                    ["theme", "manga.reader.bgTheme"],
                    ["dark", "manga.reader.bgDark"],
                    ["black", "manga.reader.bgBlack"],
                  ] as const
                ).map(([bg, labelKey]) => (
                  <button
                    key={bg}
                    type="button"
                    className={`mr-seg-btn${canvasBg === bg ? " active" : ""}`}
                    onClick={() => updateSetting("canvasBg", bg)}
                  >
                    {t(labelKey)}
                  </button>
                ))}
              </div>
            </div>

            <div className="mr-opt-group">
              <div className="mr-opt-label-row">
                <span className="mr-opt-label">{t("manga.reader.zoomLabel")}</span>
                <span className="mr-opt-value">{Math.round(zoom * 100)}%</span>
              </div>
              <input
                type="range"
                className="mp-size-range mr-zoom-range"
                min={MIN_MANGA_ZOOM}
                max={MAX_MANGA_ZOOM}
                step={0.05}
                value={zoom}
                style={{ "--range-pct": zoomPct } as CSSProperties}
                aria-label={t("manga.reader.zoomLabel")}
                onChange={(e) => setZoom(clampMangaZoom(Number(e.target.value)))}
              />
            </div>
          </div>
        </aside>
      )}
    </div>
  );
}
