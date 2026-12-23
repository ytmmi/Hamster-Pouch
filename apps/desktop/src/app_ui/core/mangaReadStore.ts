/**
 * 漫画档案 / 漫画预览 → 漫画阅读器打开请求 store（基于 `createStore`）。
 */

import { createStore } from "./createStore";

export interface MangaReadRequest {
  fileId: string;
  chapterKey?: string | null;
  pageIndex?: number;
  seq: number;
}

const store = createStore<MangaReadRequest | null>(null);

export function requestMangaRead(
  fileId: string,
  chapterKey?: string | null,
  pageIndex?: number,
): void {
  store.set({
    fileId,
    chapterKey: chapterKey ?? null,
    pageIndex: pageIndex ?? 0,
    seq: (store.get()?.seq ?? 0) + 1,
  });
}

export function getMangaReadRequest(): MangaReadRequest | null {
  return store.get();
}

export function subscribeMangaRead(listener: () => void): () => void {
  return store.subscribe(listener);
}
