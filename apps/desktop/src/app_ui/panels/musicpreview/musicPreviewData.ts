/**
 * 音乐预览面板取数层：
 * - 自动跟随相册 / 目录 / 源 / 整仓范围，仅拉取 `audio` 文件；
 * - 批量调 `music.metaBatch`（零子进程）读取标签、时长、收藏与已缓存/覆盖封面；
 * - 对尚未提取封面的音频以有界并发（3）按需调 `music.cover` 懒提取并缓存。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { mergeFavoriteSnapshot } from "../../core/favoriteStore";
import {
  albumMembers,
  fileQuery,
  musicCover,
  musicMetaBatch,
  type MusicTrackMetaItem,
} from "../../shared/api";
import type { FileItem } from "../../shared/types";
import { drainPages } from "../mediaPreviewPaging";
import { seedMusicCovers, setMusicCover } from "./musicCoverStore";
import {
  buildMusicScopeKey,
  buildMusicTrackEntry,
  resolveMusicEffectiveScope,
  type MusicScopeMode,
  type MusicTrackEntry,
} from "./musicPreviewView";

const COVER_CONCURRENCY = 3;

export interface MusicPreviewDataState {
  entries: MusicTrackEntry[];
  loading: boolean;
  error: string | null;
  effectiveScope: "all" | "source" | "dir" | "album";
  scopeKey: string;
  reload: () => void;
  updateCoverMeta: (
    fileId: string,
    patch: { cover_path: string | null; cover_color: string | null; has_cover_override: boolean },
  ) => void;
  requestCover: (fileId: string) => void;
}

export function useMusicPreviewData(args: {
  repoId: string | null;
  albumId: string | null;
  sourceId: string | null;
  dirPath: string | null;
  scopeMode: MusicScopeMode;
  refreshKey: number;
  foreground?: boolean;
}): MusicPreviewDataState {
  const { repoId, albumId, sourceId, dirPath, scopeMode, refreshKey, foreground = true } = args;
  const effectiveScope = resolveMusicEffectiveScope(scopeMode, { albumId, sourceId, dirPath });
  const scopeKey = buildMusicScopeKey(repoId, effectiveScope, { albumId, sourceId, dirPath });

  const [files, setFiles] = useState<FileItem[]>([]);
  const [metaMap, setMetaMap] = useState<Record<string, MusicTrackMetaItem>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [manualTick, setManualTick] = useState(0);

  const loadSeqRef = useRef(0);
  const loadedKeyRef = useRef("");
  const loadKey = `${scopeKey}|${refreshKey}|${manualTick}`;
  const requestedCoversRef = useRef<Set<string>>(new Set());
  const inFlightCoversRef = useRef(0);
  const coverQueueRef = useRef<string[]>([]);
  const repoIdRef = useRef(repoId);
  repoIdRef.current = repoId;

  const reload = useCallback(() => {
    loadedKeyRef.current = "";
    setManualTick((n) => n + 1);
  }, []);

  useEffect(() => {
    requestedCoversRef.current.clear();
    coverQueueRef.current = [];
    loadedKeyRef.current = "";
  }, [repoId]);

  useEffect(() => {
    if (!repoId) {
      loadSeqRef.current += 1;
      loadedKeyRef.current = "";
      setFiles([]);
      setMetaMap({});
      setError(null);
      setLoading(false);
      return;
    }
    if (!foreground) {
      loadSeqRef.current += 1;
      coverQueueRef.current = [];
      setLoading(false);
      return;
    }
    if (loadedKeyRef.current === loadKey) {
      return;
    }
    const seq = ++loadSeqRef.current;
    const isCancelled = () => seq !== loadSeqRef.current;
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        let firstPageRendered = false;
        const onPage = (_added: FileItem[], accumulated: FileItem[]) => {
          if (firstPageRendered) return;
          firstPageRendered = true;
          if (isCancelled()) return;
          setFiles(accumulated.filter((f) => f.media_type === "audio"));
        };
        const fetched =
          effectiveScope === "album" && albumId
            ? await drainPages<FileItem>(
                (cursor) =>
                  albumMembers({
                    repoId,
                    albumId,
                    cursor,
                    limit: 200,
                  }),
                { isCancelled, onPage },
              )
            : await drainPages<FileItem>(
                (cursor) =>
                  fileQuery({
                    repoId,
                    filter: {
                      sourceId:
                        effectiveScope === "source" || effectiveScope === "dir"
                          ? (sourceId ?? undefined)
                          : undefined,
                      dirPrefix: effectiveScope === "dir" ? (dirPath ?? undefined) : undefined,
                      mediaTypes: ["audio"],
                    },
                    cursor,
                    limit: 200,
                  }),
                { isCancelled, onPage },
              );
        if (isCancelled()) return;
        const audioFiles = fetched.filter((f) => f.media_type === "audio");
        setFiles(audioFiles);
        if (audioFiles.length === 0) {
          setMetaMap({});
          loadedKeyRef.current = loadKey;
          setLoading(false);
          return;
        }
        const ids = audioFiles.map((f) => f.id);
        const CHUNK_SIZE = 400;
        const allBatch: MusicTrackMetaItem[] = [];
        for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
          if (isCancelled()) return;
          const part = await musicMetaBatch({ repoId, fileIds: ids.slice(i, i + CHUNK_SIZE) });
          allBatch.push(...part);
        }
        if (isCancelled()) return;
        const nextMap: Record<string, MusicTrackMetaItem> = {};
        for (const item of allBatch) {
          nextMap[item.file_id] = item;
        }
        seedMusicCovers(repoId, allBatch);
        setMetaMap(nextMap);
        mergeFavoriteSnapshot(
          repoId,
          allBatch.map((item) => ({ fileId: item.file_id, favorited: item.favorited })),
        );
        loadedKeyRef.current = loadKey;
      } catch (err) {
        if (isCancelled()) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!isCancelled()) {
          setLoading(false);
        }
      }
    })();
  }, [repoId, foreground, effectiveScope, albumId, sourceId, dirPath, loadKey]);

  const pumpCoverQueue = useCallback(() => {
    while (inFlightCoversRef.current < COVER_CONCURRENCY && coverQueueRef.current.length > 0) {
      const nextId = coverQueueRef.current.shift();
      const activeRepo = repoIdRef.current;
      if (!nextId || !activeRepo) continue;
      inFlightCoversRef.current += 1;
      void musicCover({ repoId: activeRepo, fileId: nextId })
        .then((res) => {
          if (repoIdRef.current !== activeRepo) return;
          setMusicCover(activeRepo, res.file_id, {
            cover_path: res.cover_path,
            cover_color: res.cover_color,
            has_cover_override: res.has_cover_override,
          });
        })
        .catch(() => {
          // 单个封面提取失败时保持曲名占位封面。
        })
        .finally(() => {
          inFlightCoversRef.current = Math.max(0, inFlightCoversRef.current - 1);
          pumpCoverQueue();
        });
    }
  }, []);

  const requestCover = useCallback(
    (fileId: string) => {
      if (requestedCoversRef.current.has(fileId)) return;
      requestedCoversRef.current.add(fileId);
      coverQueueRef.current.push(fileId);
      pumpCoverQueue();
    },
    [pumpCoverQueue],
  );

  const updateCoverMeta = useCallback(
    (
      fileId: string,
      patch: { cover_path: string | null; cover_color: string | null; has_cover_override: boolean },
    ) => {
      requestedCoversRef.current.add(fileId);
      const activeRepo = repoIdRef.current;
      if (activeRepo) {
        setMusicCover(activeRepo, fileId, patch);
      }
    },
    [],
  );

  const entries = useMemo(
    () => files.map((file) => buildMusicTrackEntry(file, metaMap[file.id] ?? null)),
    [files, metaMap],
  );

  return {
    entries,
    loading,
    error,
    effectiveScope,
    scopeKey,
    reload,
    updateCoverMeta,
    requestCover,
  };
}
