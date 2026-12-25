/**
 * 漫画阅读器书签栏：复用 `reader_annotations` 表（`kind: "bookmark"`）。
 */

import { useCallback, useEffect, useState, type JSX } from "react";

import type { Translate } from "../../i18n";
import {
  readerAddAnnotation,
  readerAnnotations,
  readerDeleteAnnotation,
} from "../../shared/api";
import type { ReaderAnnotationItem } from "../../shared/types";
import {
  decodeMangaBookmarkCursor,
  encodeMangaBookmarkCursor,
  mangaProgress,
} from "./mangaReaderHelpers";

export interface MangaBookmarksTabProps {
  repoId: string | null;
  fileId: string;
  chapterKey: string | null;
  chapterTitle: string;
  pageIndex: number;
  pageCount: number;
  onJump: (chapterKey: string | null, pageIndex: number) => void;
  t: Translate;
}

export function MangaBookmarksTab({
  repoId,
  fileId,
  chapterKey,
  chapterTitle,
  pageIndex,
  pageCount,
  onJump,
  t,
}: MangaBookmarksTabProps): JSX.Element {
  const [items, setItems] = useState<ReaderAnnotationItem[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!repoId || !fileId) {
      setItems([]);
      return;
    }
    try {
      const list = await readerAnnotations(repoId, fileId);
      setItems(list.filter((it) => it.kind === "bookmark" && it.cursor.startsWith("manga:")));
    } catch {
      setItems([]);
    }
  }, [repoId, fileId]);

  useEffect(() => {
    void load();
  }, [load]);

  const currentCursor = encodeMangaBookmarkCursor(chapterKey, pageIndex);
  const existing = items.find((it) => it.cursor === currentCursor) ?? null;

  const toggleCurrent = async () => {
    if (!repoId || busy) return;
    setBusy(true);
    try {
      if (existing) {
        await readerDeleteAnnotation(repoId, existing.id);
      } else {
        await readerAddAnnotation({
          repoId,
          fileId,
          kind: "bookmark",
          cursor: currentCursor,
          progress: Math.round(mangaProgress(pageIndex, pageCount) * 10000),
          title: `${chapterTitle ? `${chapterTitle} · ` : ""}P.${pageIndex + 1}`,
          excerpt: "",
          note: "",
        });
      }
      await load();
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (!repoId || busy) return;
    setBusy(true);
    try {
      await readerDeleteAnnotation(repoId, id);
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mr-bookmarks">
      <button
        type="button"
        className="mr-bookmark-toggle"
        disabled={!repoId || busy || pageCount === 0}
        onClick={() => void toggleCurrent()}
      >
        {existing ? t("manga.reader.removeBookmark") : t("manga.reader.addBookmark")}
      </button>

      {items.length === 0 ? (
        <div className="mr-rail-empty">{t("manga.reader.bookmarksEmpty")}</div>
      ) : (
        <div className="mr-bookmark-list">
          {items.map((item) => {
            const parsed = decodeMangaBookmarkCursor(item.cursor);
            return (
              <div key={item.id} className="mr-bookmark-row">
                <button
                  type="button"
                  className="mr-rail-item mr-bookmark-jump"
                  onClick={() => {
                    if (parsed) onJump(parsed.chapterKey, parsed.pageIndex);
                  }}
                >
                  <span className="mr-rail-item-title">
                    {item.title || `P.${(parsed?.pageIndex ?? 0) + 1}`}
                  </span>
                </button>
                <button
                  type="button"
                  className="mr-bookmark-del"
                  title={t("manga.reader.deleteBookmark")}
                  aria-label={t("manga.reader.deleteBookmark")}
                  onClick={() => void remove(item.id)}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
