/**
 * 图书档案面板（`bookprofile`）：
 * 与漫画档案一致，但**无多格预览**。
 * 蓝图对象：`read`（开始/继续阅读）、`cover`（封面）、`tag`（标签）。
 * 零硬编码 `focusPanel`。
 */

import type { JSX } from "react";

import { useApp } from "../../core/AppContext";
import { requestBookRead } from "../../core/bookReadStore";
import type { TagWithParentsItem } from "../../shared/types";
import { BookCoverArt } from "../bookpreview/BookCoverArt";
import { bookDisplayName } from "../bookpreview/bookPreviewView";
import { useReaderBookIdentity } from "../bookreader/useReaderBookIdentity";
import { WorkProfileShell } from "../workprofile/WorkProfileShell";

export function BookProfilePanel(): JSX.Element {
  const app = useApp();
  const { repoId, selectedFile } = app;
  const fileId = selectedFile?.id ?? null;
  const identity = useReaderBookIdentity(repoId, selectedFile);

  const heroBackdropUrl =
    identity.override?.kind === "image"
      ? identity.override.value
      : identity.override === null
        ? identity.coverUrl
        : null;

  const dispatchRead = () => {
    if (!fileId) return;
    requestBookRead(fileId);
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
      onStartRead={dispatchRead}
      onCoverClick={dispatchCover}
      onTagClick={dispatchTag}
    />
  );
}
