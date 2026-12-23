/**
 * 相册域的**模块级共享 store**：缓存当前 `(repoId, refreshKey)` 下的相册列表与 `id → album` 索引。
 *
 * 媒体预览 / 程序预览 / 程序档案需要按相册父链计算对象继承的集合标记；
 * 集中走一份 store 可避免三个面板各自重复调用 `album.list`。
 * 订阅表骨架复用 `core/createStore.ts`。
 */

import { useEffect, useMemo, useSyncExternalStore } from "react";

import { albumList } from "../shared/api/album";
import type { AlbumItem } from "../shared/types";
import { createStore } from "./createStore";

export interface AlbumStoreState {
  repoId: string | null;
  refreshKey: number;
  albums: readonly AlbumItem[];
  loading: boolean;
}

const INITIAL_STATE: AlbumStoreState = {
  repoId: null,
  refreshKey: -1,
  albums: [],
  loading: false,
};

const store = createStore<AlbumStoreState>(INITIAL_STATE);
let loadToken = 0;

function ensureAlbumsLoaded(repoId: string | null, refreshKey: number): void {
  const current = store.get();
  if (current.repoId === repoId && current.refreshKey === refreshKey) {
    return;
  }
  const token = ++loadToken;
  if (!repoId) {
    store.set({ repoId: null, refreshKey, albums: [], loading: false });
    return;
  }
  const sameRepo = current.repoId === repoId;
  store.set({
    repoId,
    refreshKey,
    albums: sameRepo ? current.albums : [],
    loading: true,
  });
  void (async () => {
    try {
      const list = await albumList({ repoId });
      if (token !== loadToken) return;
      store.set({ repoId, refreshKey, albums: list, loading: false });
    } catch {
      if (token !== loadToken) return;
      store.set({
        repoId,
        refreshKey,
        albums: sameRepo ? current.albums : [],
        loading: false,
      });
    }
  })();
}

function getSnapshot(): AlbumStoreState {
  return store.get();
}

export interface AlbumStoreView {
  albums: readonly AlbumItem[];
  albumById: ReadonlyMap<string, AlbumItem>;
  loading: boolean;
}

/** 订阅当前仓库的相册列表（按 `repoId` + `refreshKey` 自动刷新）。 */
export function useAlbumStore(repoId: string | null, refreshKey: number): AlbumStoreView {
  const snap = useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    ensureAlbumsLoaded(repoId, refreshKey);
  }, [repoId, refreshKey]);

  const albums = snap.repoId === repoId ? snap.albums : [];
  const albumById = useMemo(
    () => new Map(albums.map((a) => [a.id, a])),
    [albums],
  );

  return {
    albums,
    albumById,
    loading: snap.repoId === repoId ? snap.loading : false,
  };
}
