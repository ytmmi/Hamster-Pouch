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
}): MusicPreviewDataState {
  const { repoId, albumId, sourceId, dirPath, scopeMode, refreshKey } = args;
  const effectiveScope = resolveMusicEffectiveScope(scopeMode, { albumId, sourceId, dirPath });
  const scopeKey = buildMusicScopeKey(repoId, effectiveScope, { albumId, sourceId, dirPath });

  const [files, setFiles] = useState<FileItem[]>([]);
  const [metaMap, setMetaMap] = useState<Record<string, MusicTrackMetaItem>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [manualTick, setManualTick] = useState(0);

  const loadSeqRef = useRef(0);
  const requestedCoversRef = useRef<Set<string>>(new Set());
  const inFlightCoversRef = useRef(0);
  const coverQueueRef = useRef<string[]>([]);
  const repoIdRef = useRef(repoId);
  repoIdRef.current = repoId;

  const reload = useCallback(() => setManualTick((n) => n + 1), []);

  useEffect(() => {
    requestedCoversRef.current.clear();
    coverQueueRef.current = [];
  }, [repoId]);

  useEffect(() => {
    const seq = ++loadSeqRef.current;
    if (!repoId) {
      setFiles([]);
      setMetaMap({});
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    void (async () => {
      try {
        const fetched =
          effectiveScope === "album" && albumId
            ? await drainPages<FileItem>((cursor) =>
                albumMembers({
                  repoId,
                  albumId,
                  cursor,
                  limit: 200,
                }),
              )
            : await drainPages<FileItem>((cursor) =>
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
              );
        if (seq !== loadSeqRef.current) return;
        const audioFiles = fetched.filter((f) => f.media_type === "audio");
        setFiles(audioFiles);
        if (audioFiles.length === 0) {
          setMetaMap({});
          setLoading(false);
          return;
        }
        const ids = audioFiles.map((f) => f.id);
        const batch = await musicMetaBatch({ repoId, fileIds: ids });
        if (seq !== loadSeqRef.current) return;
        const nextMap: Record<string, MusicTrackMetaItem> = {};
        for (const item of batch) {
          nextMap[item.file_id] = item;
        }
        setMetaMap(nextMap);
        mergeFavoriteSnapshot(
          repoId,
          batch.map((item) => ({ fileId: item.file_id, favorited: item.favorited })),
        );
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    })();
  }, [repoId, effectiveScope, albumId, sourceId, dirPath, refreshKey, manualTick]);

  const pumpCoverQueue = useCallback(() => {
    while (inFlightCoversRef.current < COVER_CONCURRENCY && coverQueueRef.current.length > 0) {
      const nextId = coverQueueRef.current.shift();
      const activeRepo = repoIdRef.current;
      if (!nextId || !activeRepo) continue;
      inFlightCoversRef.current += 1;
      void musicCover({ repoId: activeRepo, fileId: nextId })
        .then((res) => {
          if (repoIdRef.current !== activeRepo) return;
          setMetaMap((prev) => {
            const existing = prev[res.file_id];
            if (!existing) return prev;
            if (
              existing.cover_path === res.cover_path &&
              existing.cover_color === res.cover_color &&
              existing.has_cover_override === res.has_cover_override
            ) {
              return prev;
            }
            return {
              ...prev,
              [res.file_id]: {
                ...existing,
                cover_path: res.cover_path,
                cover_color: res.cover_color,
                has_cover_override: res.has_cover_override,
              },
            };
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
      setMetaMap((prev) => {
        const existing = prev[fileId] ?? {
          file_id: fileId,
          title: null,
          artist: null,
          album: null,
          duration_ms: null,
          cover_path: null,
          cover_color: null,
          has_cover_override: false,
          favorited: false,
        };
        return {
          ...prev,
          [fileId]: {
            ...existing,
            ...patch,
          },
        };
      });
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
