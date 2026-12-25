/**
 * 图书档案 → 图书阅读器打开请求 store（基于 `createStore`）。
 */

import { createStore } from "./createStore";

export interface BookReadRequest {
  fileId: string;
  pageIndex?: number | null;
  cursor?: string | null;
  seq: number;
}

const store = createStore<BookReadRequest | null>(null);

export function requestBookRead(
  fileId: string,
  pageIndex?: number | null,
  cursor?: string | null,
): void {
  store.set({
    fileId,
    pageIndex: pageIndex ?? null,
    cursor: cursor ?? null,
    seq: (store.get()?.seq ?? 0) + 1,
  });
}

export function getBookReadRequest(): BookReadRequest | null {
  return store.get();
}

export function subscribeBookRead(listener: () => void): () => void {
  return store.subscribe(listener);
}
