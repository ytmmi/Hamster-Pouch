/**
 * 程序预览面板（`programpreview`，D262 / 规划 §7；阶段 2 优化见 §15.3 / §15.4）。
 *
 * 磁贴式**总览**：一个程序文件夹 = 一个条目。取数走 `program.list`（只查
 * `media_type = 'program'` 的行），因此**永远看不到程序目录内部的文件**——
 * 那是扫描器剪枝的结果（`filter_entry` + 已登记的程序根），不是面板的过滤。
 *
 * ## 边界（裁决 8）
 *
 * **不提供删除与重命名**。程序行是目录：删除 = 把整个游戏目录移进回收站、
 * 重命名 = 改一个 GB 级目录的名字——那是资源管理器的活。菜单里给
 * 「在资源管理器中打开」，用户自己去操作磁盘。后端那六条命令也会拒绝程序行
 * （不靠"面板不给按钮"保证）。
 *
 * ## 「添加程序」是主入口（裁决 3）
 *
 * 半自动：后端给候选（只有引擎指纹 / 非黑名单 exe 的目录），用户勾选并确认才落库。
 * 源面板右键「登记为程序」只是快捷入口。候选抽屉已拆到 `programCandidates.tsx`。
 *
 * ## 阶段 2 的七项（D266 / 规划 §15.3）
 *
 * | # | 项 | 落点 |
 * | --- | --- | --- |
 * | P1 | 跟随源（命中项置顶 + 分节标题） | `programLink.partitionByLink` + 本文件的 `linked` |
 * | P2 | 随全局刷新重读 | `reload` 依赖含 `app.refreshKey` |
 * | P3 | 运行态联动（只换一行） | 订阅 `program.launched` / `program.exited` |
 * | P4 | 刷新图标只刷受影响的格子 | `refreshSeed: Record<fileId, number>` |
 * | P5 | 磁贴信息密度（标记点 / 运行中 / 统计小字） | `ProgramCell` |
 * | P6 | 工具条（跟随源 / 只显示 / 排序含 size） | `programToolbar.tsx` |
 * | P7 | 候选抽屉拆出（687 行面板降压） | `programCandidates.tsx` |
 *
 * ## §15.4：向蓝图上报三处
 *
 * `hasClass = true` 已落库（`panels.ts`），但此前**一条事件都不发**——蓝图里
 * 在程序预览下画的「类目 ⊃ 对象 ⊃ 标记 → 事件 → 状态」这条链**永远求值不到**。
 * 现在补 `click` / `double_click` / `selection_change`，逐项对齐
 * `mediaPreviewSelection.ts` 的口径（含 `marks`，否则经标记节点的链恒不命中）。
 *
 * **单击不再顺带写 `app.selectedFile`**：那是「程序档案」的载入开关，
 * 拖一下就把档案换掉是用户没要的副作用（旧版 `onDragStart` 的注释已写明）。
 * 双击才写（那是用户明确要"打开这个程序"）。
 *
 * ## P0 不做虚拟化（规划 §7.3 已如实登记）
 *
 * `F:\YX` 里程序是 90+ 个量级（图书预览同样的量级就没上虚拟化）。一旦单源程序数
 * 上千，再按自适应按行虚拟化补——那条路在媒体预览已经跑通，不必重新设计。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type JSX } from "react";

import { useApp } from "../../core/AppContext";
import type { PanelRenderCtx } from "../../core/panelRegistry";

import { programReveal, programRegister, programUnregister, programRunStats } from "../../shared/api";
import { ContextMenu } from "../../menu/ContextMenu";
import { useDismissableLayer } from "../../menu/useDismissableLayer";
import type { ProgramRowItem } from "./programTypes";
import { useProgramViewState } from "./programSession";
import { ProgramCell } from "./ProgramCell";
import { loadAllPrograms } from "./programData";
import { ProgramToolbar } from "./programToolbar";
import { ProgramCandidateDrawer, useCandidateProbe } from "./programCandidates";
import { buildProgramDragPayload, PROGRAM_DRAG_MIME } from "./programDrag";
import {
  programColumnCount,
  filterPrograms,
  sortPrograms,
  selectedCandidates,
  suggestedExe,
} from "./programView";
import { partitionByLink, type ProgramBadgeContext } from "./programLink";
import {
  selectProgramIds,
  selectionAnchorAfter,
  stepProgramFocus,
  type ProgramFocusKey,
  type ProgramSelectModifiers,
} from "./programSelection";

/** 程序清单的一次读取（含"是否翻完"，用于空态文案的诚实性）。 */
interface ProgramRows {
  items: readonly ProgramRowItem[];
  complete: boolean;
}

export function ProgramPreviewPanel({ api }: { api: PanelRenderCtx["api"] }): JSX.Element {
  const app = useApp();
  const { t } = app;
  const repoId = app.repoId;
  const view = useProgramViewState(api);

  const [rows, setRows] = useState<ProgramRows>({ items: [], complete: false });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * **按格子**的图标刷新种子（P4）：`fileId → 递增计数`。
   *
   * 旧实现是**全局** token（一个 `number`），右键「刷新图标」会让**所有**格子
   * 重新取一次图标——那是几十上百次多余的 IPC 与解码。现在只让被刷的那一格变。
   */
  const [refreshSeed, setRefreshSeed] = useState<Readonly<Record<string, number>>>({});
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<{ fileId: string; x: number; y: number } | null>(null);
  /** 正在运行的程序（`fileId → true`）：磁贴上挂一个指示点（P3）。 */
  const [running, setRunning] = useState<ReadonlySet<string>>(new Set());
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const drawer = useCandidateProbe();

  /** Shift 范围选择的锚点（上一次点击项，随面板实例保存）。 */
  const anchorRef = useRef<string | null>(null);
  /** `selection_change` 异步取 context 的过期令牌：只让最后一次选中上报生效。 */
  const selectionTokenRef = useRef(0);

  /**
   * 当前上下文（P1）：源面板选中的源与目录 + 已登记程序根。
   *
   * `roots` 目前由**本面板自己的清单**推出来（`program.list` 就是已登记的那些，
   * `media_type = 'program'` 是唯一真值）——规划 §15.12 裁决 1 的连带项本来计划
   * 加一条 `source.programRoots` 命令，但那条命令的**全部数据**这里已经有一份，
   * 再发一次只会引入第二个真值源（`sourceMenu.ts` 头注释写死的纪律）。
   * 阶段 4 给源树接线时，若那时确实拿不到清单，再补那条命令。
   */
  const context = useMemo<ProgramBadgeContext>(
    () => ({
      sourceId: app.sourceId,
      dirPath: app.dirPath,
      roots: rows.items.map((row) => ({
        sourceId: row.source_id,
        relativePath: row.dir_relative_path,
      })),
    }),
    [app.sourceId, app.dirPath, rows.items],
  );

  // ── P2：取数依赖含 `refreshKey` ────────────────────────────────────────────
  //
  // 源面板登记 / 取消登记 / 按需扫描后都调了 `app.refresh()`（递增 `refreshKey`），
  // 而程序预览此前**不读**它——别的面板登记完，这里要等重开面板才见。
  // 与 `mediaPreviewData.ts` 的 `[repoId, albumId, sourceId, dirPath, refreshKey]` 同款。
  const refreshKey = app.refreshKey;
  const reload = useCallback(async () => {
    if (!repoId) {
      setRows({ items: [], complete: false });
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const all = await loadAllPrograms(repoId);
      setRows({ items: all, complete: all.complete });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [repoId]);

  useEffect(() => {
    void reload();
    // `refreshKey` 进依赖：跨面板登记 / 取消登记后要跟着重读（P2）。
    // eslint 不会报它"未使用"——它在依赖里就是用途。
  }, [reload, refreshKey]);

  // ── 容器宽度（自适应列数用）：ResizeObserver 而不是读一次 —— 面板会被拖动改宽 ──
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      setContainerWidth(entries[0]?.contentRect.width ?? 0);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // ── P3：运行态联动 ────────────────────────────────────────────────────────
  //
  // 面板级订阅（此前只有档案面板订阅）。`exited` 之后**只替换这一行**的统计，
  // 不整表重载——重载会让正在滚动的网格跳回顶部。
  useEffect(() => {
    if (!repoId) return;
    let disposed = false;
    const unlisten: Array<() => void> = [];
    void (async () => {
      const { listenHp } = await import("../../shared/events");
      const onLaunched = await listenHp<{ fileId: string }>("program.launched", (event) => {
        if (disposed) return;
        const id = event.payload.fileId;
        setRunning((prev) => {
          const next = new Set(prev);
          next.add(id);
          return next;
        });
      });
      const onExited = await listenHp<{ fileId: string }>("program.exited", (event) => {
        if (disposed) return;
        const id = event.payload.fileId;
        setRunning((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        // 只换这一行：重新取它的统计快照，别的行原地不动。
        void (async () => {
          try {
            const stats = await programRunStats(repoId, id);
            if (disposed) return;
            setRows((prev) => ({
              ...prev,
              items: prev.items.map((row) =>
                row.file_id === id
                  ? {
                      ...row,
                      launch_count: stats.launchCount,
                      total_run_seconds: stats.totalRunSeconds,
                      last_launched_at: stats.lastLaunchedAt,
                    }
                  : row,
              ),
            }));
          } catch {
            /* 统计刷新失败不是面板错误：下次刷新会补上，不打断用户。 */
          }
        })();
      });
      if (disposed) {
        onLaunched();
        onExited();
      } else {
        unlisten.push(onLaunched, onExited);
      }
    })();
    return () => {
      disposed = true;
      for (const off of unlisten) off();
    };
  }, [repoId]);

  // ── 派生：筛选 → 排序 → 跟随源置顶 ─────────────────────────────────────────
  const filtered = useMemo(() => filterPrograms(rows.items, view.filter), [rows.items, view.filter]);
  const sorted = useMemo(
    () => sortPrograms(filtered, view.sortKey, view.sortDir),
    [filtered, view.sortKey, view.sortDir],
  );
  /**
   * P1：命中「跟随源」范围的置顶。
   *
   * **只改展示顺序，不改取数**（`programData.ts` 的"翻完再排序"是排序正确性的前提）。
   * `partitionByLink` 只分组、不重排——用户的排序键在上面那一步已经生效。
   */
  const linked = useMemo(
    () => partitionByLink(sorted, view.linkMode, context),
    [sorted, view.linkMode, context],
  );
  /** 屏幕上的最终顺序（Shift 范围与方向键都以它为准）。 */
  const displayOrder = useMemo(
    () => [...linked.pinned, ...linked.rest].map((row) => row.file_id),
    [linked],
  );

  // ── 交互（`useCallback` + 恒定引用：格子是 memo 的，内联箭头会击穿它） ──

  /**
   * 选中变化上报蓝图引擎（§15.4 第 3 行）。
   *
   * 带 `rating` / `tags` 的运行时 context（`rating >=` / `has_tag ==` 要用），
   * 异步取 + 令牌丢弃过期响应——与 `mediaPreviewSelection.ts` 同一条实现。
   */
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
          // context 取不到时按缺失处理（条件求值为 false），不阻塞选中上报。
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
      const row = rows.items.find((r) => r.file_id === fileId);
      const marks = row?.marks ?? [];
      const next = selectProgramIds(app.selectedIds, fileId, displayOrder, anchorRef.current, event);
      anchorRef.current = selectionAnchorAfter(anchorRef.current, fileId, event);
      app.setSelectedIds(next);
      // **不写 `app.selectedFile`**：那是档案的载入开关，单击不该换掉它（见文件头）。
      dispatchSelectionChange(fileId, marks);
      // 单击上报（默认蓝图无单击规则，行为不变；用户蓝图可响应）。
      // 带 `marks`：v3 起「标记挂在对象之下」，缺它时那条分支恒不命中。
      app.dispatch({
        trigger: "click",
        target: { mediaType: "program", fileId, marks: [...marks] },
      });
    },
    [app, rows.items, displayOrder, dispatchSelectionChange],
  );

  const onContextMenu = useCallback((fileId: string, x: number, y: number) => {
    setMenu({ fileId, x, y });
  }, []);

  /**
   * 拖拽起始：把**选中集**序列化成 `application/x-hp-files` 载荷。
   *
   * 口径与媒体预览（`panels/mediaPreviewSelection.ts` 的 `dragStart`）**逐条一致**：
   * 拖拽项不在选中集里 ⇒ 先把它单选出来；载荷 = 拖拽后的选中集。
   *
   * **载荷协议是既有的**：tag 表与相册已经会说 `application/x-hp-files`
   * （`JSON.stringify(string[])`），而程序行在方案 C 下**就是一个 `files` 行**。
   */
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
   * 双击 = 上报蓝图 + 切到「程序档案」面板并载入该程序（规划 §7.4 / §15.4）。
   *
   * 默认行为仍 `focusPanel("programprofile")`（与旧版一致），用户可以在蓝图里
   * 用 `guards` 改落点。**这里才写 `selectedFile`**——那是档案的载入开关。
   */
  const onOpen = useCallback(
    (fileId: string) => {
      const row = rows.items.find((r) => r.file_id === fileId);
      app.dispatch({
        trigger: "double_click",
        target: { mediaType: "program", fileId, marks: [...(row?.marks ?? [])] },
      });
      app.setSelectedFile({
        id: fileId,
        source_id: "",
        relative_path: "",
        media_type: "program",
        marks: [],
        size: 0,
        mtime: "",
        width: null,
        height: null,
      });
      app.focusPanel("programprofile");
    },
    [app, rows.items],
  );

  /**
   * 方向键在网格里移动焦点（roving tabindex 最小版，§15.4 末段）。
   *
   * 焦点移动**同时**改变选中集并上报 `selection_change`——资源管理器的口径
   * （方向键是"选中下一项"，不是"只挪光标"）。`space` 的切换语义保留在格子里。
   */
  const onKeyNav = useCallback(
    (fileId: string, key: ProgramFocusKey) => {
      const target = stepProgramFocus(displayOrder, fileId, key);
      if (target === null || target === fileId) return;
      const row = rows.items.find((r) => r.file_id === target);
      app.setSelectedIds(new Set([target]));
      anchorRef.current = target;
      dispatchSelectionChange(target, row?.marks ?? []);
      // 焦点跟着选中走（否则下一次方向键仍从旧格子出发，看起来"按不动"）。
      const el = containerRef.current?.querySelector<HTMLElement>(
        `[data-program-id="${CSS.escape(target)}"]`,
      );
      el?.focus();
    },
    [app, rows.items, displayOrder, dispatchSelectionChange],
  );

  useDismissableLayer({
    active: menu !== null,
    onDismiss: useCallback(() => setMenu(null), []),
  });

  const confirmRegister = useCallback(async () => {
    const chosen = selectedCandidates(drawer.candidates ?? [], drawer.picked);
    if (!repoId || chosen.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      for (const candidate of chosen) {
        const { programRegister } = await import("../../shared/api");
        await programRegister({
          repoId,
          sourceId: candidate.sourceId,
          dirRelativePath: candidate.dirRelativePath,
          exeRelativePath: suggestedExe(candidate.exeCandidates),
        });
      }
      drawer.close();
      await reload();
      // **源面板的目录树也要重读**（`app.refresh()` 递增 `refreshKey`）。
      // 不刷新的话：用户在源面板右键那个目录会拿到**普通目录**的菜单
      // （「登记为程序」），而它其实已经是程序了——用户会以为"登记没生效"。
      app.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [repoId, drawer, reload, app]);

  const unregister = useCallback(
    async (fileId: string) => {
      if (!repoId) return;
      setMenu(null);
      const ok = await app.askConfirm({
        title: t("program.menu.unregister"),
        message: t("program.unregister.confirm"),
        danger: true,
      });
      if (!ok) return;
      setBusy(true);
      try {
        await programUnregister(repoId, fileId);
        await reload();
        // 同上：取消登记后源面板的目录树里那个程序目录节点会消失。
        app.refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [repoId, reload, app, t],
  );

  /** 「在资源管理器中打开」——**只读索引，不改磁盘**（裁决 8 的替代动作）。 */
  const reveal = useCallback(
    async (fileId: string) => {
      setMenu(null);
      if (!repoId) return;
      try {
        await programReveal(repoId, fileId);
      } catch (e) {
        app.status(e instanceof Error ? e.message : String(e), "error");
      }
    },
    [repoId, app],
  );

  /**
   * 「刷新图标」：**只递增这一格**的种子（P4）。
   *
   * 旧的全局 token 会让所有格子重取一遍——几十上百次多余的 IPC 与解码。
   */
  const refreshOneIcon = useCallback((fileId: string) => {
    setRefreshSeed((prev) => ({ ...prev, [fileId]: (prev[fileId] ?? 0) + 1 }));
    setMenu(null);
  }, []);

  useEffect(() => {
    if (menu === null) return;
    const onScroll = () => setMenu(null);
    window.addEventListener("scroll", onScroll, true);
    return () => window.removeEventListener("scroll", onScroll, true);
  }, [menu]);

  const columns = useMemo(
    () => programColumnCount(containerWidth || 800, view.iconSize),
    [containerWidth, view.iconSize],
  );

  return (
    <div className="pp-panel" data-view={view.view}>
      <ProgramToolbar
        count={displayOrder.length}
        totalCount={rows.items.length}
        view={view.view}
        sortKey={view.sortKey}
        sortDir={view.sortDir}
        linkMode={view.linkMode}
        filter={view.filter}
        context={context}
        busy={busy}
        onView={view.setView}
        onSort={view.setSort}
        onLinkMode={view.setLinkMode}
        onFilter={view.setFilter}
        onAdd={() => void drawer.openDrawer(context)}
      />

      {error !== null && <div className="pp-error">{error}</div>}

      <div className="pp-scroll" ref={containerRef}>
        {displayOrder.length === 0 && !loading && (
          <div className="pp-empty">
            {rows.items.length > 0
              ? // 有程序但被筛掉了：说清是筛选，而不是"没有程序"
                t("program.preview.filteredEmpty")
              : t("program.preview.empty")}
          </div>
        )}
        {loading && displayOrder.length === 0 && (
          <div className="pp-empty">{t("program.preview.loading")}</div>
        )}
        {/* P1：置顶段带一条分节标题（`headingKey` 为空 = 没有命中项 = 不画）。 */}
        {linked.headingKey !== null && (
          <div className="pp-section-head">{t(linked.headingKey)}</div>
        )}
        <div
          className="pp-grid"
          data-section={linked.headingKey !== null ? "pinned" : undefined}
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        >
          {linked.pinned.map((row) => renderCell(row))}
        </div>
        {linked.rest.length > 0 && (
          <>
            {linked.headingKey !== null && (
              <div className="pp-section-head">{t("program.preview.section.all")}</div>
            )}
            <div
              className="pp-grid"
              style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
            >
              {linked.rest.map((row) => renderCell(row))}
            </div>
          </>
        )}
      </div>

      {menu !== null && (
        <ContextMenu x={menu.x} y={menu.y}>
          <button
            className="menu-item"
            onClick={() => {
              onOpen(menu.fileId);
              setMenu(null);
            }}
          >
            {t("program.menu.openDetail")}
          </button>
          <button className="menu-item" onClick={() => void reveal(menu.fileId)}>
            {t("program.menu.revealInExplorer")}
          </button>
          <button className="menu-item" onClick={() => refreshOneIcon(menu.fileId)}>
            {t("program.menu.refreshIcon")}
          </button>
          <button className="menu-item" onClick={() => void unregister(menu.fileId)}>
            {t("program.menu.unregister")}
          </button>
          {/* **没有删除 / 重命名**（裁决 8）：见本文件头注释。 */}
        </ContextMenu>
      )}

      {drawer.open && (
        <ProgramCandidateDrawer
          candidates={drawer.candidates ?? []}
          picked={drawer.picked}
          busy={busy}
          scope={drawer.scope}
          scopeContext={context}
          probe={drawer.probe}
          error={drawer.error}
          onScopeChange={drawer.changeScope}
          onToggle={drawer.toggle}
          onCancel={drawer.close}
          onCancelProbe={drawer.cancelProbe}
          onConfirm={() => void confirmRegister()}
        />
      )}
    </div>
  );

  /** 一个磁贴（内联工厂：两块网格共用同一套 props 组装，避免复制两份）。 */
  function renderCell(row: ProgramRowItem): JSX.Element {
    return (
      <ProgramCell
        key={row.file_id}
        repoId={repoId ?? ""}
        fileId={row.file_id}
        name={row.name}
        version={row.version}
        iconSize={view.iconSize}
        showName={view.showName}
        iconStatus={row.icon_status}
        marks={row.marks}
        running={running.has(row.file_id)}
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
    );
  }
}
