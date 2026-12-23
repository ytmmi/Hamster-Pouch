/**
 * 图书档案面板（`bookprofile`）：
 * 与漫画档案一致，但**无多格预览**。
 * 蓝图对象：`read`（开始/继续阅读）、`cover`（封面）、`tag`（标签）。
 * 零硬编码 `focusPanel`。
 */

import { useEffect, useState, type JSX } from "react";

import { useApp } from "../../core/AppContext";
import { requestBookRead } from "../../core/bookReadStore";
import { bookCover } from "../../shared/api";
import { assetUrl } from "../../shared/assetUrl";
import type { TagWithParentsItem } from "../../shared/types";
import { WorkProfileShell } from "../workprofile/WorkProfileShell";

export function BookProfilePanel(): JSX.Element {
  const app = useApp();
  const { repoId, selectedFile } = app;
  const fileId = selectedFile?.id ?? null;
  const [coverUrl, setCoverUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!repoId || !fileId) {
      setCoverUrl(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await bookCover(repoId, fileId);
        if (!cancelled) {
          setCoverUrl(res.kind === "image" && res.value ? assetUrl(res.value) : null);
        }
      } catch {
        if (!cancelled) setCoverUrl(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [repoId, fileId]);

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
      coverUrl={coverUrl}
      onStartRead={dispatchRead}
      onCoverClick={dispatchCover}
      onTagClick={dispatchTag}
    />
  );
}
