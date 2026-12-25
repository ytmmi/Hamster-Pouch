/**
 * 高频选中态 store（`selectedFile` 与 `selectedIds`）。
 *
 * 从单体 `AppContext` 拆出，使仅依赖 `repoId`/`t`/`dispatch` 的面板不再因每次点击
 * 缩略图而全量重渲染。
 */

import { useSyncExternalStore } from "react";

import type { FileItem } from "../shared/types";
import { createStore, type Store } from "./createStore";

export interface SelectionSnapshot {
  selectedFile: FileItem | null;
  selectedIds: ReadonlySet<string>;
}

const EMPTY_IDS: ReadonlySet<string> = new Set<string>();

const store: Store<SelectionSnapshot> = createStore<SelectionSnapshot>(
  { selectedFile: null, selectedIds: EMPTY_IDS },
  (a, b) => a.selectedFile === b.selectedFile && a.selectedIds === b.selectedIds,
);

export function getSelectionSnapshot(): SelectionSnapshot {
  return store.get();
}

export function subscribeSelection(listener: () => void): () => void {
  return store.subscribe(listener);
}

export function setSelectedFileAction(file: FileItem | null): void {
  const cur = store.get();
  if (cur.selectedFile === file) return;
  store.set({ ...cur, selectedFile: file });
}

export function setSelectedIdsAction(ids: Set<string>): void {
  const cur = store.get();
  if (cur.selectedIds === ids) return;
  if (cur.selectedIds.size === 0 && ids.size === 0) return;
  store.set({ ...cur, selectedIds: ids });
}

export function clearSelectionAction(): void {
  const cur = store.get();
  if (cur.selectedFile === null && cur.selectedIds.size === 0) return;
  store.set({ selectedFile: null, selectedIds: EMPTY_IDS });
}

export function useSelectedFile(): FileItem | null {
  return useSyncExternalStore(
    store.subscribe,
    () => store.get().selectedFile,
    () => null,
  );
}

export function useSelectedIds(): ReadonlySet<string> {
  return useSyncExternalStore(
    store.subscribe,
    () => store.get().selectedIds,
    () => EMPTY_IDS,
  );
}
