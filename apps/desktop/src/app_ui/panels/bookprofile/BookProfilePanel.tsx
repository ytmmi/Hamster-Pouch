/**
 * 图书档案面板（`bookprofile`）：
 * - 接入 `book.toc` 展示可搜索/正倒序章节目录，点击章节精确跳转至对应游标；
 * - 展示作者与总字数/节数等元信息；
 * - 打通断点续读闭环（`cursor:` 游标 + `pageIndex`）；
 * - 零硬编码 `focusPanel`。
 */

import { useEffect, useState, type JSX } from "react";

import { useApp } from "../../core/AppContext";
import { requestBookRead } from "../../core/bookReadStore";
import { bookToc } from "../../shared/api";
import type { BookTocItem, TagWithParentsItem } from "../../shared/types";
import { BookCoverArt } from "../bookpreview/BookCoverArt";
import { bookDisplayName } from "../bookpreview/bookPreviewView";
import { useReaderBookIdentity } from "../bookreader/useReaderBookIdentity";
import { WorkProfileShell } from "../workprofile/WorkProfileShell";

export function BookProfilePanel(): JSX.Element {
  const app = useApp();
  const { repoId, selectedFile } = app;
  const fileId = selectedFile?.id ?? null;
  const identity = useReaderBookIdentity(repoId, selectedFile);
  const [toc, setToc] = useState<BookTocItem[]>([]);

  useEffect(() => {
    if (!repoId || !fileId) {
      setToc([]);
      return;
    }
    let cancelled = false;
    void bookToc({ repoId, fileId })
      .then((res) => {
        if (!cancelled) setToc(res.entries);
      })
      .catch(() => {
        if (!cancelled) setToc([]);
      });
    return () => {
      cancelled = true;
    };
  }, [repoId, fileId]);

  const heroBackdropUrl =
    identity.override?.kind === "image"
      ? identity.override.value
      : identity.override === null
        ? identity.coverUrl
        : null;

  const dispatchRead = (chapterOrCursor?: string | null, pageIndex = 0) => {
    if (!fileId) return;
    const cursor = chapterOrCursor?.startsWith("cursor:")
      ? chapterOrCursor.slice("cursor:".length)
      : chapterOrCursor ?? null;
    requestBookRead(fileId, pageIndex, cursor);
    app.dispatch({
      trigger: "click",
      target: {
        panelId: "bookprofile",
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
        panelId: "bookprofile",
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
        panelId: "bookprofile",
        mediaType: "tag",
        scope: "tag",
        fileId,
      },
      context: { tags: [tag.name] },
    });
  };

  return (
    <WorkProfileShell
      panelId="bookprofile"
      fileId={fileId}
      coverUrl={heroBackdropUrl}
      coverSlot={
        selectedFile ? (
          <BookCoverArt
            name={bookDisplayName(selectedFile.relative_path)}
            coverUrl={identity.coverUrl}
            override={identity.override}
          />
        ) : undefined
      }
      coverAspect="2/3"
      extraMeta={
        identity.author ? <span className="wp-meta-item">{identity.author}</span> : undefined
      }
      chapters={toc.map((entry, idx) => ({
        key: entry.cursor,
        title: entry.title || `${idx + 1}`,
      }))}
      onStartRead={dispatchRead}
      onCoverClick={dispatchCover}
      onTagClick={dispatchTag}
    />
  );
}
