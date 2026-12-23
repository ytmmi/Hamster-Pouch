/**
 * 漫画阅读器面板（`mangareader`）：
 * - 支持单页 / 双页 / 条漫、RTL / LTR、适应模式、缩放与键盘翻页；
 * - 「更多」按钮复用图书阅读器的 `ReaderMoreMenu`（图标与行为一致：开关左右两栏）；
 * - 按 `Escape` 先收起边栏并 `e.preventDefault()`，不误触发返回上一界面快捷键；
 * - 阅读进度与时长经 `workRecordReading` 持久化。
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent,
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
import "../workPanels.css";
import type { MangaMetaView } from "../../shared/types";
import {
  clampMangaPage,
  clampMangaZoom,
  mangaProgress,
  stepMangaPage,
  visiblePageIndices,
  type MangaDirection,
  type MangaFitMode,
  type MangaLayoutMode,
} from "./mangaReaderHelpers";

export function MangaReaderPanel(): JSX.Element {
  const app = useApp();
  const { t, repoId } = app;

  const [fileId, setFileId] = useState<string | null>(
    () => getMangaReadRequest()?.fileId ?? (app.selectedFile?.marks.includes("manga") ? app.selectedFile.id : null),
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
  const [zoom, setZoom] = useState(1);
  const [leftOpen, setLeftOpen] = useState(false);
  const [rightOpen, setRightOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openedAtRef = useRef<number>(Date.now());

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
        if (!chapterKey && info.chapters.length > 0) {
          setChapterKey(info.chapters[0].key);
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
        setPageIndex((prev) => clampMangaPage(prev, res.pages.length));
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
      .filter((k) => k && !pageUrls[k]);
    if (keysToLoad.length === 0) return;

    void (async () => {
      for (const key of keysToLoad) {
        if (cancelled) break;
        try {
          const img = await mangaPageImage(repoId, fileId, key, chapterKey, 1800);
          if (cancelled) break;
          setPageUrls((prev) => ({ ...prev, [key]: assetUrl(img.path) }));
        } catch {
          // 单页失败不阻塞整本阅读
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [repoId, fileId, chapterKey, pages, currentVisible, pageIndex, mode, pageUrls]);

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
    const anyOpen = leftOpen || rightOpen;
    setLeftOpen(!anyOpen);
    setRightOpen(!anyOpen);
  }, [leftOpen, rightOpen]);

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && (leftOpen || rightOpen)) {
      e.preventDefault();
      e.stopPropagation();
      setLeftOpen(false);
      setRightOpen(false);
      return;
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

  const orderedVisible =
    mode === "double" && direction === "rtl"
      ? [...currentVisible].reverse()
      : currentVisible;

  return (
    <div
      className="panel-shell manga-reader-panel"
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      <div className="manga-reader-topbar">
        <div className="manga-reader-nav">
          <button
            type="button"
            className="br-btn"
            disabled={pageIndex <= 0}
            onClick={() => turnPage(-1)}
          >
            {t("manga.reader.prevPage")}
          </button>
          <span className="manga-page-indicator">
            {t("manga.reader.pageLabel", {
              current: pages.length > 0 ? pageIndex + 1 : 0,
              total: pages.length,
            })}
          </span>
          <button
            type="button"
            className="br-btn"
            disabled={pageIndex >= Math.max(0, pages.length - 1)}
            onClick={() => turnPage(1)}
          >
            {t("manga.reader.nextPage")}
          </button>
        </div>

        <ReaderMoreMenu
          expanded={leftOpen && rightOpen}
          anyActive={leftOpen || rightOpen}
          onToggle={toggleRails}
          t={t}
        />
      </div>

      {error && <div className="pf-error">{error}</div>}

      <div className="manga-reader-body">
        {leftOpen && (
          <aside className="manga-reader-rail left">
            <div className="manga-rail-title">{t("manga.reader.chapters")}</div>
            {meta?.chapters && meta.chapters.length > 0 ? (
              meta.chapters.map((ch) => (
                <button
                  key={ch.key}
                  type="button"
                  className={`menu-item small${chapterKey === ch.key ? " active" : ""}`}
                  onClick={() => {
                    setChapterKey(ch.key);
                    setPageIndex(0);
                  }}
                >
                  {ch.title} ({ch.pageCount})
                </button>
              ))
            ) : (
              <div className="pf-collapsed">{t("manga.preview.pages", { count: pages.length })}</div>
            )}
          </aside>
        )}

        <main className={`manga-reader-stage mode-${mode} fit-${fit}`}>
          {meta?.encrypted ? (
            <div className="panel-empty">{t("manga.reader.encrypted")}</div>
          ) : (
            <div
              className="manga-stage-inner"
              style={{ transform: zoom !== 1 ? `scale(${zoom})` : undefined }}
            >
              {orderedVisible.map((idx) => {
                const key = pages[idx];
                const url = key ? pageUrls[key] : undefined;
                return (
                  <div key={key ?? idx} className="manga-page-slot">
                    {url ? (
                      <img src={url} alt={`${idx + 1}`} className="manga-page-img" />
                    ) : (
                      <div className="manga-page-loading">{idx + 1}</div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </main>

        {rightOpen && (
          <aside className="manga-reader-rail right">
            <div className="manga-rail-title">{t("manga.reader.more")}</div>
            <div className="manga-option-group">
              {(["single", "double", "strip"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`menu-item small${mode === m ? " active" : ""}`}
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
            <div className="manga-option-group">
              {(["rtl", "ltr"] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  className={`menu-item small${direction === d ? " active" : ""}`}
                  onClick={() => setDirection(d)}
                >
                  {t(d === "rtl" ? "manga.reader.dirRtl" : "manga.reader.dirLtr")}
                </button>
              ))}
            </div>
            <div className="manga-option-group">
              {(["contain", "width", "height", "original"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`menu-item small${fit === f ? " active" : ""}`}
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
            <button type="button" className="menu-item small" onClick={() => setZoom(1)}>
              {t("manga.reader.zoomReset")} ({Math.round(zoom * 100)}%)
            </button>
          </aside>
        )}
      </div>
    </div>
  );
}
