/**
 * 仓库级文件收藏状态通道（`file_favorites`，迁移 0024）。
 *
 * 音乐预览与音乐播放器共享同一份响应式收藏集合：任意一处点击切换后立即乐观更新，
 * 后端失败时自动回滚。
 */

import { useEffect, useSyncExternalStore } from "react";

import {
  musicFavorites,
  musicSetFavorite,
  musicSetFavoritesBatch,
} from "../shared/api";
import { createStore, type Store } from "./createStore";

export interface FavoriteStoreState {
  repoId: string | null;
  ids: ReadonlySet<string>;
  loaded: boolean;
}

const EMPTY_IDS: ReadonlySet<string> = new Set();

const store: Store<FavoriteStoreState> = createStore<FavoriteStoreState>({
  repoId: null,
  ids: EMPTY_IDS,
  loaded: false,
});

let loadSeq = 0;

/** 拉取指定仓库的全部收藏文件 ID（同仓库重复请求会丢弃过期响应）。 */
export async function loadFavorites(repoId: string | null): Promise<void> {
  const seq = ++loadSeq;
  if (!repoId) {
    store.set({ repoId: null, ids: EMPTY_IDS, loaded: true });
    return;
  }
  const current = store.get();
  if (current.repoId !== repoId) {
    store.set({ repoId, ids: EMPTY_IDS, loaded: false });
  }
  try {
    const list = await musicFavorites({ repoId });
    if (seq !== loadSeq) return;
    store.set({ repoId, ids: new Set(list), loaded: true });
  } catch {
    if (seq !== loadSeq) return;
    store.set({ repoId, ids: store.get().repoId === repoId ? store.get().ids : EMPTY_IDS, loaded: true });
  }
}

/** 用已知的批量收藏快照合并到本地 store（避免额外一次全量请求）。 */
export function mergeFavoriteSnapshot(
  repoId: string,
  entries: readonly { fileId: string; favorited: boolean }[],
): void {
  const current = store.get();
  if (current.repoId !== null && current.repoId !== repoId) return;
  let next: Set<string> | null = null;
  for (const entry of entries) {
    const has = (next ?? current.ids).has(entry.fileId);
    if (has !== entry.favorited) {
      if (!next) next = new Set(current.ids);
      if (entry.favorited) next.add(entry.fileId);
      else next.delete(entry.fileId);
    }
  }
  if (next || current.repoId !== repoId) {
    store.set({
      repoId,
      ids: next ?? current.ids,
      loaded: current.loaded,
    });
  }
}

/** 切换单文件收藏状态（乐观更新，失败回滚）。 */
export async function toggleFavorite(
  repoId: string | null,
  fileId: string,
): Promise<boolean> {
  if (!repoId) return false;
  const current = store.get();
  const prev = current.repoId === repoId ? current.ids : EMPTY_IDS;
  const nextFavorited = !prev.has(fileId);
  const nextIds = new Set(prev);
  if (nextFavorited) nextIds.add(fileId);
  else nextIds.delete(fileId);
  store.set({ repoId, ids: nextIds, loaded: current.loaded });
  try {
    const result = await musicSetFavorite({
      repoId,
      fileId,
      favorited: nextFavorited,
    });
    const latest = store.get();
    if (latest.repoId === repoId && latest.ids.has(fileId) !== result.favorited) {
      const fixed = new Set(latest.ids);
      if (result.favorited) fixed.add(fileId);
      else fixed.delete(fileId);
      store.set({ repoId, ids: fixed, loaded: latest.loaded });
    }
    return result.favorited;
  } catch (err) {
    const latest = store.get();
    if (latest.repoId === repoId) {
      const rolled = new Set(latest.ids);
      if (nextFavorited) rolled.delete(fileId);
      else rolled.add(fileId);
      store.set({ repoId, ids: rolled, loaded: latest.loaded });
    }
    throw err;
  }
}

/** 批量设置或取消收藏（乐观更新，失败回滚）。 */
export async function setFavoritesBatch(
  repoId: string | null,
  fileIds: readonly string[],
  favorited: boolean,
): Promise<number> {
  if (!repoId || fileIds.length === 0) return 0;
  const current = store.get();
  const prev = current.repoId === repoId ? current.ids : EMPTY_IDS;
  const nextIds = new Set(prev);
  for (const id of fileIds) {
    if (favorited) nextIds.add(id);
    else nextIds.delete(id);
  }
  store.set({ repoId, ids: nextIds, loaded: current.loaded });
  try {
    return await musicSetFavoritesBatch({
      repoId,
      fileIds: [...fileIds],
      favorited,
    });
  } catch (err) {
    const latest = store.get();
    if (latest.repoId === repoId) {
      store.set({ repoId, ids: prev, loaded: latest.loaded });
    }
    throw err;
  }
}

/** 订阅当前仓库收藏集合（切换仓库时自动拉取）。 */
export function useFavorites(repoId: string | null): FavoriteStoreState {
  const snapshot = useSyncExternalStore(store.subscribe, store.get, store.get);
  useEffect(() => {
    if (!repoId) {
      if (store.get().repoId !== null) {
        void loadFavorites(null);
      }
      return;
    }
    const current = store.get();
    if (current.repoId !== repoId || !current.loaded) {
      void loadFavorites(repoId);
    }
  }, [repoId]);
  if (snapshot.repoId !== repoId) {
    return { repoId, ids: EMPTY_IDS, loaded: false };
  }
  return snapshot;
}
