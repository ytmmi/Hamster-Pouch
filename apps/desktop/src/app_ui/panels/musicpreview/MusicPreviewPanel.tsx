/**
 * 音乐预览面板（`musicpreview`）：
 * - 默认视图为 1:1 正方形音乐封面卡片（`card`），另支持纯封面墙（`cover`）与列表（`list`）；
 * - 自动跟随当前相册 / 源 / 目录 / 整仓范围，仅显示音频文件；
 * - 实时与「音乐播放器」共享收藏状态（`favoriteStore`）、播放队列（`musicQueueStore`）
 *   与当前播放态指示（`musicPlaybackStateStore`）；
 * - 蓝图上报恒带 `panelId: "musicpreview"`，避免与 `media` 面板的 `audio` 类目串线。
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type JSX,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { useApp } from "../../core/AppContext";
import { setFavoritesBatch, toggleFavorite, useFavorites } from "../../core/favoriteStore";
import { useMusicPlaybackState } from "../../core/musicPlaybackStateStore";
import { publishMusicQueue } from "../../core/musicQueueStore";
import { usePanelMarks } from "../../core/panelMarksStore";
import type { PanelRenderCtx } from "../../core/panelRegistry";
import {
  fileReveal,
  fileSetMarks,
  musicClearCover,
  musicSetCover,
} from "../../shared/api";
import { setActiveDraggedFiles } from "../../shared/dragFiles";
import { usePanelForeground } from "../../shared/panelForeground";
import { useStableCallback } from "../../shared/stableCallback";
import { useMediaFileActions } from "../mediaPreviewActions";
import { useContainerRef, useVariableRowVirtualizer } from "../mediaPreviewVirtualRows";
import { MusicContextMenu } from "./MusicContextMenu";
import { useMusicPreviewData } from "./musicPreviewData";
import { useMusicPreviewSession } from "./musicPreviewSession";
import { MusicPreviewToolbar } from "./MusicPreviewToolbar";
import {
  filterAndSortMusicTracks,
  type MusicScopeMode,
  type MusicTrackEntry,
} from "./musicPreviewView";
import { MusicTrackCell } from "./MusicTrackCell";
import { MusicTrackRow } from "./MusicTrackRow";
import "./musicPreview.css";

export interface MusicPreviewPanelProps {
  api?: PanelRenderCtx["api"];
}

export function MusicPreviewPanel({ api: panelApi }: MusicPreviewPanelProps = {}): JSX.Element {
  const app = useApp();
  const { t, repoId, albumId, sourceId, dirPath, refreshKey, status } = app;
  const session = useMusicPreviewSession(panelApi);
  const favorites = useFavorites(repoId);
  const playback = useMusicPlaybackState();
  const { marks: panelMarks, persist: persistPanelMarks } = usePanelMarks(repoId);

  const [scopeMode, setScopeMode] = useState<MusicScopeMode>("auto");
  const [query, setQuery] = useState("");
  const [onlyMusicMark, setOnlyMusicMark] = useState(false);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [selectedExts, setSelectedExts] = useState<string[]>([]);
  const [selectedMarks, setSelectedMarks] = useState<string[]>([]);
  const [menu, setMenu] = useState<{ x: number; y: number; entry: MusicTrackEntry } | null>(null);
  const anchorRef = useRef<string | null>(null);

  const foreground = usePanelForeground(panelApi);
  const bodyContainer = useContainerRef();
  const [bodyWidth, setBodyWidth] = useState(0);

  const data = useMusicPreviewData({
    repoId,
    albumId,
    sourceId,
    dirPath,
    scopeMode,
    refreshKey,
    foreground,
  });

  useEffect(() => {
    if (!foreground) return;
    const el = bodyContainer.elementRef.current;
    if (!el) return;
    const measure = () => {
      const next = el.clientWidth;
      setBodyWidth((prev) => (prev === next ? prev : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [foreground, bodyContainer.elementRef, bodyContainer.version]);

  const mediaActions = useMediaFileActions({ albumScoped: true });

  const availableExts = useMemo(() => {
    const set = new Set<string>();
    for (const entry of data.entries) {
      if (entry.ext) set.add(entry.ext);
    }
    return [...set].sort();
  }, [data.entries]);

  const availableMarks = useMemo(() => {
    const set = new Set<string>();
    for (const entry of data.entries) {
      for (const mark of entry.file.marks) set.add(mark);
    }
    return [...set].sort();
  }, [data.entries]);

  const visibleEntries = useMemo(
    () =>
      filterAndSortMusicTracks(
        data.entries,
        {
          query,
          onlyMusicMark,
          onlyFavorites,
          exts: selectedExts,
          marks: selectedMarks,
          favoriteIds: favorites.ids,
        },
        session.sortKey,
        session.sortDir,
      ),
    [
      data.entries,
      query,
      onlyMusicMark,
      onlyFavorites,
      selectedExts,
      selectedMarks,
      favorites.ids,
      session.sortKey,
      session.sortDir,
    ],
  );

  // 将当前可见（已筛选 + 已排序）列表同步给音乐播放器。
  useEffect(() => {
    publishMusicQueue(
      repoId,
      data.scopeKey,
      visibleEntries.map((entry) => entry.file),
    );
  }, [repoId, data.scopeKey, visibleEntries]);

  const dispatchFor = useCallback(
    (trigger: "click" | "double_click" | "selection_change", entry: MusicTrackEntry) => {
      app.dispatch({
        trigger,
        target: {
          panelId: "musicpreview",
          mediaType: "audio",
          fileId: entry.file.id,
          format: entry.ext || undefined,
          marks: [...entry.file.marks],
        },
      });
    },
    [app],
  );

  const handleSelect = useCallback(
    (entry: MusicTrackEntry, e: MouseEvent<HTMLDivElement>) => {
      const next = new Set(app.selectedIds);
      const anchor = anchorRef.current ?? app.selectedFile?.id ?? null;
      if (e.shiftKey && anchor) {
        const from = visibleEntries.findIndex((it) => it.file.id === anchor);
        const to = visibleEntries.findIndex((it) => it.file.id === entry.file.id);
        if (from >= 0 && to >= 0) {
          const [start, end] = from <= to ? [from, to] : [to, from];
          next.clear();
          for (let i = start; i <= end; i += 1) {
            next.add(visibleEntries[i].file.id);
          }
          app.setSelectedIds(next);
          app.setSelectedFile(entry.file);
          dispatchFor("selection_change", entry);
          return;
        }
      }
      if (e.ctrlKey || e.metaKey) {
        if (next.has(entry.file.id)) next.delete(entry.file.id);
        else next.add(entry.file.id);
        anchorRef.current = entry.file.id;
        app.setSelectedIds(next);
        app.setSelectedFile(entry.file);
        dispatchFor("selection_change", entry);
        return;
      }
      anchorRef.current = entry.file.id;
      app.setSelectedIds(new Set([entry.file.id]));
      app.setSelectedFile(entry.file);
      dispatchFor("selection_change", entry);
      dispatchFor("click", entry);
    },
    [app, visibleEntries, dispatchFor],
  );

  const handleDoubleClick = useCallback(
    (entry: MusicTrackEntry) => {
      app.setSelectedIds(new Set([entry.file.id]));
      app.setSelectedFile(entry.file);
      dispatchFor("double_click", entry);
    },
    [app, dispatchFor],
  );

  const handleDragStart = useCallback(
    (entry: MusicTrackEntry, e: DragEvent<HTMLDivElement>) => {
      const payload = app.selectedIds.has(entry.file.id)
        ? [...app.selectedIds]
        : [entry.file.id];
      if (!app.selectedIds.has(entry.file.id)) {
        app.setSelectedIds(new Set([entry.file.id]));
        app.setSelectedFile(entry.file);
      }
      setActiveDraggedFiles(payload);
      e.dataTransfer.setData("application/x-hp-files", JSON.stringify(payload));
      e.dataTransfer.effectAllowed = "copyMove";
    },
    [app],
  );

  const handleToggleFavorite = useCallback(
    (fileId: string) => {
      if (!repoId) return;
      void toggleFavorite(repoId, fileId).catch((err: unknown) => {
        status(err instanceof Error ? err.message : String(err), "error");
      });
    },
    [repoId, status],
  );

  const handleBatchFavorite = useCallback(
    (favorited: boolean) => {
      if (!repoId) return;
      const ids = [...app.selectedIds];
      void setFavoritesBatch(repoId, ids, favorited).catch((err: unknown) => {
        status(err instanceof Error ? err.message : String(err), "error");
      });
    },
    [repoId, app.selectedIds, status],
  );

  const handlePickCoverImage = useCallback(
    async (entry: MusicTrackEntry) => {
      if (!repoId) return;
      try {
        const picked = await openDialog({
          multiple: false,
          filters: [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp", "bmp", "gif"] }],
        });
        if (typeof picked !== "string") return;
        const res = await musicSetCover({
          repoId,
          fileId: entry.file.id,
          kind: "image",
          value: picked,
        });
        data.updateCoverMeta(entry.file.id, {
          cover_path: res.cover_path,
          cover_color: res.cover_color,
          has_cover_override: res.has_cover_override,
        });
      } catch (err) {
        status(err instanceof Error ? err.message : String(err), "error");
      }
    },
    [repoId, data, status],
  );

  const handleSetCoverColor = useCallback(
    async (entry: MusicTrackEntry, hex: string) => {
      if (!repoId) return;
      try {
        const res = await musicSetCover({
          repoId,
          fileId: entry.file.id,
          kind: "color",
          value: hex,
        });
        data.updateCoverMeta(entry.file.id, {
          cover_path: res.cover_path,
          cover_color: res.cover_color,
          has_cover_override: res.has_cover_override,
        });
      } catch (err) {
        status(err instanceof Error ? err.message : String(err), "error");
      }
    },
    [repoId, data, status],
  );

  const handleClearCover = useCallback(
    async (entry: MusicTrackEntry) => {
      if (!repoId) return;
      try {
        const res = await musicClearCover({ repoId, fileId: entry.file.id });
        data.updateCoverMeta(entry.file.id, {
          cover_path: res.cover_path,
          cover_color: res.cover_color,
          has_cover_override: res.has_cover_override,
        });
      } catch (err) {
        status(err instanceof Error ? err.message : String(err), "error");
      }
    },
    [repoId, data, status],
  );

  const handleToggleMark = useCallback(
    async (entry: MusicTrackEntry, mark: string, add: boolean) => {
      if (!repoId) return;
      const targetIds = app.selectedIds.has(entry.file.id)
        ? [...app.selectedIds]
        : [entry.file.id];
      try {
        await fileSetMarks({
          repoId,
          fileIds: targetIds,
          add: add ? [mark] : undefined,
          remove: add ? undefined : [mark],
        });
        app.refresh();
      } catch (err) {
        status(err instanceof Error ? err.message : String(err), "error");
      }
    },
    [repoId, app, status],
  );

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        app.setSelectedIds(new Set(visibleEntries.map((it) => it.file.id)));
        return;
      }
      if (e.key === "Escape") {
        app.setSelectedIds(new Set());
        return;
      }
      if (e.key === "Enter" && visibleEntries.length > 0) {
        const current =
          visibleEntries.find((it) => app.selectedIds.has(it.file.id)) ?? visibleEntries[0];
        if (current) {
          e.preventDefault();
          handleDoubleClick(current);
        }
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowLeft") {
        if (visibleEntries.length === 0) return;
        e.preventDefault();
        const delta = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : -1;
        const idx = visibleEntries.findIndex((it) => it.file.id === app.selectedFile?.id);
        const nextIdx =
          idx < 0 ? 0 : Math.max(0, Math.min(visibleEntries.length - 1, idx + delta));
        const nextEntry = visibleEntries[nextIdx];
        if (nextEntry) {
          anchorRef.current = nextEntry.file.id;
          app.setSelectedIds(new Set([nextEntry.file.id]));
          app.setSelectedFile(nextEntry.file);
          dispatchFor("selection_change", nextEntry);
        }
      }
    },
    [app, visibleEntries, handleDoubleClick, dispatchFor],
  );

  const handleContextMenu = useCallback(
    (entry: MusicTrackEntry, e: MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      if (!app.selectedIds.has(entry.file.id)) {
        app.setSelectedIds(new Set([entry.file.id]));
        app.setSelectedFile(entry.file);
      }
      setMenu({ x: e.clientX, y: e.clientY, entry });
    },
    [app],
  );

  const handleToggleExt = useCallback((ext: string) => {
    setSelectedExts((prev) =>
      prev.includes(ext) ? prev.filter((x) => x !== ext) : [...prev, ext],
    );
  }, []);

  const handleToggleMarkFilter = useCallback((mark: string) => {
    setSelectedMarks((prev) =>
      prev.includes(mark) ? prev.filter((x) => x !== mark) : [...prev, mark],
    );
  }, []);

  const handleClearFilters = useCallback(() => {
    setScopeMode("auto");
    setOnlyMusicMark(false);
    setOnlyFavorites(false);
    setSelectedExts([]);
    setSelectedMarks([]);
  }, []);

  const stableSelect = useStableCallback(handleSelect);
  const stableDoubleClick = useStableCallback(handleDoubleClick);
  const stableContextMenu = useStableCallback(handleContextMenu);
  const stableDragStart = useStableCallback(handleDragStart);
  const stableToggleFavorite = useStableCallback(handleToggleFavorite);
  const stableRequestCover = useStableCallback(data.requestCover);

  const favoriteLabel = t("music.favorite.add");
  const unfavoriteLabel = t("music.favorite.remove");

  const musicLayout = useMemo(() => {
    if (session.view === "list") {
      return { cols: 1, rowHeight: 48, gap: 2 };
    }
    const gap = session.view === "cover" ? 8 : 14;
    const cols =
      bodyWidth > 0 ? Math.max(1, Math.floor((bodyWidth + gap) / (session.coverSize + gap))) : 1;
    const colW =
      bodyWidth > 0
        ? Math.max(session.coverSize, (bodyWidth - (cols - 1) * gap) / cols)
        : session.coverSize;
    if (session.view === "cover") {
      return { cols, rowHeight: Math.ceil(colW), gap };
    }
    return { cols, rowHeight: Math.ceil(Math.max(32, colW - 8)) + 8 + 7 + 36, gap };
  }, [session.view, session.coverSize, bodyWidth]);

  const musicRows = useMemo(() => {
    const rows: MusicTrackEntry[][] = [];
    for (let i = 0; i < visibleEntries.length; i += musicLayout.cols) {
      rows.push(visibleEntries.slice(i, i + musicLayout.cols));
    }
    return rows;
  }, [visibleEntries, musicLayout.cols]);

  const musicRowHeights = useMemo(
    () => (foreground ? musicRows.map(() => musicLayout.rowHeight) : []),
    [foreground, musicRows, musicLayout.rowHeight],
  );

  const musicVirtual = useVariableRowVirtualizer(
    bodyContainer.elementRef,
    musicRowHeights,
    bodyContainer.version,
    musicLayout.gap,
  );

  const gridStyle = useMemo(
    () =>
      ({
        "--mup-cover-size": `${session.coverSize}px`,
      }) as CSSProperties,
    [session.coverSize],
  );

  const selectedList = useMemo(
    () => [...app.selectedIds],
    [app.selectedIds],
  );

  if (!repoId) {
    return (
      <div className="mup-panel mup-empty-state">
        <span>{t("musicpreview.noRepo")}</span>
      </div>
    );
  }

  return (
    <div className="mup-panel" tabIndex={0} onKeyDown={handleKeyDown}>
      <MusicPreviewToolbar
        t={t}
        totalCount={data.entries.length}
        visibleCount={visibleEntries.length}
        query={query}
        onQueryChange={setQuery}
        view={session.view}
        onViewChange={session.setView}
        coverSize={session.coverSize}
        onCoverSizeChange={session.setCoverSize}
        sortKey={session.sortKey}
        onSortKeyChange={session.setSortKey}
        sortDir={session.sortDir}
        onSortDirChange={session.setSortDir}
        scopeMode={scopeMode}
        onScopeModeChange={setScopeMode}
        onlyMusicMark={onlyMusicMark}
        onOnlyMusicMarkChange={setOnlyMusicMark}
        onlyFavorites={onlyFavorites}
        onOnlyFavoritesChange={setOnlyFavorites}
        availableExts={availableExts}
        selectedExts={selectedExts}
        onToggleExt={handleToggleExt}
        availableMarks={availableMarks}
        selectedMarks={selectedMarks}
        onToggleMark={handleToggleMarkFilter}
        onClearFilters={handleClearFilters}
      />

      {foreground && (
        <div
          ref={bodyContainer.ref}
          className={`mup-body is-${session.view}`}
          style={gridStyle}
          role="listbox"
          aria-multiselectable="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) app.setSelectedIds(new Set());
          }}
        >
          {data.error ? (
            <div className="mup-empty-state is-error">{data.error}</div>
          ) : data.loading && data.entries.length === 0 ? (
            <div className="mup-empty-state">{t("musicpreview.loading")}</div>
          ) : visibleEntries.length === 0 ? (
            <div className="mup-empty-state">{t("musicpreview.empty")}</div>
          ) : session.view === "list" ? (
            <div style={{ position: "relative", height: musicVirtual.totalSize, width: "100%" }}>
              {musicVirtual.rows.map((vRow) => {
                const rowEntries = musicRows[vRow.index] ?? [];
                return (
                  <div
                    key={vRow.index}
                    className="mup-list"
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      right: 0,
                      transform: `translateY(${vRow.start}px)`,
                    }}
                  >
                    {rowEntries.map((entry) => (
                      <MusicTrackRow
                        key={entry.file.id}
                        repoId={repoId}
                        entry={entry}
                        selected={app.selectedIds.has(entry.file.id)}
                        favorited={favorites.ids.has(entry.file.id)}
                        isCurrent={playback.fileId === entry.file.id}
                        isPlaying={playback.fileId === entry.file.id && playback.playing}
                        favoriteLabel={favoriteLabel}
                        unfavoriteLabel={unfavoriteLabel}
                        onSelect={stableSelect}
                        onDoubleClick={stableDoubleClick}
                        onContextMenu={stableContextMenu}
                        onDragStart={stableDragStart}
                        onToggleFavorite={stableToggleFavorite}
                        onNeedCover={stableRequestCover}
                      />
                    ))}
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ position: "relative", height: musicVirtual.totalSize, width: "100%" }}>
              {musicVirtual.rows.map((vRow) => {
                const rowEntries = musicRows[vRow.index] ?? [];
                return (
                  <div
                    key={vRow.index}
                    className={`mup-grid is-${session.view}`}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      right: 0,
                      transform: `translateY(${vRow.start}px)`,
                      gridTemplateColumns: `repeat(${musicLayout.cols}, minmax(0, 1fr))`,
                    }}
                  >
                    {rowEntries.map((entry) => (
                      <MusicTrackCell
                        key={entry.file.id}
                        repoId={repoId}
                        entry={entry}
                        mode={session.view === "cover" ? "cover" : "card"}
                        selected={app.selectedIds.has(entry.file.id)}
                        favorited={favorites.ids.has(entry.file.id)}
                        isCurrent={playback.fileId === entry.file.id}
                        isPlaying={playback.fileId === entry.file.id && playback.playing}
                        favoriteLabel={favoriteLabel}
                        unfavoriteLabel={unfavoriteLabel}
                        onSelect={stableSelect}
                        onDoubleClick={stableDoubleClick}
                        onContextMenu={stableContextMenu}
                        onDragStart={stableDragStart}
                        onToggleFavorite={stableToggleFavorite}
                        onNeedCover={stableRequestCover}
                      />
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {menu && (
        <MusicContextMenu
          t={t}
          x={menu.x}
          y={menu.y}
          entry={menu.entry}
          selectedIds={selectedList}
          favorited={favorites.ids.has(menu.entry.file.id)}
          panelMarks={panelMarks}
          inAlbum={Boolean(albumId)}
          onClose={() => setMenu(null)}
          onPlay={() => handleDoubleClick(menu.entry)}
          onToggleFavorite={() => handleToggleFavorite(menu.entry.file.id)}
          onBatchFavorite={handleBatchFavorite}
          onPickCoverImage={() => void handlePickCoverImage(menu.entry)}
          onSetCoverColor={(hex) => void handleSetCoverColor(menu.entry, hex)}
          onClearCover={() => void handleClearCover(menu.entry)}
          onPersistMarks={persistPanelMarks}
          onToggleMark={(mark, add) => void handleToggleMark(menu.entry, mark, add)}
          onReveal={() => {
            if (!repoId) return;
            void fileReveal({ repoId, fileId: menu.entry.file.id }).catch((err: unknown) =>
              status(err instanceof Error ? err.message : String(err), "error"),
            );
          }}
          onDelete={() => {
            void mediaActions.deleteSelected();
          }}
        />
      )}
    </div>
  );
}
