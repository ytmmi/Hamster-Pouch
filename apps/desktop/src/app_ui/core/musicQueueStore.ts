/**
 * 音乐播放队列同步通道（`musicpreview` → `music` 播放器）。
 *
 * 当「音乐预览」面板筛选、排序或切换范围后，会把当前可见音频列表发布到这里；
 * 音乐播放器在同仓库且队列非空时优先消费它，否则无缝回落至 `usePlayableQueue`。
 */

import { useSyncExternalStore } from "react";

import type { FileItem } from "../shared/types";
import { createStore, type Store } from "./createStore";

export interface MusicQueueOverride {
  repoId: string | null;
  scopeKey: string;
  files: readonly FileItem[];
  revision: number;
}

const EMPTY_QUEUE: MusicQueueOverride = {
  repoId: null,
  scopeKey: "",
  files: [],
  revision: 0,
};

const store: Store<MusicQueueOverride> = createStore<MusicQueueOverride>(EMPTY_QUEUE);

/** 发布音乐预览面板当前的可见音频队列。 */
export function publishMusicQueue(
  repoId: string | null,
  scopeKey: string,
  files: readonly FileItem[],
): void {
  const prev = store.get();
  if (!repoId) {
    if (prev.repoId !== null || prev.files.length > 0) {
      store.set({ ...EMPTY_QUEUE, revision: prev.revision + 1 });
    }
    return;
  }
  if (
    prev.repoId === repoId &&
    prev.scopeKey === scopeKey &&
    prev.files.length === files.length &&
    prev.files.every((f, i) => f.id === files[i]?.id)
  ) {
    return;
  }
  store.set({
    repoId,
    scopeKey,
    files: [...files],
    revision: prev.revision + 1,
  });
}

/** 清空同步队列。 */
export function clearMusicQueue(): void {
  const prev = store.get();
  if (prev.repoId === null && prev.files.length === 0) return;
  store.set({ ...EMPTY_QUEUE, revision: prev.revision + 1 });
}

/** 订阅当前同步队列。 */
export function useMusicQueueOverride(): MusicQueueOverride {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
