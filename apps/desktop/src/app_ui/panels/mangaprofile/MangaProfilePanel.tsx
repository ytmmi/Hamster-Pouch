/**
 * 漫画档案面板（`mangaprofile`）：
 * - 修复断点续读闭环（传递真实 `lastChapterKey` 与 `lastPageIndex`）；
 * - 多格预览支持切换章节、分页加载（每批 24 页 +「加载更多」）与一键「设为封面」；
 * - 蓝图对象：`read`、`cover`、`tag`、`preview`；零硬编码 `focusPanel`。
 */

import { useEffect, useState, type JSX } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { useApp } from "../../core/AppContext";
import { requestMangaRead } from "../../core/mangaReadStore";
import {
  mangaCover,
  mangaMeta,
  mangaPageImage,
  mangaPages,
  mangaSetCover,
  mangaSetCoverFromPage,
} from "../../shared/api";
import { assetUrl } from "../../shared/assetUrl";
import { errorTextOf } from "../../shared/api/response";
import type { MangaMetaView, TagWithParentsItem } from "../../shared/types";
import { WorkProfileShell } from "../workprofile/WorkProfileShell";

const PREVIEW_PAGE_STEP = 24;

export function MangaProfilePanel(): JSX.Element {
  const app = useApp();
  const { t, repoId, selectedFile } = app;
  const fileId = selectedFile?.id ?? null;
  const isManga = Boolean(selectedFile?.marks.includes("manga"));
  const effectiveFileId = isManga ? fileId : null;

  const [meta, setMeta] = useState<MangaMetaView | null>(null);
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [activeChapterKey, setActiveChapterKey] = useState<string | null>(null);
  const [allPageKeys, setAllPageKeys] = useState<string[]>([]);
  const [visibleLimit, setVisibleLimit] = useState(PREVIEW_PAGE_STEP);
  const [previews, setPreviews] = useState<Array<{ key: string; url: string; index: number }>>([]);

  useEffect(() => {
    if (!repoId || !effectiveFileId) {
      setMeta(null);
      setCoverUrl(null);
      setActiveChapterKey(null);
      setAllPageKeys([]);
      setPreviews([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      const [metaRes, coverRes] = await Promise.allSettled([
        mangaMeta(repoId, effectiveFileId),
        mangaCover(repoId, effectiveFileId),
      ]);
      if (cancelled) return;
      const cover = coverRes.status === "fulfilled" ? coverRes.value : null;
      setCoverUrl(cover ? assetUrl(cover.path) : null);
      const info = metaRes.status === "fulfilled" ? metaRes.value : null;
      setMeta(info);
      setActiveChapterKey(info?.chapters[0]?.key ?? null);
      setVisibleLimit(PREVIEW_PAGE_STEP);
    })();
    return () => {
      cancelled = true;
    };
  }, [repoId, effectiveFileId]);

  useEffect(() => {
    if (!repoId || !effectiveFileId || !meta || meta.encrypted) {
      setAllPageKeys([]);
      setPreviews([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const pageList = await mangaPages(repoId, effectiveFileId, activeChapterKey);
        if (cancelled) return;
        setAllPageKeys(pageList.pages);
        setPreviews([]);
      } catch {
        if (!cancelled) {
          setAllPageKeys([]);
          setPreviews([]);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [repoId, effectiveFileId, meta, activeChapterKey]);

  useEffect(() => {
    if (!repoId || !effectiveFileId || allPageKeys.length === 0) return;
    let cancelled = false;
    const loadedKeys = new Set(previews.map((p) => p.key));
    const slice = allPageKeys.slice(0, visibleLimit);
    const pending: Array<{ key: string; index: number }> = [];
    for (let i = 0; i < slice.length; i += 1) {
      if (!loadedKeys.has(slice[i])) {
        pending.push({ key: slice[i], index: i });
      }
    }
    if (pending.length === 0) return;
    void (async () => {
      const additions: Array<{ key: string; url: string; index: number }> = [];
      let cursor = 0;
      const workers = Math.min(3, pending.length);
      const run = async () => {
        while (!cancelled && cursor < pending.length) {
          const item = pending[cursor];
          cursor += 1;
          try {
            const img = await mangaPageImage(repoId, effectiveFileId, item.key, activeChapterKey, 480);
            additions.push({ key: item.key, url: assetUrl(img.path), index: item.index });
          } catch {
            // skip broken page
          }
        }
      };
      await Promise.all(Array.from({ length: workers }, () => run()));
      if (!cancelled && additions.length > 0) {
        setPreviews((prev) => {
          const next = [...prev, ...additions];
          next.sort((a, b) => a.index - b.index);
          return next;
        });
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoId, effectiveFileId, activeChapterKey, allPageKeys, visibleLimit]);

  const dispatchRead = (chapterKey?: string | null, pageIndex = 0) => {
    if (!fileId) return;
    requestMangaRead(fileId, chapterKey ?? null, pageIndex);
    app.dispatch({
      trigger: "click",
      target: {
        panelId: "mangaprofile",
        mediaType: "button",
        scope: "read",
        fileId,
      },
    });
  };

  const dispatchCover = () => {
    if (!fileId) return;
    app.dispatch({
      trigger: "click",
      target: {
        panelId: "mangaprofile",
        mediaType: "image",
        scope: "cover",
        fileId,
      },
    });
  };

  const handlePickCustomCover = async () => {
    if (!repoId || !fileId) return;
    const picked = await openDialog({
      multiple: false,
      directory: false,
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"] }],
    });
    const path = Array.isArray(picked) ? picked[0] : picked;
    if (!path) return;
    try {
      const updated = await mangaSetCover(repoId, fileId, path);
      if (updated) {
        setCoverUrl(`${assetUrl(updated.path)}?t=${Date.now()}`);
      }
      app.refresh();
    } catch (err) {
      app.status(errorTextOf(t, err), "error");
    }
  };

  const handleSetCoverFromPage = async (pageKey: string) => {
    if (!repoId || !fileId) return;
    try {
      const updated = await mangaSetCoverFromPage(repoId, fileId, activeChapterKey, pageKey);
      if (updated) {
        setCoverUrl(`${assetUrl(updated.path)}?t=${Date.now()}`);
      }
      app.status(t("work.profile.setAsCover"), "ok");
      app.refresh();
    } catch (err) {
      app.status(errorTextOf(t, err), "error");
    }
  };

  const dispatchTag = (tag: TagWithParentsItem) => {
    if (!fileId) return;
    app.dispatch({
      trigger: "click",
      target: {
        panelId: "mangaprofile",
        mediaType: "tag",
        scope: "tag",
        fileId,
      },
      context: { tags: [tag.name] },
    });
  };

  const dispatchPreview = (pageIndex: number) => {
    if (!fileId) return;
    requestMangaRead(fileId, activeChapterKey, pageIndex);
    app.dispatch({
      trigger: "click",
      target: {
        panelId: "mangaprofile",
        mediaType: "button",
        scope: "preview",
        fileId,
      },
    });
  };

  return (
    <WorkProfileShell
      panelId="mangaprofile"
      fileId={effectiveFileId}
      coverUrl={coverUrl}
      coverAspect="3/4"
      extraMeta={
        meta ? (
          <span className="wp-meta-item">
            {t("manga.preview.pages", { count: meta.pageCount })}
          </span>
        ) : undefined
      }
      extraActionButton={
        <button
          type="button"
          className="wp-action-btn"
          onClick={() => void handlePickCustomCover()}
        >
          <span>{t("book.cover.pickImage")}</span>
        </button>
      }
      chapters={(meta?.chapters ?? []).map((ch) => ({
        key: ch.key,
        title: ch.title,
        subtitle: t("manga.preview.pages", { count: ch.pageCount }),
      }))}
      onStartRead={dispatchRead}
      onCoverClick={dispatchCover}
      onTagClick={dispatchTag}
      footer={
        fileId ? (
          <section className="wp-card" data-block="preview-grid">
            <div className="wp-section-head">
              <h2 className="wp-section-title">{t("work.profile.preview")}</h2>
              {meta && meta.chapters.length > 1 && (
                <select
                  className="pf-input wp-ch-select"
                  value={activeChapterKey ?? ""}
                  onChange={(e) => {
                    setActiveChapterKey(e.target.value || null);
                    setVisibleLimit(PREVIEW_PAGE_STEP);
                  }}
                >
                  {meta.chapters.map((ch) => (
                    <option key={ch.key} value={ch.key}>
                      {ch.title}
                    </option>
                  ))}
                </select>
              )}
            </div>
            {previews.length === 0 ? (
              <span className="wp-muted">{t("work.profile.previewEmpty")}</span>
            ) : (
              <>
                <div className="wp-preview-grid">
                  {previews.map((item) => (
                    <div key={item.key} className="wp-preview-item-wrap">
                      <button
                        type="button"
                        className="wp-preview-item"
                        onClick={() => dispatchPreview(item.index)}
                        title={t("work.profile.previewPageBadge", { page: item.index + 1 })}
                      >
                        <img src={item.url} alt={`${item.index + 1}`} loading="lazy" />
                        <span className="wp-preview-badge">
                          {t("work.profile.previewPageBadge", { page: item.index + 1 })}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="wp-preview-cover-btn"
                        title={t("work.profile.setAsCover")}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleSetCoverFromPage(item.key);
                        }}
                      >
                        {t("work.profile.setAsCover")}
                      </button>
                    </div>
                  ))}
                </div>
                {allPageKeys.length > visibleLimit && (
                  <button
                    type="button"
                    className="wp-action-btn wp-load-more-btn"
                    onClick={() => setVisibleLimit((v) => v + PREVIEW_PAGE_STEP)}
                  >
                    {t("work.profile.loadMore")}
                  </button>
                )}
              </>
            )}
          </section>
        ) : null
      }
    />
  );
}
