/**
 * 音乐播放器面板的队列（`kind = "audio"`）。
 *
 * 优先消费「音乐预览」面板通过 `musicQueueStore` 发布的当前可见（已筛选 + 已排序）队列；
 * 当同仓库无发布队列或队列为空时，无缝回落到 `usePlayableQueue(app, panelApi, "audio")`。
 */

import { useMemo } from "react";

import type { AppContextValue } from "../../core/AppContext";
import { useMusicQueueOverride } from "../../core/musicQueueStore";
import type { PanelRenderCtx } from "../../core/panelRegistry";
import { usePlayableQueue, type PlayableQueue } from "../playableQueue";

/** 单页条数（`file.query` / `album.members` 的后端上限同样是 1000）。 */
export const QUEUE_PAGE_LIMIT = 1000;

/** 音乐面板的队列：当前范围里的**音频** + 当前位置。 */
export type MusicQueue = PlayableQueue;

/** 加载并跟踪音频队列（仓库 / 相册 / 源 / 子目录 / 刷新计数变化即重载，并跟随音乐预览队列）。 */
export function useMusicQueue(
  app: AppContextValue,
  panelApi?: PanelRenderCtx["api"],
): MusicQueue {
  const override = useMusicQueueOverride();
  const hasOverride = Boolean(
    app.repoId && override.repoId === app.repoId && override.files.length > 0,
  );
  const fallback = usePlayableQueue(app, panelApi, "audio", !hasOverride);

  return useMemo(() => {
    if (hasOverride) {
      const files = [...override.files];
      const currentId = app.selectedFile?.id ?? null;
      const index = currentId ? files.findIndex((f) => f.id === currentId) : -1;
      return {
        files,
        index,
        loading: false,
        truncated: false,
      };
    }
    return fallback;
  }, [hasOverride, app.selectedFile?.id, override.files, fallback]);
}
