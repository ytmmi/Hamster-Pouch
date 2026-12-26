/**
 * 音乐封面状态 store（有界 LRU 400 条，按 `fileId` 精准订阅）。
 *
 * 将异步懒提取的封面信息从 `musicPreviewData.ts` 的 `metaMap` 中解耦，
 * 避免每完成一张封面提取就重建整个 `entries` 并触发 `filterAndSortMusicTracks`
 * 与 `publishMusicQueue` 级联重算。
 * 订阅表骨架复用 `core/createStore.ts`。
 */

import { useSyncExternalStore } from "react";

import { createStore } from "../../core/createStore";
import type { MusicTrackMetaItem } from "../../shared/api";
import { registerRepoCacheCleaner } from "../../shared/urlCache";

export interface MusicCoverEntry {
  coverPath: string | null;
  coverColor: string | null;
  hasCoverOverride: boolean;
}

const MUSIC_COVER_CACHE_MAX = 400;
const coverMap = new Map<string, MusicCoverEntry>();
const versionStore = createStore<number>(0);

function keyOf(repoId: string, fileId: string): string {
  return `${repoId}:${fileId}`;
}

function touchEntry(key: string, entry: MusicCoverEntry): void {
  if (coverMap.has(key)) {
    coverMap.delete(key);
  }
  coverMap.set(key, entry);
  while (coverMap.size > MUSIC_COVER_CACHE_MAX) {
    const oldest = coverMap.keys().next().value;
    if (oldest === undefined) break;
    coverMap.delete(oldest);
  }
}

function bumpVersion(): void {
  versionStore.set(versionStore.get() + 1);
}

/** 批量播种音乐封面信息（值未变保留原对象引用）。 */
export function seedMusicCovers(
  repoId: string,
  items: readonly MusicTrackMetaItem[],
): void {
  let changed = false;
  for (const item of items) {
    const key = keyOf(repoId, item.file_id);
    const existing = coverMap.get(key);
    const coverPath = item.cover_path ?? null;
    const coverColor = item.cover_color ?? null;
    const hasCoverOverride = item.has_cover_override ?? false;
    if (
      existing &&
      existing.coverPath === coverPath &&
      existing.coverColor === coverColor &&
      existing.hasCoverOverride === hasCoverOverride
    ) {
      continue;
    }
    touchEntry(key, { coverPath, coverColor, hasCoverOverride });
    changed = true;
  }
  if (changed) {
    bumpVersion();
  }
}

/** 更新单曲封面信息（值未变不触发通知）。 */
export function setMusicCover(
  repoId: string,
  fileId: string,
  patch: {
    cover_path: string | null;
    cover_color: string | null;
    has_cover_override: boolean;
  },
): void {
  const key = keyOf(repoId, fileId);
  const existing = coverMap.get(key);
  const coverPath = patch.cover_path ?? null;
  const coverColor = patch.cover_color ?? null;
  const hasCoverOverride = patch.has_cover_override ?? false;
  if (
    existing &&
    existing.coverPath === coverPath &&
    existing.coverColor === coverColor &&
    existing.hasCoverOverride === hasCoverOverride
  ) {
    return;
  }
  touchEntry(key, { coverPath, coverColor, hasCoverOverride });
  bumpVersion();
}

/** 同步读取单曲封面缓存。 */
export function getMusicCover(repoId: string, fileId: string): MusicCoverEntry | undefined {
  return coverMap.get(keyOf(repoId, fileId));
}

/** 清空全部音乐封面缓存（仓库切换时调用）。 */
export function clearMusicCovers(): void {
  if (coverMap.size === 0) return;
  coverMap.clear();
  bumpVersion();
}

registerRepoCacheCleaner(clearMusicCovers);

/**
 * 订阅单曲封面状态（基于 `Object.is` 精准按 `fileId` 触发重渲）。
 */
export function useMusicCover(
  repoId: string,
  fileId: string,
  fallbackPath: string | null,
  fallbackColor: string | null,
): { coverPath: string | null; coverColor: string | null } {
  const entry = useSyncExternalStore(
    versionStore.subscribe,
    () => (repoId && fileId ? coverMap.get(keyOf(repoId, fileId)) : undefined),
    () => (repoId && fileId ? coverMap.get(keyOf(repoId, fileId)) : undefined),
  );
  if (entry) {
    return { coverPath: entry.coverPath, coverColor: entry.coverColor };
  }
  return { coverPath: fallbackPath, coverColor: fallbackColor };
}
