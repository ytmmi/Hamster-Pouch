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
} from "../../shared/api";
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
  dirTail,
  evidenceSummary,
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
  const openCandidates = useCallback(async () => {
    if (!repoId) return;
    setBusy(true);
    setError(null);
    try {
      const result = await programCandidates({ repoId });
      setCandidates(result.candidates);
      setPicked({});
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [repoId]);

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
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [repoId, candidates, picked, reload]);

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

      {candidates !== null && (
        <CandidateDrawer
          candidates={candidates}
          picked={picked}
          busy={busy}
          onToggle={(path) => setPicked((prev) => ({ ...prev, [path]: prev[path] !== true }))}
          onCancel={() => setCandidates(null)}
          onConfirm={() => void confirmRegister()}
        />
      )}
    </div>
  );
}

/**
 * 「添加程序」候选抽屉（规划 §4.3 的确认界面）。
 *
 * 每行显示：目录名 · 命中的特征 · 推断的主 exe · 勾选框。底部「登记选中」一次提交。
 * 「忽略」把该目录写进忽略清单是 P1 的事（本轮不做，规划 §11 已登记）。
 */
function CandidateDrawer({
  candidates,
  picked,
  busy,
  onToggle,
  onCancel,
  onConfirm,
}: {
  candidates: readonly ProgramCandidate[];
  picked: Readonly<Record<string, boolean>>;
  busy: boolean;
  onToggle: (dirRelativePath: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}): JSX.Element {
  const { t } = useApp();
  const chosen = selectedCandidates(candidates, picked).length;
  return (
    <div className="pp-drawer">
      <div className="pp-drawer-head">
        <span>{t("program.preview.candidates")}</span>
        <button className="pp-btn" onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
      <div className="pp-drawer-body">
        {candidates.length === 0 && (
          <div className="pp-empty">{t("program.preview.noCandidates")}</div>
        )}
        {candidates.map((c) => {
          const exe = suggestedExe(c.exeCandidates);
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
        <button className="pp-btn primary" disabled={busy || chosen === 0} onClick={onConfirm}>
          {t("program.preview.registerSelected")}
          {chosen > 0 ? ` (${chosen})` : ""}
        </button>
      </div>
    </div>
  );
}
