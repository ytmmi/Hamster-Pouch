/**
 * 程序预览面板（`programpreview`，D262 / 规划 §7）。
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
 * 源面板右键「登记为程序」只是快捷入口。
 *
 * ## 候选探测是**按范围**跑的（D262 阶段 3）
 *
 * 旧实现每次打开抽屉都做一次**全仓库、全深度**的走查：大游戏库上那是几十秒起步的
 * 静默冻结。现在默认只看**当前上下文**（当前目录 → 当前源），整库是**显式动作**。
 *
 * 探测本身是**异步长任务**：后端在后台线程走文件系统，进度与取消走
 * `program.candidates.*` 事件族（`core/taskStore.ts` 订阅），抽屉据此显示进度
 * 并给出「取消探测」按钮。
 *
 * ## P0 不做虚拟化（规划 §7.3 已如实登记）
 *
 * `F:\YX` 里程序是 90+ 个量级（图书预览同样的量级就没上虚拟化）。一旦单源程序数
 * 上千，再按自适应按行虚拟化补——那条路在媒体预览已经跑通，不必重新设计。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type JSX } from "react";

import { useApp } from "../../core/AppContext";
import type { PanelRenderCtx } from "../../core/panelRegistry";

import {
  programCandidates,
  programRegister,
  programReveal,
  programUnregister,
  taskCancel,
  taskStatus,
} from "../../shared/api";
import { errorTextOf } from "../../shared/api/response";
import { ContextMenu } from "../../menu/ContextMenu";
import { useDismissableLayer } from "../../menu/useDismissableLayer";
import type { ProgramCandidate, ProgramRowItem } from "./programTypes";
import { useProgramViewState } from "./programSession";
import { ProgramCell } from "./ProgramCell";
import { loadAllPrograms } from "./programData";
import {
  buildProgramDragPayload,
  PROGRAM_DRAG_MIME,
} from "./programDrag";
import {
  CANDIDATE_SCOPES,
  candidateScopeArgs,
  dirTail,
  evidenceSummary,
  isCandidateScopeAvailable,
  normalizeCandidateScope,
  normalizeRootKind,
  PROGRAM_PLACEHOLDER,
  PROGRAM_SORT_KEYS,
  PROGRAM_VIEW_MODES,
  programColumnCount,
  selectedCandidates,
  sortPrograms,
  suggestedExe,
} from "./programView";

export function ProgramPreviewPanel({ api }: { api: PanelRenderCtx["api"] }): JSX.Element {
  const app = useApp();
  const { t } = app;
  const repoId = app.repoId;
  const view = useProgramViewState(api);

  const [rows, setRows] = useState<readonly ProgramRowItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 刷新所有格子的图标（右键「刷新图标」时递增）。 */
  const [iconRefresh, setIconRefresh] = useState(0);
  /** 「添加程序」候选抽屉。 */
  const [candidates, setCandidates] = useState<readonly ProgramCandidate[] | null>(null);
  const [picked, setPicked] = useState<Readonly<Record<string, boolean>>>({});
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<{ fileId: string; x: number; y: number } | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  /** 「添加程序」抽屉是否打开（**与候选列表分开**：打开时先定范围，再探测）。 */
  const [drawerOpen, setDrawerOpen] = useState(false);
  /** 探测的**范围档位**（当前目录 / 当前源 / 整个仓库）。 */
  const [scope, setScope] = useState(normalizeCandidateScope(undefined));
  /** 探测中的进度（`null` = 没在探测）。 */
  const [probe, setProbe] = useState<{ processed: number; current: string | null } | null>(null);
  /** 抽屉内的错误（探测失败 / 忙 / 被取消）。 */
  const [drawerError, setDrawerError] = useState<string | null>(null);

  /** 当前上下文：源面板选中的源与目录。 */
  const scopeContext = useMemo(
    () => ({ sourceId: app.sourceId, dirPath: app.dirPath }),
    [app.sourceId, app.dirPath],
  );

  // ── 取数：整个仓库的程序，按游标翻完（排序在前端，见 programData 的头注释） ──
  const reload = useCallback(async () => {
    if (!repoId) {
      setRows([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const all = await loadAllPrograms(repoId);
      setRows(all);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [repoId]);

  useEffect(() => {
    void reload();
  }, [reload]);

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

  const sorted = useMemo(
    () => sortPrograms(rows, view.sortKey, view.sortDir),
    [rows, view.sortKey, view.sortDir],
  );

  const columns = useMemo(
    () => programColumnCount(containerWidth || 800, view.iconSize),
    [containerWidth, view.iconSize],
  );

  // ── 交互（`useCallback` + 恒定引用：格子是 memo 的，内联箭头会击穿它） ──
  const onSelect = useCallback(
    (fileId: string, event: { ctrlKey: boolean; shiftKey: boolean }) => {
      const next = new Set(app.selectedIds);
      if (event.ctrlKey) {
        if (next.has(fileId)) next.delete(fileId);
        else next.add(fileId);
      } else {
        // 无修饰键 = 单选（与媒体预览 / 图书预览同一口径）。
        next.clear();
        next.add(fileId);
      }
      app.setSelectedIds(next);
    },
    [app],
  );

  const onContextMenu = useCallback((fileId: string, x: number, y: number) => {
    setMenu({ fileId, x, y });
  }, []);

  /**
   * 拖拽起始：把**选中集**序列化成 `application/x-hp-files` 载荷。
   *
   * 口径与媒体预览（`panels/mediaPreviewSelection.ts` 的 `dragStart`）**逐条一致**：
   * 1. 拖拽项不在选中集里 ⇒ 先把它单选出来（拖拽即改选中，与"拖一个没选中的东西
   *    不该把别的捎上"同一件事）；
   * 2. 载荷 = 拖拽后的选中集：拖拽项在选中集里就带**整个选中集**（多选拖拽），
   *    否则只带它自己。
   *
   * **载荷协议是既有的**：tag 表（`TagTablePanel`）与相册（`AlbumPanel`）都已经会说
   * `application/x-hp-files`（`JSON.stringify(string[])`），而程序行在方案 C 下**就是
   * 一个 `files` 行**（`media_type = 'program'`），因此落点两侧**零改动**即可工作。
   *
   * 判据（"带哪些 id"）在纯逻辑模块 `programDrag.ts` 里，门禁直接 import 断言它。
   *
   * **一处有意不同**：媒体预览在改选中时顺带 `setSelectedFile`，程序预览**不**这么做
   * ——本面板里 `selectedFile` 是"程序档案"面板的**载入开关**（双击才载，见 {@link onOpen}），
   * 拖一下就把档案面板换掉是用户没要的副作用。**载荷本身不受影响**（两条分支的结果一致：
   * 被拖的不在选中集里 ⇒ 只带它自己；带上了 ⇒ 整个选中集）。
   */
  const onDragStart = useCallback(
    (fileId: string, e: DragEvent<HTMLDivElement>) => {
      if (!app.selectedIds.has(fileId)) {
        app.setSelectedIds(new Set([fileId]));
      }
      // 载荷取自**拖拽后的选中集**（上一步可能刚把它单选出来）。
      // 两种读法结果一致：被拖的不在选中集里 ⇒ 只带它自己；带上了 ⇒ 整个选中集。
      const payload = buildProgramDragPayload(fileId, app.selectedIds);
      e.dataTransfer.setData(PROGRAM_DRAG_MIME, payload);
      e.dataTransfer.effectAllowed = "copy";
    },
    [app],
  );

  /**
   * 双击 = 切到「程序档案」面板并载入该程序（规划 §7.4）。
   *
   * 走宿主的 `focusPanel`（与"打开设置里的某个面板"同一条路）：面板不该知道
   * dockview 的布局结构，也不该自己 `new` 一个面板。
   */
  const onOpen = useCallback(
    (fileId: string) => {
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
    [app],
  );

  useDismissableLayer({
    active: menu !== null,
    onDismiss: useCallback(() => setMenu(null), []),
  });

  // ── 「添加程序」 ──
  //
  // ## 打开抽屉 ≠ 立刻全库扫一遍
  //
  // 旧实现点「添加程序」就发一次**无范围**的探测（= 整个仓库、全深度），
  // 大游戏库上界面直接冻住。现在**先定范围再探测**：
  // 抽屉打开时按当前上下文算出范围（当前目录 → 当前源），整库要用户显式选。
  //
  // ## 按当前档位跑一次探测。
  const runProbe = useCallback(
    async (nextScope: typeof scope) => {
      if (!repoId) return;
      const args = candidateScopeArgs(nextScope, scopeContext);
      setProbe({ processed: 0, current: null });
      setDrawerError(null);
      try {
        const result = await programCandidates({
          repoId,
          sourceId: args.sourceId ?? undefined,
          dirPrefix: args.dirPrefix ?? undefined,
        });
        setCandidates(result.candidates);
        setPicked({});
      } catch (e) {
        // **失败不留转圈**：候选清空 + 抽屉里给一条话（后端忙 / 探测失败都在这里落地）。
        setCandidates(null);
        setDrawerError(errorTextOf(t, e));
      } finally {
        setProbe(null);
      }
    },
    [repoId, scopeContext, t],
  );

  const openCandidates = useCallback(async () => {
    if (!repoId) return;
    setDrawerOpen(true);
    setDrawerError(null);
    setProbe(null);
    await runProbe(scope);
  }, [repoId, scope, runProbe]);

  /**
   * 候选探测的**进度事件**（`program.candidates.progress`）。
   *
   * 后端在后台线程发（用户正在等的就是它），这里只把"扫到哪儿了"搬进抽屉。
   * 终止事件（completed / error）由命令应答收口——命令**等**后台跑完并直接返回结果
   * （见后端 `commands/program/scan.rs` 的设计取舍），因此**不必**再听终止事件。
   */
  useEffect(() => {
    if (!drawerOpen) return;
    let disposed = false;
    const unlisten: Array<() => void> = [];
    void (async () => {
      const { listenHp } = await import("../../shared/events");
      const off = await listenHp<{ processed: number; current: string | null }>(
        "program.candidates.progress",
        (event) => {
          if (disposed) return;
          setProbe({
            processed: event.payload.processed,
            current: event.payload.current ?? null,
          });
        },
      );
      if (disposed) off();
      else unlisten.push(off);
    })();
    return () => {
      disposed = true;
      for (const off of unlisten) off();
    };
  }, [drawerOpen]);

  /** 取消正在跑的探测。 */
  const cancelProbe = useCallback(async () => {
    // 后端的任务 ID 由 `task.status` 给出（探测命令**不返回** taskId——
    // 它返回的是候选列表）。取消走既有��� `task.cancel` 通道。
    try {
      const status = await taskStatus();
      if (status.taskId) {
        await taskCancel(status.taskId);
      }
    } catch {
        /* 取消失败不弹错：任务可能恰好已经结束 */
    }
    setDrawerError(t("program.candidates.cancelled"));
    setProbe(null);
  }, [t]);

  const confirmRegister = useCallback(async () => {
    if (!repoId || !candidates) return;
    const chosen = selectedCandidates(candidates, picked);
    if (chosen.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      for (const candidate of chosen) {
        await programRegister({
          repoId,
          sourceId: candidate.sourceId,
          dirRelativePath: candidate.dirRelativePath,
          exeRelativePath: suggestedExe(candidate.exeCandidates),
        });
      }
      setCandidates(null);
      await reload();
      // **源面板的目录树也要重读**（`app.refresh()` 递增 `refreshKey`，源面板据此
      // 重取 `source.tree`）。
      //
      // 为什么必须刷新：登记一个程序会在源面板的目录树里**多出一个程序目录节点**
      // （D265 的修法——程序根要建成**目录**节点），而那棵树的"这是不是程序"标记
      // 正是右键菜单分档的**唯一依据**（D264）。不刷新的话，用户在源面板右键那个
      // 目录会拿到**普通目录**的菜单（「登记为程序」），而它其实已经是程序了——
      // 用户会以为"登记没生效"，再点一次反而报错。
      app.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [repoId, candidates, picked, reload, app]);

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
        // 同上：取消登记后源面板的目录树里那个程序目录节点会消失，
        // 不重读的话用户会继续看到"这是程序"的菜单（含「取消登记」）。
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

  useEffect(() => {
    if (menu === null) return;
    const onScroll = () => setMenu(null);
    window.addEventListener("scroll", onScroll, true);
    return () => window.removeEventListener("scroll", onScroll, true);
  }, [menu]);

  return (
    <div className="pp-panel" data-view={view.view}>
      <div className="pp-toolbar">
        <span className="pp-title">
          {t("panel.programpreview")}
          <span className="pp-count">{sorted.length}</span>
        </span>
        <div className="pp-toolbar-right">
          <select
            className="pp-select"
            value={view.sortKey}
            onChange={(e) =>
              view.setSort(
                e.currentTarget.value as (typeof PROGRAM_SORT_KEYS)[number],
                view.sortDir,
              )
            }
            title={t("program.settings.sortKey")}
          >
            {PROGRAM_SORT_KEYS.map((key) => (
              <option key={key} value={key}>
                {t(`program.settings.sortKey.${key}`)}
              </option>
            ))}
          </select>
          <button
            className="pp-btn"
            onClick={() => view.setSort(view.sortKey, view.sortDir === "asc" ? "desc" : "asc")}
            title={t("program.settings.sortDir")}
          >
            {view.sortDir === "asc" ? "↑" : "↓"}
          </button>
          <select
            className="pp-select"
            value={view.view}
            onChange={(e) =>
              view.setView(e.currentTarget.value as (typeof PROGRAM_VIEW_MODES)[number])
            }
            title={t("program.settings.view")}
          >
            {PROGRAM_VIEW_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {t(`program.settings.view.${mode}`)}
              </option>
            ))}
          </select>
          <button className="pp-btn" onClick={() => void openCandidates()} disabled={busy}>
            {t("program.preview.add")}
          </button>
        </div>
      </div>

      {error !== null && <div className="pp-error">{error}</div>}

      <div className="pp-scroll" ref={containerRef}>
        {sorted.length === 0 && !loading && (
          <div className="pp-empty">{t("program.preview.empty")}</div>
        )}
        {loading && sorted.length === 0 && (
          <div className="pp-empty">{t("program.preview.loading")}</div>
        )}
        <div
          className="pp-grid"
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        >
          {sorted.map((row) => (
            <ProgramCell
              key={row.file_id}
              repoId={repoId ?? ""}
              fileId={row.file_id}
              name={row.name}
              version={row.version}
              iconSize={view.iconSize}
              showName={view.showName}
              iconStatus={row.icon_status}
              selected={app.selectedIds.has(row.file_id)}
              refreshToken={iconRefresh}
              onSelect={onSelect}
              onOpen={onOpen}
              onContextMenu={onContextMenu}
              onDragStart={onDragStart}
            />
          ))}
        </div>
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
          <button
            className="menu-item"
            onClick={() => {
              setIconRefresh((n) => n + 1);
              setMenu(null);
            }}
          >
            {t("program.menu.refreshIcon")}
          </button>
          <button className="menu-item" onClick={() => void unregister(menu.fileId)}>
            {t("program.menu.unregister")}
          </button>
          {/* **没有删除 / 重命名**（裁决 8）：见本文件头注释。 */}
        </ContextMenu>
      )}

      {drawerOpen && (
        <CandidateDrawer
          candidates={candidates ?? []}
          picked={picked}
          busy={busy}
          scope={scope}
          scopeContext={scopeContext}
          probe={probe}
          error={drawerError}
          onScopeChange={(next) => {
            setScope(next);
            void runProbe(next);
          }}
          onToggle={(path) => setPicked((prev) => ({ ...prev, [path]: prev[path] !== true }))}
          onCancel={() => {
            setDrawerOpen(false);
            setCandidates(null);
            setProbe(null);
          }}
          onCancelProbe={() => void cancelProbe()}
          onConfirm={() => void confirmRegister()}
        />
      )}
    </div>
  );
}

/**
 * 「添加程序」候选抽屉（规划 §4.3 的确认界面）。
 *
 * 每行显示：目录名 · 命中的特征 · 推断的主 exe · **程序根的判定依据** · 勾选框。
 * 底部「登记选中」一次提交。
 * 「忽略」把该目录写进忽略清单是 P1 的事（本轮不做，规划 §11 已登记）。
 *
 * ## 范围与进度（D262 阶段 3）
 *
 * 抽屉头部有**范围档位**（当前目录 / 当前源 / 整个仓库）——默认是当前上下文，
 * 整库要用户显式选（那个档位可能很慢，标题里写明了）。
 *
 * 探测中：头部显示**已探测目录数** + 「取消探测」按钮；**没有候选也不显示"没有找到"**
 * （那会把"还在扫"说成"扫过了没有"）。探测失败在抽屉里给一条话。
 */
function CandidateDrawer({
  candidates,
  picked,
  busy,
  scope,
  scopeContext,
  probe,
  error,
  onScopeChange,
  onToggle,
  onCancel,
  onCancelProbe,
  onConfirm,
}: {
  candidates: readonly ProgramCandidate[];
  picked: Readonly<Record<string, boolean>>;
  busy: boolean;
  scope: (typeof CANDIDATE_SCOPES)[number];
  scopeContext: { sourceId: string | null; dirPath: string | null };
  /** 探测进度（`null` = 没在探测）。 */
  probe: { processed: number; current: string | null } | null;
  /** 抽屉内的错误（探测失败 / 忙 / 被取消）。 */
  error: string | null;
  onScopeChange: (scope: (typeof CANDIDATE_SCOPES)[number]) => void;
  onToggle: (dirRelativePath: string) => void;
  onCancel: () => void;
  onCancelProbe: () => void;
  onConfirm: () => void;
}): JSX.Element {
  const { t } = useApp();
  const chosen = selectedCandidates(candidates, picked).length;
  // **不可用的档位不出现**：一个点下去必然退化成别的档位的选项是噪声。
  const scopes = CANDIDATE_SCOPES.filter((s) => isCandidateScopeAvailable(s, scopeContext));
  return (
    <div className="pp-drawer">
      <div className="pp-drawer-head">
        <span>{t("program.preview.candidates")}</span>
        <div className="pp-drawer-head-actions">
          {probe !== null ? (
            <>
              <span className="pp-candidate-progress">
                {t("program.candidates.scannedDirs", { count: probe.processed })}
              </span>
              <button className="pp-btn" onClick={onCancelProbe}>
                {t("program.candidates.cancel")}
              </button>
            </>
          ) : (
            <>
              <select
                className="pp-select"
                value={scope}
                onChange={(e) =>
                  onScopeChange(e.currentTarget.value as (typeof CANDIDATE_SCOPES)[number])
                }
                title={t(`program.candidates.scopeHint.${scope}`)}
              >
                {scopes.map((s) => (
                  <option key={s} value={s}>
                    {t(`program.candidates.scope.${s}`)}
                  </option>
                ))}
              </select>
              <button className="pp-btn" onClick={onCancel}>
                {t("common.cancel")}
              </button>
            </>
          )}
        </div>
      </div>
      <div className="pp-drawer-body">
        {error !== null && <div className="pp-error">{error}</div>}
        {probe !== null && (
          <div className="pp-candidate-progress" title={probe.current ?? undefined}>
            {t("program.candidates.scanning")}
          </div>
        )}
        {probe === null && error === null && candidates.length === 0 && (
          <div className="pp-empty">{t("program.preview.noCandidates")}</div>
        )}
        {candidates.map((c) => {
          const exe = suggestedExe(c.exeCandidates);
          const rootKind = normalizeRootKind(c.rootKind);
          return (
            <label className="pp-candidate" key={`${c.sourceId}:${c.dirRelativePath}`}>
              <input
                type="checkbox"
                checked={picked[c.dirRelativePath] === true}
                onChange={() => onToggle(c.dirRelativePath)}
              />
              <span className="pp-candidate-name" title={c.dirRelativePath}>
                {dirTail(c.dirRelativePath)}
              </span>
              <span className="pp-candidate-evidence">
                {evidenceSummary(c.evidence, c.exeCandidates.length)}
              </span>
              <span className="pp-candidate-exe">{exe ?? PROGRAM_PLACEHOLDER}</span>
              {/* **程序根是怎么判出来的**（规划 §4.3 的核心开放点）：用户有权看到
                  「为什么是这一层」并据此改判（登记到别的层）。 */}
              <span className="pp-candidate-rootkind">
                {t(`program.candidates.rootKind.${rootKind}`)}
              </span>
              {c.nestedProgramHint !== null && c.nestedProgramHint !== undefined && (
                <span className="pp-candidate-hint">
                  {t("program.preview.nestedHint", { dir: c.nestedProgramHint })}
                </span>
              )}
            </label>
          );
        })}
      </div>
      <div className="pp-drawer-foot">
        <button
          className="pp-btn primary"
          disabled={busy || chosen === 0 || probe !== null}
          onClick={onConfirm}
        >
          {t("program.preview.registerSelected")}
          {chosen > 0 ? ` (${chosen})` : ""}
        </button>
      </div>
    </div>
  );
}
