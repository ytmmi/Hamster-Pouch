/**
 * 漫画档案面板（`mangaprofile`）：
 * 蓝图对象：`read`（开始/继续阅读）、`cover`（封面）、`tag`（标签）、`preview`（多格预览）；
 * 章节点击继承 `read` 的蓝图行为；无任何硬编码 `focusPanel`。
 */

import { useEffect, useState, type JSX } from "react";

import { useApp } from "../../core/AppContext";
import { requestMangaRead } from "../../core/mangaReadStore";
import { mangaCover, mangaMeta, mangaPageImage, mangaPages } from "../../shared/api";
import { assetUrl } from "../../shared/assetUrl";
import type { MangaMetaView, TagWithParentsItem } from "../../shared/types";
import { WorkProfileShell } from "../workprofile/WorkProfileShell";

export function MangaProfilePanel(): JSX.Element {
  const app = useApp();
  const { t, repoId, selectedFile } = app;
  const fileId = selectedFile?.id ?? null;

  const [meta, setMeta] = useState<MangaMetaView | null>(null);
  const [coverUrl, setCoverUrl] = useState<string | null>(null);
  const [previews, setPreviews] = useState<Array<{ key: string; url: string; index: number }>>([]);

  useEffect(() => {
    if (!repoId || !fileId) {
      setMeta(null);
      setCoverUrl(null);
      setPreviews([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      const [metaRes, coverRes] = await Promise.allSettled([
        mangaMeta(repoId, fileId),
        mangaCover(repoId, fileId),
      ]);
      if (cancelled) return;

      const cover = coverRes.status === "fulfilled" ? coverRes.value : null;
      setCoverUrl(cover ? assetUrl(cover.path) : null);

      const info = metaRes.status === "fulfilled" ? metaRes.value : null;
      setMeta(info);

      if (info && !info.encrypted) {
        try {
          const chKey = info.chapters[0]?.key ?? null;
          const pageList = await mangaPages(repoId, fileId, chKey);
          if (cancelled) return;
          const sample = pageList.pages.slice(0, 12);
          const loaded: Array<{ key: string; url: string; index: number }> = [];
          for (let i = 0; i < sample.length; i += 1) {
            if (cancelled) break;
            try {
              const img = await mangaPageImage(repoId, fileId, sample[i], chKey, 480);
              loaded.push({ key: sample[i], url: assetUrl(img.path), index: i });
            } catch {
              // skip broken page
            }
          }
          if (!cancelled) setPreviews(loaded);
        } catch {
          if (!cancelled) setPreviews([]);
        }
      } else {
        setPreviews([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [repoId, fileId]);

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
    const chKey = meta?.chapters[0]?.key ?? null;
    requestMangaRead(fileId, chKey, pageIndex);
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
      fileId={fileId}
      coverUrl={coverUrl}
      coverAspect="3/4"
      chapters={(meta?.chapters ?? []).map((ch) => ({
        key: ch.key,
        title: ch.title,
        subtitle: t("manga.preview.pages", { count: ch.pageCount }),
      }))}
      onStartRead={(chKey) => dispatchRead(chKey, 0)}
      onCoverClick={dispatchCover}
      onTagClick={dispatchTag}
      footer={
        fileId ? (
          <section className="wp-card" data-block="preview-grid">
            <h2 className="wp-section-title">{t("work.profile.preview")}</h2>
            {previews.length === 0 ? (
              <span className="wp-muted">{t("work.profile.previewEmpty")}</span>
            ) : (
              <div className="wp-preview-grid">
                {previews.map((item) => (
                  <button
                    key={item.key}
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
                ))}
              </div>
            )}
          </section>
        ) : null
      }
    />
  );
}
