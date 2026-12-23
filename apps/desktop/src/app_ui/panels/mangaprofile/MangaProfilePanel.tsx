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
      try {
        const [info, cover] = await Promise.all([
          mangaMeta(repoId, fileId),
          mangaCover(repoId, fileId),
        ]);
        if (cancelled) return;
        setMeta(info);
        setCoverUrl(cover ? assetUrl(cover.path) : null);

        if (!info.encrypted) {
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
        } else {
          setPreviews([]);
        }
      } catch {
        if (!cancelled) {
          setMeta(null);
          setCoverUrl(null);
          setPreviews([]);
        }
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
          <section className="pf-block" data-block="preview-grid">
            <h2 className="pf-block-title">{t("work.profile.preview")}</h2>
            {previews.length === 0 ? (
              <span className="pf-collapsed">{t("work.profile.previewEmpty")}</span>
            ) : (
              <div className="manga-preview-grid">
                {previews.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className="manga-preview-thumb"
                    onClick={() => dispatchPreview(item.index)}
                  >
                    <img src={item.url} alt={`${item.index + 1}`} loading="lazy" />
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
