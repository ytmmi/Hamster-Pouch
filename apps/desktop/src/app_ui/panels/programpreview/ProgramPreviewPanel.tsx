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
import type { PanelRenderCtx } from "../../core/panelRegistry";
import { markProgramRunning, patchProgramItem, removeProgramItem, useProgramStore } from "../../core/programStore";

import {
  fileSetMarks,
  programLaunch,
  programPromoteParent,
  programReveal,
  programUnregister,
} from "../../shared/api";
import { ContextMenu } from "../../menu/ContextMenu";
import { useDismissableLayer } from "../../menu/useDismissableLayer";
import { useVariableRowVirtualizer } from "../mediaPreviewVirtualRows";
import { ProgramCell } from "./ProgramCell";
import { ProgramToolbar } from "./programToolbar";
import { ProgramIgnoredDrawer } from "./programIgnoredModal";
import { buildProgramDragPayload, PROGRAM_DRAG_MIME } from "./programDrag";
import {
  programColumnCount,
  filterPrograms,
  searchPrograms,
  sortPrograms,
} from "./programView";
import { useProgramViewState } from "./programSession";
import { filterByLink, type ProgramBadgeContext } from "./programLink";
import {
  selectProgramIds,
  selectionAnchorAfter,
  stepProgramFocus,
  type ProgramFocusKey,
  type ProgramSelectModifiers,
} from "./programSelection";
import type { ProgramItem } from "../../shared/types";

const GRID_GAP = 10;
const CELL_NAME_EXTRA = 48;
const CELL_COMPACT_EXTRA = 14;

export function ProgramPreviewPanel({ api }: { api: PanelRenderCtx["api"] }): JSX.Element {
  const app = useApp();
  const { t } = app;
  const repoId = app.repoId;
  const view = useProgramViewState(api);
  const store = useProgramStore(repoId, app.refreshKey);

  const [searchQuery, setSearchQuery] = useState("");
  const [ignoredOpen, setIgnoredOpen] = useState(false);
  const [refreshSeed, setRefreshSeed] = useState<Readonly<Record<string, number>>>({});
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ fileId: string; x: number; y: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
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
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      setContainerWidth(entries[0]?.contentRect.width ?? 0);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // ── 派生管线：严格作用域过滤 → 标记/状态筛选 → 搜索 → 排序 ─────────────────────────
  const scoped = useMemo(
    () => filterByLink(store.items, view.linkMode, context),
    [store.items, view.linkMode, context],
  );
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

  const estimatedRowHeight =
    cellWidth + (view.showName ? CELL_NAME_EXTRA : CELL_COMPACT_EXTRA);
  const rowHeights = useMemo(
    () => rowsOfCells.map(() => estimatedRowHeight),
    [rowsOfCells, estimatedRowHeight],
  );
  const virtual = useVariableRowVirtualizer(containerRef, rowHeights, 0, GRID_GAP);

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
      const row = store.items.find((r) => r.file_id === fileId);
      const marks = row?.marks ?? [];
      const next = selectProgramIds(app.selectedIds, fileId, displayOrder, anchorRef.current, event);
      anchorRef.current = selectionAnchorAfter(anchorRef.current, fileId, event);
      app.setSelectedIds(next);
      dispatchSelectionChange(fileId, marks);
      app.dispatch({
        trigger: "click",
        target: { mediaType: "program", fileId, marks: [...marks] },
      });
    },
    [app, store.items, displayOrder, dispatchSelectionChange],
  );

  const onContextMenu = useCallback((fileId: string, x: number, y: number) => {
    setMenu({ fileId, x, y });
  }, []);

  const onDragStart = useCallback(
    (fileId: string, e: DragEvent<HTMLDivElement>) => {
      if (!app.selectedIds.has(fileId)) {
        app.setSelectedIds(new Set([fileId]));
      }
      const payload = buildProgramDragPayload(fileId, app.selectedIds);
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
      app.setSelectedFile({
        id: fileId,
        source_id: row?.source_id ?? "",
        relative_path: row?.dir_relative_path ?? "",
        media_type: "program",
        marks: [...(row?.marks ?? [])],
        size: row?.size ?? 0,
        mtime: "",
        width: null,
        height: null,
      });
      app.dispatch({
        trigger: "double_click",
        target: { mediaType: "program", fileId, marks: [...(row?.marks ?? [])] },
      });
    },
    [app, store.items],
  );

  const onKeyNav = useCallback(
    (fileId: string, key: ProgramFocusKey) => {
      const target = stepProgramFocus(displayOrder, fileId, key);
      if (!target) return;
      anchorRef.current = target;
      const next = new Set([target]);
      app.setSelectedIds(next);
      const row = store.items.find((r) => r.file_id === target);
      dispatchSelectionChange(target, row?.marks ?? []);
      const el = containerRef.current?.querySelector<HTMLElement>(
        `[data-program-id="${CSS.escape(target)}"]`,
      );
      el?.focus();
    },
    [app, displayOrder, store.items, dispatchSelectionChange],
  );

  // ── 右键菜单动作 ──────────────────────────────────────────────────────────────
  const refreshOneIcon = useCallback((fileId: string) => {
    setRefreshSeed((prev) => ({ ...prev, [fileId]: (prev[fileId] ?? 0) + 1 }));
    setMenu(null);
  }, []);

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
    async (row: ProgramItem, markId: "game" | "tool") => {
      if (!repoId || busy) return;
      setMenu(null);
      const has = row.marks.includes(markId);
      const nextMarks = has
        ? row.marks.filter((m) => m !== markId)
        : [...row.marks, markId];
      try {
        await fileSetMarks({
          repoId,
          fileIds: [row.file_id],
          add: has ? [] : [markId],
          remove: has ? [markId] : [],
        });
        patchProgramItem(row.file_id, { marks: nextMarks });
      } catch (e) {
        setActionError(e instanceof Error ? e.message : String(e));
      }
    },
    [repoId, busy],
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
    async (fileId: string, ignore: boolean) => {
      if (!repoId || busy) return;
      setMenu(null);
      if (!ignore && !window.confirm(t("program.unregister.confirm"))) return;
      setBusy(true);
      setActionError(null);
      try {
        await programUnregister(repoId, fileId, ignore);
        removeProgramItem(fileId);
        if (app.selectedFile?.id === fileId) {
          app.setSelectedFile(null);
        }
        app.refresh();
      } catch (e) {
        setActionError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [repoId, busy, t, app],
  );

  const menuRef = useRef<HTMLDivElement>(null);
  useDismissableLayer({
    active: menu !== null,
    ownRef: menuRef,
    onDismiss: () => setMenu(null),
  });
  const menuRow = menu ? store.items.find((r) => r.file_id === menu.fileId) ?? null : null;

  const isNarrow = containerWidth > 0 && containerWidth < 560;
  const displayError = actionError ?? store.error;

  return (
    <div className="panel pp-panel">
      <ProgramToolbar
        count={sorted.length}
        totalCount={store.items.length}
        view={view.view}
        sortKey={view.sortKey}
        sortDir={view.sortDir}
        linkMode={view.linkMode}
        filter={view.filter}
        context={context}
        searchQuery={searchQuery}
        busy={busy}
        onView={view.setView}
        onSort={view.setSort}
        onLinkMode={view.setLinkMode}
        onFilter={view.setFilter}
        onSearch={setSearchQuery}
        onOpenIgnored={() => setIgnoredOpen(true)}
      />
      {displayError && <div className="pp-error">{displayError}</div>}
      <div
        className={`pp-grid-scroll${isNarrow ? " narrow" : ""}`}
        ref={containerRef}
      >
        {store.loading && store.items.length === 0 ? (
          <div className="pp-empty">{t("program.preview.loading")}</div>
        ) : store.items.length === 0 && store.complete ? (
          <div className="pp-empty">{t("program.preview.empty")}</div>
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
                    top: vRow.start,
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
                      onSelect={onSelect}
                      onOpen={onOpen}
                      onContextMenu={onContextMenu}
                      onDragStart={onDragStart}
                      onKeyNav={onKeyNav}
                    />
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ProgramIgnoredDrawer
        open={ignoredOpen}
        repoId={repoId}
        onClose={() => setIgnoredOpen(false)}
      />

      {menu && menuRow && (
        <div ref={menuRef}>
          <ContextMenu x={menu.x} y={menu.y}>
          <button type="button" className="menu-item" onClick={() => void launchProgramItem(menuRow.file_id)}>
            {t("program.menu.launch")}
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              setMenu(null);
              onOpen(menuRow.file_id);
            }}
          >
            {t("program.menu.openDetail")}
          </button>
          <div className="menu-sep" />
          <button type="button" className="menu-item" onClick={() => void toggleMark(menuRow, "game")}>
            {menuRow.marks.includes("game") ? "✓ " : ""}{t("program.filter.game")}
          </button>
          <button type="button" className="menu-item" onClick={() => void toggleMark(menuRow, "tool")}>
            {menuRow.marks.includes("tool") ? "✓ " : ""}{t("program.filter.tool")}
          </button>
          <div className="menu-sep" />
          <button type="button" className="menu-item" onClick={() => refreshOneIcon(menuRow.file_id)}>
            {t("program.menu.refreshIcon")}
          </button>
          <button type="button" className="menu-item" onClick={() => void revealProgram(menuRow.file_id)}>
            {t("program.menu.revealInExplorer")}
          </button>
          {menuRow.dir_relative_path.includes("/") && (
            <button type="button" className="menu-item" onClick={() => void promoteParent(menuRow.file_id)}>
              {t("program.menu.promoteParent")}
            </button>
          )}
          <div className="menu-sep" />
          <button
            type="button"
            className="menu-item danger"
            onClick={() => void unregister(menuRow.file_id, false)}
          >
            {t("program.menu.unregister")}
          </button>
          <button
            type="button"
            className="menu-item danger"
            onClick={() => void unregister(menuRow.file_id, true)}
          >
            {t("program.menu.unregisterIgnore")}
          </button>
        </ContextMenu>
        </div>
      )}
    </div>
  );
}
