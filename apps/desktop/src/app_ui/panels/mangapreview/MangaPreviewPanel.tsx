/**
 * 漫画预览面板（`mangapreview`）：
 * - 统一「图标 + 二级菜单」工具条（搜索 / 筛选 / 范围联动 / 3 视图 / 封面尺寸 / 排序）；
 * - 视图、封面尺寸与排序接入 `panel.mangapreview.*` 设置持久化；
 * - 批量拉取 `workReadingStatsBatch` 在卡片/列表上展示阅读进度条；
 * - 支持 Shift/Ctrl 多选、键盘导航（方向键 / Enter / Ctrl+A / Escape）、
 *   拖拽打标/入相册（`application/x-hp-files`）与完整右键菜单（打开阅读/档案/换封面/标记/删标）。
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
import { requestMangaRead } from "../../core/mangaReadStore";
import { useAllMarks } from "../../core/markStore";
import { usePanelMarks } from "../../core/panelMarksStore";
import type { PanelRenderCtx } from "../../core/panelRegistry";
import { useDismissableLayer } from "../../menu/useDismissableLayer";
import {
  fileSetMarks,
  mangaClearCover,
  mangaCover,
  mangaList,
  mangaSetCover,
  workReadingStatsBatch,
  type MangaListItem,
} from "../../shared/api";
import { assetUrl } from "../../shared/assetUrl";
import { errorTextOf } from "../../shared/api/response";
import { setActiveDraggedFiles } from "../../shared/dragFiles";
import type { WorkReadingStats } from "../../shared/types";
import { MangaContextMenu } from "./MangaContextMenu";
import {
  MangaPreviewToolbar,
  type MangaReadStatusFilter,
  type MangaScopeMode,
} from "./MangaPreviewToolbar";
import { useMangaPreviewSession } from "./mangaPreviewSession";
import {
  filterAndSortMangaItems,
  type MangaFilter,
} from "./mangaPreviewHelpers";
import "../workPanels.css";

export interface MangaPreviewPanelProps {
  api?: PanelRenderCtx["api"];
}

export function MangaPreviewPanel({ api: panelApi }: MangaPreviewPanelProps = {}): JSX.Element {
  const app = useApp();
  const { t, repoId, refreshKey, sourceId, dirPath } = app;
  const session = useMangaPreviewSession(panelApi);
  const allMarks = useAllMarks();
  const { marks: panelMarks, persist: persistPanelMarks } = usePanelMarks(repoId);

  const [items, setItems] = useState<MangaListItem[]>([]);
  const [covers, setCovers] = useState<Record<string, string>>({});
  const [statsById, setStatsById] = useState<Record<string, WorkReadingStats>>({});
  const [filter, setFilter] = useState<MangaFilter>("all");
  const [scope, setScope] = useState<MangaScopeMode>("all");
  const [readStatus, setReadStatus] = useState<MangaReadStatusFilter>("all");
  const [selectedMarks, setSelectedMarks] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; item: MangaListItem } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<string | null>(null);
  const requestedCoversRef = useRef<Set<string>>(new Set());

  useDismissableLayer({
    active: menu !== null,
    ownRef: menuRef,
    onDismiss: () => setMenu(null),
  });

  const scopedSourceId = scope === "all" ? null : sourceId;
  const scopedDirPrefix = scope === "dir" ? dirPath : null;

  const reload = useCallback(async () => {
    if (!repoId) {
      setItems([]);
      setStatsById({});
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await mangaList(repoId, scopedSourceId, scopedDirPrefix);
      setItems(list);
      if (list.length > 0) {
        workReadingStatsBatch(
          repoId,
          list.map((it) => it.id),
        )
          .then((map) => setStatsById(map))
          .catch(() => setStatsById({}));
      } else {
        setStatsById({});
      }
    } catch (err) {
      setError(errorTextOf(t, err));
    } finally {
      setLoading(false);
    }
  }, [repoId, scopedSourceId, scopedDirPrefix, t]);

  useEffect(() => {
    void reload();
  }, [reload, refreshKey]);

  useEffect(() => {
    requestedCoversRef.current.clear();
    setCovers({});
  }, [repoId]);

  useEffect(() => {
    if (!repoId || items.length === 0) return;
    let cancelled = false;
    const missing = items.filter((item) => !requestedCoversRef.current.has(item.id));
    if (missing.length === 0) return;
    void (async () => {
      for (const item of missing) {
        if (cancelled) break;
        requestedCoversRef.current.add(item.id);
        try {
          const cover = await mangaCover(repoId, item.id);
          if (cancelled) break;
          setCovers((prev) => ({
            ...prev,
            [item.id]: cover ? assetUrl(cover.path) : "",
          }));
        } catch {
          if (!cancelled) {
            setCovers((prev) => ({ ...prev, [item.id]: "" }));
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [repoId, items]);

  const availableMarks = useMemo(() => {
    const set = new Set<string>(allMarks);
    for (const item of items) {
      for (const m of item.marks) set.add(m);
    }
    return [...set].sort();
  }, [allMarks, items]);

  const visibleItems = useMemo(
    () =>
      filterAndSortMangaItems(items, filter, query, session.sortKey, session.sortDir, {
        readStatus,
        selectedMarks,
        statsById,
      }),
    [items, filter, query, session.sortKey, session.sortDir, readStatus, selectedMarks, statsById],
  );

  const selectedMangaItems = useMemo(
    () => visibleItems.filter((it) => app.selectedIds.has(it.id)),
    [visibleItems, app.selectedIds],
  );

  const selectAndDispatch = useCallback(
    (item: MangaListItem, trigger: "click" | "double_click", e?: MouseEvent) => {
      if (trigger === "click" && e) {
        const next = new Set(app.selectedIds);
        const anchor = anchorRef.current ?? app.selectedFile?.id ?? null;
        if (e.shiftKey && anchor) {
          const from = visibleItems.findIndex((it) => it.id === anchor);
          const to = visibleItems.findIndex((it) => it.id === item.id);
          if (from >= 0 && to >= 0) {
            const [start, end] = from <= to ? [from, to] : [to, from];
            next.clear();
            for (let i = start; i <= end; i += 1) next.add(visibleItems[i].id);
            app.setSelectedIds(next);
            app.setSelectedFile({
              id: item.id,
              source_id: item.source_id,
              relative_path: item.relative_path,
              media_type: item.media_type,
              marks: item.marks,
              size: item.size,
              mtime: item.mtime,
              width: null,
              height: null,
            });
            return;
          }
        }
        if (e.ctrlKey || e.metaKey) {
          if (next.has(item.id)) next.delete(item.id);
          else next.add(item.id);
          anchorRef.current = item.id;
          app.setSelectedIds(next);
        } else {
          anchorRef.current = item.id;
          app.setSelectedIds(new Set([item.id]));
        }
      } else if (trigger === "click") {
        anchorRef.current = item.id;
        app.setSelectedIds(new Set([item.id]));
      }

      app.setSelectedFile({
        id: item.id,
        source_id: item.source_id,
        relative_path: item.relative_path,
        media_type: item.media_type,
        marks: item.marks,
        size: item.size,
        mtime: item.mtime,
        width: null,
        height: null,
      });
      app.dispatch({
        trigger,
        target: {
          panelId: "mangapreview",
          mediaType: item.media_type,
          fileId: item.id,
          marks: item.marks,
        },
      });
    },
    [app, visibleItems],
  );

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      app.setSelectedIds(new Set(visibleItems.map((it) => it.id)));
      return;
    }
    if (e.key === "Escape") {
      app.setSelectedIds(new Set());
      anchorRef.current = null;
      return;
    }
    if (visibleItems.length === 0) return;
    const curIdx = visibleItems.findIndex((it) => it.id === app.selectedFile?.id);
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      const next = visibleItems[Math.min(visibleItems.length - 1, Math.max(0, curIdx + 1))];
      selectAndDispatch(next, "click");
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      const prev = visibleItems[Math.max(0, curIdx <= 0 ? 0 : curIdx - 1)];
      selectAndDispatch(prev, "click");
    } else if (e.key === "Enter" && curIdx >= 0) {
      e.preventDefault();
      selectAndDispatch(visibleItems[curIdx], "double_click");
    }
  };

  const handleDragStart = (item: MangaListItem, e: DragEvent<HTMLButtonElement>) => {
    const ids = app.selectedIds.has(item.id)
      ? [...app.selectedIds]
      : [item.id];
    setActiveDraggedFiles(ids, item.media_type);
    e.dataTransfer.setData("application/x-hp-files", JSON.stringify(ids));
    e.dataTransfer.effectAllowed = "copy";
  };

  const handleContextMenu = (e: MouseEvent, item: MangaListItem) => {
    e.preventDefault();
    e.stopPropagation();
    if (!app.selectedIds.has(item.id)) {
      app.setSelectedIds(new Set([item.id]));
      anchorRef.current = item.id;
    }
    setMenu({ x: e.clientX, y: e.clientY, item });
  };

  const toggleMarkOnSelection = async (mark: string, on: boolean) => {
    if (!repoId || !menu) return;
    const ids = selectedMangaItems.length > 0 ? selectedMangaItems.map((it) => it.id) : [menu.item.id];
    try {
      await fileSetMarks({ repoId, fileIds: ids, add: on ? [mark] : [], remove: on ? [] : [mark] });
      await reload();
      app.refresh();
    } catch (err) {
      setError(errorTextOf(t, err));
    }
  };

  const removeMangaMark = async (item: MangaListItem) => {
    if (!repoId) return;
    const ids = selectedMangaItems.length > 0 ? selectedMangaItems.map((it) => it.id) : [item.id];
    try {
      await fileSetMarks({ repoId, fileIds: ids, remove: ["manga"] });
      await reload();
      app.refresh();
    } catch (err) {
      setError(errorTextOf(t, err));
    }
  };

  const handlePickCover = async (item: MangaListItem) => {
    if (!repoId) return;
    const picked = await openDialog({
      multiple: false,
      directory: false,
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif", "bmp"] }],
    });
    const path = Array.isArray(picked) ? picked[0] : picked;
    if (!path) return;
    try {
      const updated = await mangaSetCover(repoId, item.id, path);
      setCovers((prev) => ({
        ...prev,
        [item.id]: updated ? `${assetUrl(updated.path)}?t=${Date.now()}` : "",
      }));
      app.refresh();
    } catch (err) {
      setError(errorTextOf(t, err));
    }
  };

  const handleClearCover = async (item: MangaListItem) => {
    if (!repoId) return;
    try {
      await mangaClearCover(repoId, item.id);
      requestedCoversRef.current.delete(item.id);
      const cover = await mangaCover(repoId, item.id);
      setCovers((prev) => ({ ...prev, [item.id]: cover ? assetUrl(cover.path) : "" }));
      app.refresh();
    } catch (err) {
      setError(errorTextOf(t, err));
    }
  };

  const clearAllFilters = () => {
    setFilter("all");
    setScope("all");
    setReadStatus("all");
    setSelectedMarks([]);
    setQuery("");
  };

  const panelStyle = { "--manga-cover-size": `${session.coverSize}px` } as CSSProperties;
  const hasFilters =
    filter !== "all" ||
    scope !== "all" ||
    readStatus !== "all" ||
    selectedMarks.length > 0 ||
    query.trim().length > 0;

  return (
    <div
      className="panel-shell manga-preview-panel"
      style={panelStyle}
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      <MangaPreviewToolbar
        count={visibleItems.length}
        searchQuery={query}
        onSearchChange={setQuery}
        filter={filter}
        onFilterChange={setFilter}
        scope={scope}
        onScopeChange={setScope}
        readStatus={readStatus}
        onReadStatusChange={setReadStatus}
        availableMarks={availableMarks}
        selectedMarks={selectedMarks}
        onToggleMark={(mark) =>
          setSelectedMarks((prev) =>
            prev.includes(mark) ? prev.filter((m) => m !== mark) : [...prev, mark],
          )
        }
        onClearFilters={clearAllFilters}
        view={session.view}
        onViewChange={session.setView}
        coverSize={session.coverSize}
        onCoverSizeChange={session.setCoverSize}
        sortKey={session.sortKey}
        sortDir={session.sortDir}
        onSortKeyChange={session.setSortKey}
        onSortDirChange={session.setSortDir}
        t={t}
      />

      {error && <div className="pf-error">{error}</div>}

      <div className="manga-preview-body">
        {!loading && visibleItems.length === 0 ? (
          <div className="manga-empty-state">
            <div className="manga-empty-title">
              {hasFilters && items.length > 0
                ? t("manga.preview.emptyFiltered")
                : t("manga.preview.empty")}
            </div>
            {hasFilters && items.length > 0 && (
              <button type="button" className="manga-empty-reset" onClick={clearAllFilters}>
                {t("preview.toolbar.clearAll")}
              </button>
            )}
          </div>
        ) : (
          <div
            className={
              session.view === "list"
                ? "bp-rows"
                : session.view === "cover"
                  ? "bp-cover-grid"
                  : "manga-card-grid"
            }
          >
            {visibleItems.map((item) => {
              const selected = app.selectedIds.has(item.id) || app.selectedFile?.id === item.id;
              const coverUrl = covers[item.id];
              const stats = statsById[item.id];
              const pct = stats ? Math.round(Math.max(0, Math.min(1, stats.lastProgress)) * 100) : 0;
              return (
                <button
                  key={item.id}
                  type="button"
                  draggable
                  className={`manga-card${selected ? " selected" : ""}${session.view === "list" ? " is-list" : ""}`}
                  onClick={(e) => selectAndDispatch(item, "click", e)}
                  onDoubleClick={() => selectAndDispatch(item, "double_click")}
                  onContextMenu={(e) => handleContextMenu(e, item)}
                  onDragStart={(e) => handleDragStart(item, e)}
                  onDragEnd={() => setActiveDraggedFiles(null)}
                  title={item.relative_path}
                >
                  <div className="manga-card-cover">
                    {coverUrl ? (
                      <img src={coverUrl} alt={item.display_name} loading="lazy" />
                    ) : (
                      <div className="manga-card-placeholder">
                        {item.media_type.toUpperCase()}
                      </div>
                    )}
                    <span className="manga-card-badge">{item.media_type.toUpperCase()}</span>
                    {pct > 0 && (
                      <div className="pv-progress-bar" title={`${pct}%`}>
                        <span style={{ width: `${pct}%` }} />
                      </div>
                    )}
                  </div>
                  <div className="manga-card-title">{item.display_name}</div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {menu && (
        <div ref={menuRef}>
          <MangaContextMenu
            x={menu.x}
            y={menu.y}
            selectedCount={selectedMangaItems.length || 1}
            marks={menu.item.marks}
            availableMarks={availableMarks}
            panelMarks={panelMarks}
            onPersistPanelMarks={persistPanelMarks}
            onToggleMark={(mark, on) => void toggleMarkOnSelection(mark, on)}
            onOpenRead={() => {
              const stats = statsById[menu.item.id];
              requestMangaRead(
                menu.item.id,
                stats?.lastChapterKey ?? null,
                stats?.lastPageIndex ?? 0,
              );
              app.focusPanel("mangareader");
            }}
            onOpenProfile={() => {
              selectAndDispatch(menu.item, "click");
              app.focusPanel("mangaprofile");
            }}
            onSetCover={() => void handlePickCover(menu.item)}
            onClearCover={() => void handleClearCover(menu.item)}
            onRemoveMangaMark={() => void removeMangaMark(menu.item)}
            onClose={() => setMenu(null)}
            t={t}
          />
        </div>
      )}
    </div>
  );
}
