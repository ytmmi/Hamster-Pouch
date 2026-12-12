/**
 * 程序域的**全局模块级 store**：统一托管程序清单、已登记程序根与运行态。
 *
 * 消除 `ProgramPreviewPanel`、`SourcePanel`、`MediaPreviewPanel` 各自拉取与订阅
 * 导致的重复 IPC 和状态不同步问题；订阅表骨架复用 `createStore`。
 */

import { useEffect, useSyncExternalStore } from "react";

import { programList, programRunStats } from "../shared/api/program";
import { listenHp } from "../shared/events";
import type { ProgramItem, ProgramRootRef } from "../shared/types";
import { createStore } from "./createStore";

const PAGE_LIMIT = 500;
const MAX_PAGES = 200;

export interface ProgramStoreState {
  repoId: string | null;
  refreshKey: number;
  items: readonly ProgramItem[];
  roots: readonly ProgramRootRef[];
  runningIds: ReadonlySet<string>;
  loading: boolean;
  complete: boolean;
  error: string | null;
}

const EMPTY_RUNNING = new Set<string>();

const INITIAL_STATE: ProgramStoreState = {
  repoId: null,
  refreshKey: -1,
  items: [],
  roots: [],
  runningIds: EMPTY_RUNNING,
  loading: false,
  complete: false,
  error: null,
};

const store = createStore<ProgramStoreState>(INITIAL_STATE);

let activeLoadToken = 0;
let subscribedRepoId: string | null = null;
let unlistenFns: Array<() => void> = [];

function toRoots(items: readonly ProgramItem[]): ProgramRootRef[] {
  return items.map((item) => ({
    sourceId: item.source_id,
    relativePath: item.dir_relative_path,
    fileId: item.file_id,
  }));
}

function teardownListeners(): void {
  for (const off of unlistenFns) off();
  unlistenFns = [];
  subscribedRepoId = null;
}

function ensureRunningListeners(repoId: string | null): void {
  if (subscribedRepoId === repoId) return;
  teardownListeners();
  subscribedRepoId = repoId;
  if (!repoId) return;

  const currentRepo = repoId;
  void (async () => {
    const onLaunched = await listenHp<{ fileId: string }>("program.launched", (event) => {
      if (subscribedRepoId !== currentRepo) return;
      markProgramRunning(event.payload.fileId, true);
    });
    const onExited = await listenHp<{ fileId: string }>("program.exited", (event) => {
      if (subscribedRepoId !== currentRepo) return;
      const id = event.payload.fileId;
      markProgramRunning(id, false);
      void (async () => {
        try {
          const stats = await programRunStats(currentRepo, id);
          if (subscribedRepoId !== currentRepo) return;
          patchProgramItem(id, {
            launch_count: stats.launchCount,
            total_run_seconds: stats.totalRunSeconds,
            last_launched_at: stats.lastLaunchedAt,
          });
        } catch {
          // 统计刷新失败不阻断面板；下次刷新会补齐。
        }
      })();
    });
    if (subscribedRepoId !== currentRepo) {
      onLaunched();
      onExited();
    } else {
      unlistenFns.push(onLaunched, onExited);
    }
  })();
}

async function fetchAllPrograms(repoId: string): Promise<{ items: ProgramItem[]; complete: boolean }> {
  const items: ProgramItem[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < MAX_PAGES; i += 1) {
    const page = await programList(repoId, cursor, PAGE_LIMIT);
    items.push(...page.items);
    if (!page.nextCursor) {
      return { items, complete: true };
    }
    cursor = page.nextCursor;
  }
  return { items, complete: false };
}

export function ensureProgramsLoaded(repoId: string | null, refreshKey: number): void {
  ensureRunningListeners(repoId);
  const current = store.get();
  if (current.repoId === repoId && current.refreshKey === refreshKey) {
    return;
  }
  const token = ++activeLoadToken;
  if (!repoId) {
    store.set({
      ...INITIAL_STATE,
      repoId: null,
      refreshKey,
    });
    return;
  }
  const sameRepo = current.repoId === repoId;
  store.set({
    repoId,
    refreshKey,
    items: sameRepo ? current.items : [],
    roots: sameRepo ? current.roots : [],
    runningIds: sameRepo ? current.runningIds : EMPTY_RUNNING,
    loading: true,
    complete: sameRepo ? current.complete : false,
    error: null,
  });
  void (async () => {
    try {
      const { items, complete } = await fetchAllPrograms(repoId);
      if (token !== activeLoadToken) return;
      const latest = store.get();
      store.set({
        ...latest,
        items,
        roots: toRoots(items),
        loading: false,
        complete,
        error: null,
      });
    } catch (e) {
      if (token !== activeLoadToken) return;
      const latest = store.get();
      store.set({
        ...latest,
        loading: false,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  })();
}

/** 强制重新拉取当前仓库的程序清单。 */
export function reloadPrograms(): void {
  const current = store.get();
  if (!current.repoId) return;
  const repoId = current.repoId;
  const token = ++activeLoadToken;
  store.set({ ...current, loading: true, error: null });
  void (async () => {
    try {
      const { items, complete } = await fetchAllPrograms(repoId);
      if (token !== activeLoadToken) return;
      const latest = store.get();
      store.set({
        ...latest,
        items,
        roots: toRoots(items),
        loading: false,
        complete,
        error: null,
      });
    } catch (e) {
      if (token !== activeLoadToken) return;
      const latest = store.get();
      store.set({
        ...latest,
        loading: false,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  })();
}

export function markProgramRunning(fileId: string, isRunning: boolean): void {
  const current = store.get();
  const has = current.runningIds.has(fileId);
  if (has === isRunning) return;
  const next = new Set(current.runningIds);
  if (isRunning) next.add(fileId);
  else next.delete(fileId);
  store.set({ ...current, runningIds: next });
}

export function patchProgramItem(fileId: string, patch: Partial<ProgramItem>): void {
  const current = store.get();
  let changed = false;
  const nextItems = current.items.map((item) => {
    if (item.file_id !== fileId) return item;
    changed = true;
    return { ...item, ...patch };
  });
  if (!changed) return;
  store.set({
    ...current,
    items: nextItems,
    roots: toRoots(nextItems),
  });
}

export function removeProgramItem(fileId: string): void {
  const current = store.get();
  const nextItems = current.items.filter((item) => item.file_id !== fileId);
  if (nextItems.length === current.items.length) return;
  store.set({
    ...current,
    items: nextItems,
    roots: toRoots(nextItems),
  });
}

function getSnapshot(): ProgramStoreState {
  return store.get();
}

/** 订阅全局程序清单与运行态。 */
export function useProgramStore(repoId: string | null, refreshKey: number): ProgramStoreState {
  useEffect(() => {
    ensureProgramsLoaded(repoId, refreshKey);
  }, [repoId, refreshKey]);
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}
