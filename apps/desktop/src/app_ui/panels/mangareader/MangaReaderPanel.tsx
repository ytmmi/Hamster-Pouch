/**
 * 漫画阅读器面板（`mangareader`）：
 * - 100% 全画布阅读舞台 + 3 档一键切换背景（跟随主题 / 沉浸暗灰[默认] / 纯黑）；
 * - 三区点击交互（单/双页左右 30% 按 RTL/LTR 翻页，中央 40% 显隐悬浮 HUD；条漫中央显隐）；
 * - 自动隐藏毛玻璃悬浮顶栏/底栏（可拖动页码滑条 + 缩放控制 + 章节/模式提示）；
 * - 悬浮覆盖式毛玻璃左右侧栏（绝不挤压舞台），左栏支持章节目录与页码快速跳转网格，
 *   右栏支持布局、方向、适应、背景、缩放分段控制；
 * - 「更多」按钮复用图书阅读器的 `ReaderMoreMenu`；
 * - 按 `Escape` 优先关闭侧栏，其次取消 HUD 固定；
 * - 支持 `Ctrl+wheel` 缩放，阅读进度与时长经 `workRecordReading` 持久化。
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
  type WheelEvent,
} from "react";

import { useApp } from "../../core/AppContext";
import { getMangaReadRequest, subscribeMangaRead } from "../../core/mangaReadStore";
import { ReaderMoreMenu } from "../bookreader/ReaderMoreMenu";
import {
  mangaMeta,
  mangaPageImage,
  mangaPages,
  workRecordReading,
} from "../../shared/api";
import { assetUrl } from "../../shared/assetUrl";
import { errorTextOf } from "../../shared/api/response";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "../shared/icons";
import "../workPanels.css";
import type { MangaMetaView } from "../../shared/types";
import {
  MAX_MANGA_ZOOM,
  MIN_MANGA_ZOOM,
  clampMangaPage,
  clampMangaZoom,
  mangaProgress,
  resolveMangaStageClick,
  stepMangaPage,
  visiblePageIndices,
  type MangaCanvasBg,
  type MangaDirection,
  type MangaFitMode,
  type MangaLayoutMode,
} from "./mangaReaderHelpers";

type LeftRailTab = "chapters" | "pages";

export function MangaReaderPanel(): JSX.Element {
  const app = useApp();
  const { t, repoId } = app;

  const [fileId, setFileId] = useState<string | null>(
    () =>
      getMangaReadRequest()?.fileId ??
      (app.selectedFile?.marks.includes("manga") ? app.selectedFile.id : null),
  );
  const [chapterKey, setChapterKey] = useState<string | null>(
    () => getMangaReadRequest()?.chapterKey ?? null,
  );
  const [meta, setMeta] = useState<MangaMetaView | null>(null);
  const [pages, setPages] = useState<string[]>([]);
  const [pageIndex, setPageIndex] = useState<number>(() => getMangaReadRequest()?.pageIndex ?? 0);
  const [pageUrls, setPageUrls] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<MangaLayoutMode>("single");
  const [direction, setDirection] = useState<MangaDirection>("rtl");
  const [fit, setFit] = useState<MangaFitMode>("contain");
  const [canvasBg, setCanvasBg] = useState<MangaCanvasBg>("dark");
  const [zoom, setZoom] = useState(1);
  const [leftTab, setLeftTab] = useState<LeftRailTab>("chapters");
  const [railsOpen, setRailsOpen] = useState(false);
  const [hudHovered, setHudHovered] = useState(false);
  const [edgeHovered, setEdgeHovered] = useState(false);
  const [hudPinned, setHudPinned] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openedAtRef = useRef<number>(Date.now());
  const loadedKeysRef = useRef<Set<string>>(new Set());

  // 订阅来自漫画预览 / 漫画档案的打开请求。
  useEffect(() => {
    const apply = () => {
      const req = getMangaReadRequest();
      if (!req) return;
      setFileId(req.fileId);
      setChapterKey(req.chapterKey ?? null);
      setPageIndex(req.pageIndex ?? 0);
      openedAtRef.current = Date.now();
    };
    return subscribeMangaRead(apply);
  }, []);

  // 加载元信息。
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
        setChapterKey((prev) => {
          if (info.chapters.length === 0) return null;
          if (prev && info.chapters.some((ch) => ch.key === prev)) return prev;
          return info.chapters[0].key;
        });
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
        setPageIndex((prev) => clampMangaPage(prev, res.pages.length));
        loadedKeysRef.current.clear();
        setPageUrls({});
      } catch (err) {
        if (!cancelled) setError(errorTextOf(t, err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [repoId, fileId, chapterKey, meta?.encrypted, t]);

  const currentVisible = useMemo(() => {
    if (mode === "strip") {
      return pages.map((_, idx) => idx);
    }
    return visiblePageIndices(pageIndex, pages.length, mode);
  }, [mode, pageIndex, pages]);

  // 按需解析当前可见页 + 预加载邻页。
  useEffect(() => {
    if (!repoId || !fileId || pages.length === 0) return;
    let cancelled = false;
    const targets = new Set<number>(currentVisible);
    if (mode !== "strip") {
      for (const delta of [1, 2, -1]) {
        const next = clampMangaPage(pageIndex + delta, pages.length);
        targets.add(next);
      }
    }
    const keysToLoad = Array.from(targets)
      .slice(0, mode === "strip" ? 24 : 8)
      .map((idx) => pages[idx])
      .filter((k) => k && !loadedKeysRef.current.has(k));
    if (keysToLoad.length === 0) return;
    for (const key of keysToLoad) {
      loadedKeysRef.current.add(key);
    }

    void (async () => {
      for (const key of keysToLoad) {
        if (cancelled) break;
        try {
          const img = await mangaPageImage(repoId, fileId, key, chapterKey, 1800);
          if (cancelled) break;
          setPageUrls((prev) => ({ ...prev, [key]: assetUrl(img.path) }));
        } catch {
          loadedKeysRef.current.delete(key);
          // 单页失败不阻塞整本阅读
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [repoId, fileId, chapterKey, pages, currentVisible, pageIndex, mode]);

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

  const turnPage = useCallback(
    (delta: -1 | 1) => {
      setPageIndex((prev) => stepMangaPage(prev, pages.length, mode, delta));
    },
    [pages.length, mode],
  );

  const toggleRails = useCallback(() => {
    setRailsOpen((open) => !open);
  }, []);

  const handleStageClick = useCallback(
    (e: MouseEvent<HTMLElement>) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("button, input, select, a, textarea")) return;
      const selection = window.getSelection()?.toString() ?? "";
      if (selection.trim().length > 0) return;

      const rect = e.currentTarget.getBoundingClientRect();
      const ratioX = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
      const action = resolveMangaStageClick(ratioX, mode, direction, railsOpen);
      if (action === "close-rails") {
        setRailsOpen(false);
      } else if (action === "prev") {
        turnPage(-1);
      } else if (action === "next") {
        turnPage(1);
      } else {
        setHudPinned((pinned) => !pinned);
      }
    },
    [mode, direction, railsOpen, turnPage],
  );

  const handleStageWheel = useCallback((e: WheelEvent<HTMLElement>) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.12 : -0.12;
    setZoom((z) => clampMangaZoom(z + delta));
  }, []);

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      if (railsOpen) {
        e.preventDefault();
        e.stopPropagation();
        setRailsOpen(false);
        return;
      }
      if (hudPinned) {
        e.preventDefault();
        e.stopPropagation();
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
    } else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      setZoom((z) => clampMangaZoom(z + 0.15));
    } else if (e.key === "-") {
      e.preventDefault();
      setZoom((z) => clampMangaZoom(z - 0.15));
    } else if (e.key === "0") {
      e.preventDefault();
      setZoom(1);
    }
  };

  if (!fileId) {
    return <div className="panel-empty">{t("manga.reader.empty")}</div>;
  }

  const handleRootMouseMove = useCallback((e: MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nearTop = e.clientY - rect.top <= 48;
    const nearBottom = rect.bottom - e.clientY <= 52;
    const next = nearTop || nearBottom;
    setEdgeHovered((prev) => (prev === next ? prev : next));
  }, []);

  const handleRootMouseLeave = useCallback(() => {
    setEdgeHovered(false);
    setHudHovered(false);
  }, []);

  const hudVisible = railsOpen || hudHovered || edgeHovered || hudPinned;
  const orderedVisible =
    mode === "double" && direction === "rtl"
      ? [...currentVisible].reverse()
      : currentVisible;

  const activeChapter = meta?.chapters.find((ch) => ch.key === chapterKey);
  const fallbackTitle = app.selectedFile?.id === fileId ? app.selectedFile.relative_path : "";
  const modeLabel = t(
    mode === "single"
      ? "manga.reader.modeSingle"
      : mode === "double"
        ? "manga.reader.modeDouble"
        : "manga.reader.modeStrip",
  );
  const scrubberPct =
    pages.length > 1 ? `${(pageIndex / (pages.length - 1)) * 100}%` : "0%";
  const zoomPct = `${((zoom - MIN_MANGA_ZOOM) / (MAX_MANGA_ZOOM - MIN_MANGA_ZOOM)) * 100}%`;

  return (
    <div
      className={`panel-shell mr-root bg-${canvasBg}`}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onMouseMove={handleRootMouseMove}
      onMouseLeave={handleRootMouseLeave}
    >
      {/* 悬浮毛玻璃顶栏 */}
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
          <span className="mr-page-pill">
            {t("manga.reader.pageLabel", {
              current: pages.length > 0 ? pageIndex + 1 : 0,
              total: pages.length,
            })}
          </span>
          <ReaderMoreMenu
            expanded={railsOpen}
            anyActive={railsOpen}
            onToggle={toggleRails}
            t={t}
          />
        </div>
      </header>

      {error && <div className="pf-error mr-error-toast">{error}</div>}

      {/* 100% 全画布阅读舞台 */}
      <main
        className={`mr-stage mode-${mode} fit-${fit}`}
        onClick={handleStageClick}
        onWheel={handleStageWheel}
        title={t("manga.reader.hudHint")}
      >
        {meta?.encrypted ? (
          <div className="panel-empty">{t("manga.reader.encrypted")}</div>
        ) : (
          <div
            className={`mr-stage-inner${mode === "double" && orderedVisible.length === 2 ? " is-spread" : ""}`}
            style={{ transform: zoom !== 1 ? `scale(${zoom})` : undefined }}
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

      {/* 悬浮毛玻璃底栏：翻页 + 进度滑条 + 缩放 */}
      <footer
        className={`mr-hud-bottom${hudVisible ? "" : " mr-hud-hidden"}`}
        onMouseEnter={() => setHudHovered(true)}
        onMouseLeave={() => setHudHovered(false)}
      >
        <button
          type="button"
          className="mr-icon-btn"
          disabled={pageIndex <= 0}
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
          disabled={pageIndex >= Math.max(0, pages.length - 1)}
          onClick={() => turnPage(1)}
          title={t("manga.reader.nextPage")}
          aria-label={t("manga.reader.nextPage")}
        >
          <ChevronRightIcon size={16} />
        </button>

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
            onClick={() => setZoom(1)}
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

      {/* 悬浮毛玻璃左侧栏：章节 / 页码快速跳转 */}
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
          </div>
          <div className="mr-rail-scroll">
            {leftTab === "chapters" ? (
              meta?.chapters && meta.chapters.length > 0 ? (
                meta.chapters.map((ch) => (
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
            ) : (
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
            )}
          </div>
        </aside>
      )}

      {/* 悬浮毛玻璃右侧栏：布局 / 方向 / 适应 / 画布背景 / 缩放 */}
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
                    onClick={() => setMode(m)}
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
              <div className="mr-opt-label">{t("manga.reader.directionLabel")}</div>
              <div className="mr-seg">
                {(["rtl", "ltr"] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    className={`mr-seg-btn${direction === d ? " active" : ""}`}
                    onClick={() => setDirection(d)}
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
                    onClick={() => setFit(f)}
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
                    onClick={() => setCanvasBg(bg)}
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
