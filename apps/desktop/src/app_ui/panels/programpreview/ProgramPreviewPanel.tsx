/**
 * 程序预览面板（`programpreview`）：重写版。
 *
 * - **全自动识别入库**：扫描媒体源时自动识别程序目录，不再使用半自动候选抽屉；
 *   工具条提供轻量「忽略清单」弹窗用于恢复被忽略的目录。
 * - **全局状态同步**：消费 `core/programStore` 的 `useProgramStore`，与「源」「相册」
 *   共用同一份程序清单与运行态，消除重复拉取与状态不同步。
 * - **严格作用域过滤 + 搜索 + 行虚拟化**：按源面板选中的源/目录严格过滤，
 *   支持关键词搜索与 `useVariableRowVirtualizer` 按行虚拟化。
 * - **蓝图控制跳转**：双击只更新 `app.selectedFile` 并上报 `double_click`，
 *   面板自身**不硬编码** `focusPanel("programprofile")`，跳转行为完全交由蓝图配置控制。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type JSX } from "react";

import { useApp } from "../../core/AppContext";
import { useAlbumStore } from "../../core/albumStore";
import { useAllMarks } from "../../core/markStore";
import { usePanelMarks } from "../../core/panelMarksStore";
import type { PanelRenderCtx } from "../../core/panelRegistry";
import { markProgramRunning, patchProgramItem, removeProgramItem, useProgramStore } from "../../core/programStore";
import {
  commonInheritedMarks,
  effectiveMarksForObject,
  inheritedMarksForObject,
  toProgramRootPrefixes,
} from "../../shared/markInheritance";
import { ObjectMarkMenuTree } from "../markMenu";

import {
  albumAddMember,
  albumMembers,
  fileSetMarks,
  programImportExe,
  programLaunch,
  programPromoteParent,
  programReveal,
  programUnregister,
  programUpdate,
} from "../../shared/api";
import { usePanelForeground } from "../../shared/panelForeground";
import { useStableCallback } from "../../shared/stableCallback";
import { drainPages } from "../mediaPreviewPaging";
import { buildAlbumTree, containsMedia, effectiveMediaType, type AlbumNode } from "../album/tree";
import { ContextMenu } from "../../menu/ContextMenu";
import { useDismissableLayer } from "../../menu/useDismissableLayer";
import { useContainerRef, useVariableRowVirtualizer } from "../mediaPreviewVirtualRows";
import { ProgramCell } from "./ProgramCell";
import { ProgramToolbar } from "./programToolbar";
import { ProgramIgnoredDrawer } from "./programIgnoredModal";
import {
  buildProgramDragIds,
  buildProgramDragPayload,
  PROGRAM_DRAG_MIME,
} from "./programDrag";
import { setActiveDraggedFiles } from "../../shared/dragFiles";
import { isExternalFileDrag, resolveDroppedFilePaths } from "./programExternalDrop";
import {
  programColumnCount,
  filterPrograms,
  searchPrograms,
  sortPrograms,
} from "./programView";
import { useProgramViewState } from "./programSession";
import { filterByLink, matchesProgramLink, type ProgramBadgeContext } from "./programLink";
import {
  selectProgramIds,
  selectionAnchorAfter,
  stepProgramFocus,
  type ProgramFocusKey,
  type ProgramSelectModifiers,
} from "./programSelection";
import type { AlbumItem, FileItem, ProgramItem } from "../../shared/types";

const GRID_GAP = 10;
const CELL_VERTICAL_PADDING = 18; // .pp-cell padding (8*2) + border (1*2)
const CELL_GAP = 4;

function estimateCellHeight(
  row: ProgramItem,
  iconDrawSize: number,
  showName: boolean,
  running: boolean,
  isNarrow: boolean,
): number {
  let h = CELL_VERTICAL_PADDING + iconDrawSize;
  if (showName && !isNarrow) {
    h += CELL_GAP + 18;
  }
  const hasVersion = !isNarrow && row.version !== null && row.version.trim().length > 0;
  if (hasVersion) {
    h += CELL_GAP + 16;
  }
  const hasBadges = running || row.marks.includes("game") || row.marks.includes("tool");
  if (hasBadges) {
    h += CELL_GAP + 6;
  }
  if (row.launch_count > 0) {
    h += CELL_GAP + 14;
  }
  return h;
}

export function ProgramPreviewPanel({ api }: { api: PanelRenderCtx["api"] }): JSX.Element {
  const app = useApp();
  const { t } = app;
  const repoId = app.repoId;
  const foreground = usePanelForeground(api);
  const view = useProgramViewState(api);
  const store = useProgramStore(repoId, app.refreshKey);

  const [searchQuery, setSearchQuery] = useState("");
  const [ignoredOpen, setIgnoredOpen] = useState(false);
  const [refreshSeed, setRefreshSeed] = useState<Readonly<Record<string, number>>>({});
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [externalDragOver, setExternalDragOver] = useState(false);
  const dragDepthRef = useRef(0);
  const [menu, setMenu] = useState<{ fileId: string; x: number; y: number } | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [openAlbumSub, setOpenAlbumSub] = useState(false);
  const [openMarkSub, setOpenMarkSub] = useState(false);
  const [albumProgramIds, setAlbumProgramIds] = useState<ReadonlySet<string> | null>(null);
  const albumStore = useAlbumStore(repoId, app.refreshKey);
  const { marks: panelMarks, persist: persistPanelMarks } = usePanelMarks(repoId);
  const allRegisteredMarks = useAllMarks();
  const albumTree = useMemo(() => buildAlbumTree([...albumStore.albums]), [albumStore.albums]);
  const albumById = albumStore.albumById;
  const programRootPrefixes = useMemo(
    () => toProgramRootPrefixes(store.roots),
    [store.roots],
  );
  const container = useContainerRef();
  const containerRef = container.elementRef;
  const [containerWidth, setContainerWidth] = useState(0);

  const anchorRef = useRef<string | null>(null);
  const selectionTokenRef = useRef(0);

  const context = useMemo<ProgramBadgeContext>(
    () => ({
      sourceId: app.sourceId,
      dirPath: app.dirPath,
      roots: store.roots,
    }),
    [app.sourceId, app.dirPath, store.roots],
  );

  useEffect(() => {
    if (!foreground) return;
    const el = containerRef.current;
    if (!el) return;
    setContainerWidth(el.clientWidth);
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width ?? 0;
      setContainerWidth((prev) => (prev === next ? prev : next));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [foreground, containerRef, container.version]);

  useEffect(() => {
    if (!repoId || !app.albumId) {
      setAlbumProgramIds(null);
      return;
    }
    if (!foreground) return;
    const activeAlbum = albumStore.albumById.get(app.albumId);
    if (activeAlbum && activeAlbum.program_count === 0) {
      setAlbumProgramIds(null);
      return;
    }
    let cancelled = false;
    const targetAlbumId = app.albumId;
    void (async () => {
      try {
        const items = await drainPages<FileItem>(
          async (cursor) => {
            const page = await albumMembers({ repoId, albumId: targetAlbumId, cursor, limit: 500 });
            return { items: page.items, nextCursor: page.nextCursor ?? null };
          },
          { isCancelled: () => cancelled },
        );
        if (cancelled) return;
        const ids = new Set(
          items.filter((f) => f.media_type === "program").map((f) => f.id),
        );
        setAlbumProgramIds(ids);
      } catch {
        if (!cancelled) setAlbumProgramIds(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [foreground, repoId, app.albumId, app.refreshKey, albumStore.albumById]);

  const inAlbumChain = Boolean(app.albumId && albumProgramIds && albumProgramIds.size > 0);
  const inheritedMarksOfProgram = useCallback(
    (row: ProgramItem): string[] => {
      if (inAlbumChain && app.albumId) {
        return inheritedMarksForObject(panelMarks, {
          kind: "album",
          albumId: app.albumId,
          albumById: albumStore.albumById,
        });
      }
      return inheritedMarksForObject(panelMarks, {
        kind: "source",
        sourceId: row.source_id,
        relativePath: row.dir_relative_path,
        isProgramDir: true,
        programRoots: programRootPrefixes,
      });
    },
    [inAlbumChain, app.albumId, panelMarks, albumStore.albumById, programRootPrefixes],
  );
  const ownById = useMemo(() => new Map(store.items.map((r) => [r.file_id, r])), [store.items]);
  const effectiveItems = useMemo(
    () =>
      store.items.map((row) => {
        const inherited = inheritedMarksOfProgram(row);
        if (inherited.length === 0) return row;
        return { ...row, marks: effectiveMarksForObject(row.marks, inherited) };
      }),
    [store.items, inheritedMarksOfProgram],
  );

  // ── 派生管线：严格作用域过滤 → 标记/状态筛选 → 搜索 → 排序 ─────────────────────────
  const scoped = useMemo(() => {
    if (inAlbumChain) {
      return effectiveItems.filter((row) => albumProgramIds!.has(row.file_id));
    }
    return filterByLink(effectiveItems, view.linkMode, context);
  }, [effectiveItems, view.linkMode, context, inAlbumChain, albumProgramIds]);
  const filtered = useMemo(() => filterPrograms(scoped, view.filter), [scoped, view.filter]);
  const searched = useMemo(() => searchPrograms(filtered, searchQuery), [filtered, searchQuery]);
  const sorted = useMemo(
    () => sortPrograms(searched, view.sortKey, view.sortDir),
    [searched, view.sortKey, view.sortDir],
  );
  const displayOrder = useMemo(() => sorted.map((row) => row.file_id), [sorted]);

  const columns = useMemo(
    () => Math.max(1, programColumnCount(containerWidth, view.iconSize, GRID_GAP)),
    [containerWidth, view.iconSize],
  );
  const cellWidth = useMemo(() => {
    if (view.view === "adaptive" && containerWidth > 0) {
      const usable = Math.max(view.iconSize, containerWidth - 20 - GRID_GAP * (columns - 1));
      return Math.floor(usable / columns);
    }
    return view.iconSize;
  }, [view.view, containerWidth, columns, view.iconSize]);

  const rowsOfCells = useMemo(() => {
    const chunks: ProgramItem[][] = [];
    for (let i = 0; i < sorted.length; i += columns) {
      chunks.push(sorted.slice(i, i + columns));
    }
    return chunks;
  }, [sorted, columns]);

  const isNarrow = containerWidth > 0 && containerWidth < 520;
  const iconDrawSize = Math.max(32, cellWidth - 16);
  const rowHeights = useMemo(
    () =>
      rowsOfCells.map((cells) =>
        cells.reduce(
          (maxH, row) =>
            Math.max(
              maxH,
              estimateCellHeight(
                row,
                iconDrawSize,
                view.showName,
                store.runningIds.has(row.file_id),
                isNarrow,
              ),
            ),
          iconDrawSize + CELL_VERTICAL_PADDING,
        ),
      ),
    [rowsOfCells, iconDrawSize, view.showName, store.runningIds, isNarrow],
  );
  const virtual = useVariableRowVirtualizer(containerRef, rowHeights, container.version, GRID_GAP);

  // ── 蓝图事件上报 ──────────────────────────────────────────────────────────────
  const dispatchSelectionChange = useCallback(
    (fileId: string, marks: readonly string[]) => {
      if (!app.repoId) return;
      const token = ++selectionTokenRef.current;
      const currentRepo = app.repoId;
      void (async () => {
        let rating: number | undefined;
        let tags: string[] | undefined;
        try {
          const [r, tagResult] = await Promise.all([
            import("../../shared/api").then((m) => m.ratingGet({ repoId: currentRepo, fileId })),
            import("../../shared/api").then((m) => m.tagForFile({ repoId: currentRepo, fileId })),
          ]);
          rating = r ?? undefined;
          tags = [...tagResult.manual, ...tagResult.auto].map((tag) => tag.name);
        } catch {
          // 运行时上下文缺失不阻断选中上报。
        }
        if (token !== selectionTokenRef.current) return;
        app.dispatch({
          trigger: "selection_change",
          target: { mediaType: "program", fileId, marks: [...marks] },
          context: { rating, tags },
        });
      })();
    },
    [app],
  );

  const onSelect = useCallback(
    (fileId: string, event: ProgramSelectModifiers) => {
      const row = sorted.find((r) => r.file_id === fileId) ?? store.items.find((r) => r.file_id === fileId);
      const effectiveMarks = row
        ? effectiveMarksForObject(ownById.get(fileId)?.marks ?? row.marks, inheritedMarksOfProgram(row))
        : [];
      const next = selectProgramIds(app.selectedIds, fileId, displayOrder, anchorRef.current, event);
      anchorRef.current = selectionAnchorAfter(anchorRef.current, fileId, event);
      app.setSelectedIds(next);
      dispatchSelectionChange(fileId, effectiveMarks);
      app.dispatch({
        trigger: "click",
        target: { mediaType: "program", fileId, marks: effectiveMarks },
      });
    },
    [app, sorted, store.items, ownById, inheritedMarksOfProgram, displayOrder, dispatchSelectionChange],
  );

  const onContextMenu = useCallback(
    (fileId: string, x: number, y: number) => {
      if (!app.selectedIds.has(fileId)) {
        app.setSelectedIds(new Set([fileId]));
        anchorRef.current = fileId;
      }
      setRenaming(false);
      setOpenAlbumSub(false);
      setOpenMarkSub(false);
      setMenu({ fileId, x, y });
    },
    [app],
  );

  const onDragStart = useCallback(
    (fileId: string, e: DragEvent<HTMLDivElement>) => {
      if (!app.selectedIds.has(fileId)) {
        app.setSelectedIds(new Set([fileId]));
      }
      const ids = buildProgramDragIds(fileId, app.selectedIds);
      const payload = buildProgramDragPayload(fileId, app.selectedIds);
      setActiveDraggedFiles(ids, "program");
      e.dataTransfer.setData(PROGRAM_DRAG_MIME, payload);
      e.dataTransfer.effectAllowed = "copy";
    },
    [app],
  );

  /**
   * 双击只设置 `selectedFile` 并上报 `double_click`，跳转面板完全由蓝图规则决定。
   */
  const onOpen = useCallback(
    (fileId: string) => {
      const row = store.items.find((r) => r.file_id === fileId);
      const effectiveMarks = row
        ? effectiveMarksForObject(row.marks, inheritedMarksOfProgram(row))
        : [];
      app.setSelectedFile({
        id: fileId,
        source_id: row?.source_id ?? "",
        relative_path: row?.dir_relative_path ?? "",
        media_type: "program",
        marks: effectiveMarks,
        size: row?.size ?? 0,
        mtime: "",
        width: null,
        height: null,
      });
      app.dispatch({
        trigger: "double_click",
        target: { mediaType: "program", fileId, marks: effectiveMarks },
      });
    },
    [app, store.items, inheritedMarksOfProgram],
  );

  const onKeyNav = useCallback(
    (fileId: string, key: ProgramFocusKey) => {
      const target = stepProgramFocus(displayOrder, fileId, key);
      if (!target) return;
      anchorRef.current = target;
      const next = new Set([target]);
      app.setSelectedIds(next);
      const row = store.items.find((r) => r.file_id === target);
      const effectiveMarks = row
        ? effectiveMarksForObject(row.marks, inheritedMarksOfProgram(row))
        : [];
      dispatchSelectionChange(target, effectiveMarks);
      const el = containerRef.current?.querySelector<HTMLElement>(
        `[data-program-id="${CSS.escape(target)}"]`,
      );
      el?.focus();
    },
    [app, displayOrder, store.items, inheritedMarksOfProgram, dispatchSelectionChange],
  );

  // ── 右键菜单动作 ──────────────────────────────────────────────────────────────
  const refreshOneIcon = useCallback((fileId: string) => {
    setRefreshSeed((prev) => ({ ...prev, [fileId]: (prev[fileId] ?? 0) + 1 }));
    setMenu(null);
  }, []);

  const refreshIcons = useCallback(
    (fileIds: readonly string[]) => {
      if (fileIds.length === 1) {
        refreshOneIcon(fileIds[0]);
        return;
      }
      setRefreshSeed((prev) => {
        const next = { ...prev };
        for (const id of fileIds) {
          next[id] = (next[id] ?? 0) + 1;
        }
        return next;
      });
      setMenu(null);
    },
    [refreshOneIcon],
  );

  const launchProgramItem = useCallback(
    async (fileId: string) => {
      if (!repoId || busy) return;
      setMenu(null);
      setBusy(true);
      setActionError(null);
      try {
        const outcome = await programLaunch({ repoId, fileId, launchIndex: 0 });
        if (outcome.run) {
          markProgramRunning(fileId, true);
        } else {
          // 未设置主 exe：选中并上报双击，交由蓝图打开档案引导配置
          onOpen(fileId);
        }
      } catch (e) {
        setActionError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [repoId, busy, onOpen],
  );

  const toggleMark = useCallback(
    async (rows: readonly ProgramItem[], markId: string, nextOn: boolean) => {
      if (!repoId || busy || rows.length === 0) return;
      try {
        await fileSetMarks({
          repoId,
          fileIds: rows.map((r) => r.file_id),
          add: nextOn ? [markId] : [],
          remove: nextOn ? [] : [markId],
        });
        for (const row of rows) {
          const own = ownById.get(row.file_id)?.marks ?? row.marks;
          const nextMarks = nextOn
            ? own.includes(markId)
              ? own
              : [...own, markId]
            : own.filter((m) => m !== markId);
          patchProgramItem(row.file_id, { marks: nextMarks });
        }
      } catch (e) {
        setActionError(e instanceof Error ? e.message : String(e));
      }
    },
    [repoId, busy, ownById],
  );

  const revealProgram = useCallback(
    async (fileId: string) => {
      if (!repoId) return;
      setMenu(null);
      try {
        await programReveal(repoId, fileId);
      } catch (e) {
        setActionError(e instanceof Error ? e.message : String(e));
      }
    },
    [repoId],
  );

  const promoteParent = useCallback(
    async (fileId: string) => {
      if (!repoId || busy) return;
      setMenu(null);
      setBusy(true);
      setActionError(null);
      try {
        await programPromoteParent(repoId, fileId);
        app.refresh();
      } catch (e) {
        setActionError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [repoId, busy, app],
  );

  const unregister = useCallback(
    async (fileIds: readonly string[], ignore: boolean) => {
      if (!repoId || busy || fileIds.length === 0) return;
      setMenu(null);
      const confirmMsg =
        fileIds.length > 1
          ? t("program.unregister.confirmMany", { count: fileIds.length })
          : t("program.unregister.confirm");
      if (!ignore && !window.confirm(confirmMsg)) return;
      setBusy(true);
      setActionError(null);
      try {
        for (const fileId of fileIds) {
          await programUnregister(repoId, fileId, ignore);
          removeProgramItem(fileId);
        }
        if (app.selectedFile && fileIds.includes(app.selectedFile.id)) {
          app.setSelectedFile(null);
        }
        app.setSelectedIds(new Set());
        app.refresh();
      } catch (e) {
        setActionError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [repoId, busy, t, app],
  );

  const closeMenu = useCallback(() => {
    setMenu(null);
    setRenaming(false);
    setOpenAlbumSub(false);
    setOpenMarkSub(false);
  }, []);

  const addProgramsToAlbum = useCallback(
    async (album: AlbumItem, fileId: string) => {
      if (!repoId || busy) return;
      const fileIds = buildProgramDragIds(fileId, app.selectedIds);
      closeMenu();
      setBusy(true);
      setActionError(null);
      try {
        const res = await albumAddMember({ repoId, albumId: album.id, fileIds });
        app.status(t("program.menu.addedToAlbum", { name: album.name, count: res.added }), "ok");
        app.refresh();
      } catch (e) {
        setActionError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [repoId, busy, app, closeMenu, t],
  );

  const renderAlbumMenuNodes = (nodes: AlbumNode[], depth: number, fileId: string): JSX.Element[] =>
    nodes.flatMap((node) => {
      const compatible = containsMedia(effectiveMediaType(node.id, albumById), "program");
      const item = (
        <button
          key={node.id}
          type="button"
          className="menu-item"
          style={depth > 0 ? { paddingLeft: 12 + depth * 12 } : undefined}
          disabled={busy || !compatible}
          title={compatible ? node.name : t("program.menu.albumIncompatible")}
          onClick={() => void addProgramsToAlbum(node, fileId)}
        >
          {node.name}
        </button>
      );
      return [item, ...renderAlbumMenuNodes(node.children, depth + 1, fileId)];
    });

  const menuRef = useRef<HTMLDivElement>(null);
  useDismissableLayer({
    active: menu !== null,
    ownRef: menuRef,
    onDismiss: closeMenu,
  });
  const menuRow = menu ? store.items.find((r) => r.file_id === menu.fileId) ?? null : null;
  const selectedMenuRows = useMemo(() => {
    if (!menuRow) return [];
    const rows = sorted.filter((r) => app.selectedIds.has(r.file_id));
    if (rows.some((r) => r.file_id === menuRow.file_id)) return rows;
    return [menuRow];
  }, [menuRow, sorted, app.selectedIds]);
  const menuSelectedCount = selectedMenuRows.length;
  const menuSelectedIds = useMemo(
    () => selectedMenuRows.map((r) => r.file_id),
    [selectedMenuRows],
  );
  const { menuOwnMarks, menuPartialMarks, menuInheritedMarks } = useMemo(() => {
    if (selectedMenuRows.length === 0) {
      return {
        menuOwnMarks: [] as string[],
        menuPartialMarks: [] as string[],
        menuInheritedMarks: [] as string[],
      };
    }
    const rawTargets = selectedMenuRows.map((r) => ownById.get(r.file_id) ?? r);
    const counts = new Map<string, number>();
    for (const row of rawTargets) {
      for (const m of row.marks) {
        counts.set(m, (counts.get(m) ?? 0) + 1);
      }
    }
    const own: string[] = [];
    const partial: string[] = [];
    for (const [m, count] of counts) {
      if (count === rawTargets.length) own.push(m);
      else partial.push(m);
    }
    const inherited = commonInheritedMarks(rawTargets.map((r) => inheritedMarksOfProgram(r)));
    return { menuOwnMarks: own, menuPartialMarks: partial, menuInheritedMarks: inherited };
  }, [selectedMenuRows, ownById, inheritedMarksOfProgram]);

  const submitRename = useCallback(async () => {
    if (!repoId || !menuRow || busy) return;
    setBusy(true);
    setActionError(null);
    try {
      const next = await programUpdate(repoId, menuRow.file_id, {
        displayName: renameValue.trim(),
      });
      patchProgramItem(menuRow.file_id, { name: next.item.name });
      closeMenu();
      app.status(t("program.menu.renamed", { name: next.item.name }), "ok");
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [repoId, menuRow, busy, renameValue, closeMenu, app, t]);

  // ── 外部资源管理器拖入 .exe 导入 ─────────────────────────────────────────────
  const handleExternalDragEnter = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setExternalDragOver(true);
  }, []);

  const handleExternalDragOver = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (!externalDragOver) setExternalDragOver(true);
  }, [externalDragOver]);

  const handleExternalDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (!isExternalFileDrag(e)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setExternalDragOver(false);
    }
  }, []);

  const handleExternalDrop = useCallback(
    async (e: DragEvent<HTMLDivElement>) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      e.stopPropagation();
      dragDepthRef.current = 0;
      setExternalDragOver(false);
      if (!repoId || busy) return;

      const files = Array.from(e.dataTransfer.files ?? []);
      if (files.length === 0) return;

      setBusy(true);
      setActionError(null);
      try {
        const resolvedPaths = await resolveDroppedFilePaths(files);
        const exePaths = resolvedPaths.filter((p) => p.toLowerCase().endsWith(".exe"));
        if (exePaths.length === 0) {
          setActionError(t("program.drop.onlyExe"));
          return;
        }
        const res = await programImportExe(repoId, exePaths);
        if (res.imported.length > 0) {
          app.refresh();
          const first = res.imported[0];
          const hiddenByLink = res.imported.some(
            (item) =>
              !matchesProgramLink(
                { source_id: item.sourceId, dir_relative_path: item.dirRelativePath },
                view.linkMode,
                context,
              ),
          );
          if (hiddenByLink) {
            view.setLinkMode("off");
          }
          if (view.filter !== "all") {
            view.setFilter("all");
          }
          if (searchQuery.trim().length > 0) {
            setSearchQuery("");
          }
          app.setSelectedIds(new Set(res.imported.map((item) => item.fileId)));
          if (res.imported.length === 1) {
            if (!first.created) {
              app.status(t("program.drop.alreadyExists", { name: first.programName }));
            } else if (first.sourceMounted) {
              app.status(t("program.drop.importedWithSource", { name: first.programName }));
            } else {
              app.status(t("program.drop.imported", { name: first.programName }));
            }
          } else {
            app.status(t("program.drop.importedMany", { count: res.imported.length }));
          }
        } else if (res.skipped.length > 0) {
          setActionError(res.skipped.map((s) => s.reason).join("；"));
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg === "NO_WEBVIEW2_DROP_BRIDGE") {
          setActionError(t("program.drop.unavailable"));
        } else {
          setActionError(t("program.drop.failed", { err: msg }));
        }
      } finally {
        setBusy(false);
      }
    },
    [repoId, busy, t, app, view, context, searchQuery],
  );

  const cellSelect = useStableCallback(onSelect);
  const cellOpen = useStableCallback(onOpen);
  const cellContextMenu = useStableCallback(onContextMenu);
  const cellDragStart = useStableCallback(onDragStart);
  const cellKeyNav = useStableCallback(onKeyNav);

  const displayError = actionError ?? store.error;

  return (
    <div
      className="panel pp-panel"
      onDragEnter={handleExternalDragEnter}
      onDragOver={handleExternalDragOver}
      onDragLeave={handleExternalDragLeave}
      onDragEnd={() => setActiveDraggedFiles(null)}
      onDrop={(e) => void handleExternalDrop(e)}
    >
      <ProgramToolbar
        count={sorted.length}
        totalCount={store.items.length}
        view={view.view}
        iconSize={view.iconSize}
        sortKey={view.sortKey}
        sortDir={view.sortDir}
        linkMode={view.linkMode}
        filter={view.filter}
        context={context}
        searchQuery={searchQuery}
        busy={busy}
        onView={view.setView}
        onIconSize={view.setIconSize}
        onSort={view.setSort}
        onLinkMode={view.setLinkMode}
        onFilter={view.setFilter}
        onSearch={setSearchQuery}
        onOpenIgnored={() => setIgnoredOpen(true)}
      />
      {displayError && (
        <div className="pp-error">
          <span>{displayError}</span>
          {actionError && (
            <button
              type="button"
              className="pp-error-close"
              onClick={() => setActionError(null)}
              aria-label="Close"
            >
              ✕
            </button>
          )}
        </div>
      )}
      {foreground && (
        <div
          className={`pp-grid-scroll${isNarrow ? " narrow" : ""}`}
          ref={container.ref}
        >
          {store.loading && store.items.length === 0 ? (
            <div className="pp-empty">{t("program.preview.loading")}</div>
          ) : store.items.length === 0 && store.complete ? (
            <div className="pp-empty">
              <div>{t("program.preview.empty")}</div>
              <div className="pp-empty-hint">{t("program.drop.emptyHint")}</div>
            </div>
          ) : sorted.length === 0 ? (
            <div className="pp-empty">{t("program.preview.filteredEmpty")}</div>
          ) : (
            <div
              className="pp-virtual-canvas"
              style={{ height: virtual.totalSize, position: "relative" }}
            >
              {virtual.rows.map((vRow) => {
                const cells = rowsOfCells[vRow.index] ?? [];
                return (
                  <div
                    key={vRow.index}
                    className="pp-virtual-row"
                    style={{
                      position: "absolute",
                      top: 0,
                      transform: `translateY(${vRow.start}px)`,
                      left: 0,
                      right: 0,
                      gap: GRID_GAP,
                    }}
                  >
                    {cells.map((row) => (
                      <ProgramCell
                        key={row.file_id}
                        repoId={repoId ?? ""}
                        fileId={row.file_id}
                        name={row.name}
                        version={row.version}
                        iconSize={cellWidth}
                        showName={view.showName}
                        iconStatus={row.icon_status}
                        marks={row.marks}
                        running={store.runningIds.has(row.file_id)}
                        launchCount={row.launch_count}
                        totalRunSeconds={row.total_run_seconds}
                        selected={app.selectedIds.has(row.file_id)}
                        refreshSeed={refreshSeed[row.file_id] ?? 0}
                        t={t}
                        onSelect={cellSelect}
                        onOpen={cellOpen}
                        onContextMenu={cellContextMenu}
                        onDragStart={cellDragStart}
                        onKeyNav={cellKeyNav}
                      />
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <ProgramIgnoredDrawer
        open={ignoredOpen}
        repoId={repoId}
        onClose={() => setIgnoredOpen(false)}
      />

      {externalDragOver && (
        <div className="pp-drop-overlay" aria-hidden="true">
          <div className="pp-drop-card">
            <div className="pp-drop-title">{t("program.drop.title")}</div>
            <div className="pp-drop-hint">{t("program.drop.hint")}</div>
          </div>
        </div>
      )}

      {menu && menuRow && (
        <div ref={menuRef}>
          <ContextMenu x={menu.x} y={menu.y}>
            {renaming ? (
              <div className="menu-item-row">
                <input
                  className="menu-input"
                  value={renameValue}
                  autoFocus
                  disabled={busy}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void submitRename();
                    } else if (e.key === "Escape") {
                      closeMenu();
                    }
                  }}
                />
                <button
                  type="button"
                  className="menu-item small"
                  disabled={busy}
                  onClick={() => void submitRename()}
                >
                  ✓
                </button>
              </div>
            ) : (
              <>
                {menuSelectedCount > 1 && (
                  <>
                    <div className="menu-label dim">
                      {t("common.selectedItems", { count: menuSelectedCount })}
                    </div>
                    <div className="menu-sep" />
                  </>
                )}
                {menuSelectedCount === 1 && (
                  <>
                    <button type="button" className="menu-item" onClick={() => void launchProgramItem(menuRow.file_id)}>
                      {t("program.menu.launch")}
                    </button>
                    <button
                      type="button"
                      className="menu-item"
                      onClick={() => {
                        closeMenu();
                        onOpen(menuRow.file_id);
                      }}
                    >
                      {t("program.menu.openDetail")}
                    </button>
                    <button
                      type="button"
                      className="menu-item"
                      onClick={() => {
                        setRenaming(true);
                        setRenameValue(menuRow.name);
                      }}
                    >
                      {t("common.rename")}
                    </button>
                    <div className="menu-sep" />
                  </>
                )}
                <button
                  type="button"
                  className="menu-item has-sub"
                  onClick={() => setOpenAlbumSub((v) => !v)}
                >
                  {t("program.menu.addToAlbum")} <span className="sub-arrow">{openAlbumSub ? "▾" : "▸"}</span>
                </button>
                {openAlbumSub && (
                  <div className="menu-sub">
                    {albumTree.length === 0 ? (
                      <div className="menu-item" style={{ opacity: 0.6, cursor: "default" }}>
                        {t("program.menu.noAlbum")}
                      </div>
                    ) : (
                      renderAlbumMenuNodes(albumTree, 0, menuRow.file_id)
                    )}
                  </div>
                )}
                <div className="menu-sep" />
                <button
                  type="button"
                  className="menu-item has-sub"
                  onClick={() => setOpenMarkSub((v) => !v)}
                >
                  {t("mark.add")} <span className="sub-arrow">{openMarkSub ? "▾" : "▸"}</span>
                </button>
                {openMarkSub && (
                  <div className="menu-sub">
                    <ObjectMarkMenuTree
                      ownMarks={menuOwnMarks}
                      partialMarks={menuPartialMarks}
                      inheritedMarks={menuInheritedMarks}
                      extraMarks={allRegisteredMarks}
                      marks={panelMarks}
                      onPersistMarks={persistPanelMarks}
                      onToggleObjectMark={(token, nextOn) =>
                        void toggleMark(selectedMenuRows, token, nextOn)
                      }
                      onClose={closeMenu}
                    />
                  </div>
                )}
                <div className="menu-sep" />
                <button type="button" className="menu-item" onClick={() => refreshIcons(menuSelectedIds)}>
                  {t("program.menu.refreshIcon")}
                </button>
                {menuSelectedCount === 1 && (
                  <button type="button" className="menu-item" onClick={() => void revealProgram(menuRow.file_id)}>
                    {t("program.menu.revealInExplorer")}
                  </button>
                )}
                {menuSelectedCount === 1 && menuRow.dir_relative_path.includes("/") && (
                  <button type="button" className="menu-item" onClick={() => void promoteParent(menuRow.file_id)}>
                    {t("program.menu.promoteParent")}
                  </button>
                )}
                <div className="menu-sep" />
                <button
                  type="button"
                  className="menu-item danger"
                  onClick={() => void unregister(menuSelectedIds, false)}
                >
                  {menuSelectedCount > 1
                    ? t("program.menu.unregisterCount", { count: menuSelectedCount })
                    : t("program.menu.unregister")}
                </button>
                <button
                  type="button"
                  className="menu-item danger"
                  onClick={() => void unregister(menuSelectedIds, true)}
                >
                  {menuSelectedCount > 1
                    ? t("program.menu.unregisterIgnoreCount", { count: menuSelectedCount })
                    : t("program.menu.unregisterIgnore")}
                </button>
              </>
            )}
          </ContextMenu>
        </div>
      )}
    </div>
  );
}
