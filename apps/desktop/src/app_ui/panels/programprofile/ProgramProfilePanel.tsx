/**
 * 程序档案面板（`programprofile`，样式 1 = 海报式；D262 / 规划 §8）。
 *
 * 单个程序的**展开页**：封面 / 程序名 / 版本 / 简介 / tag / 标记 / 启动 / 运行统计
 * —— R7 的七块内容。挑程序在「程序预览」里做（与 `bookreader` / `bookpreview` 同一条
 * 分工），因此本面板 `hasClass = false`。
 *
 * ## tag 与标记是**两块，不是一块**（裁决 2 的重点）
 *
 * 两者唯一相像的地方是"给人看的短词"，其余全部不同：
 * - **tag** = 用户自由命名的多值标注（`file_tags`，有词库、可跨语言聚合）；
 * - **标记** = **固定清单**（`file_marks`，蓝图要按稳定 id 分派行为）。
 *
 * 合成一块的后果是可预见的：自定义 tag 会被拿去当标记匹配（永远匹配不上），或者
 * 标记被写进 tag 表（蓝图读不到）。因此这里是**两个独立区块、两次独立读写、
 * 两套独立菜单项**，各自整块收起（不是显示"暂无"）。
 *
 * ## 缺值一律 `—`（R7）
 *
 * 七块各有一条缺值路径（见 `programStyle.ts` 的 `PROGRAM_PROFILE_BLOCKS`）。
 * 封面是唯一"不存在空态"的一块——文字封面恒可画。
 *
 * ## 阶段 3 的八项（D268 / 规划 §15.5）
 *
 * | # | 项 | 修掉的缺陷 |
 * | --- | --- | --- |
 * | F1 | **真封面**：`program.cover` 的原图路径，与图标分开 | D-3 封面块空转 |
 * | F2 | **主 exe 可设**：常驻下拉，候选来自 `program.exeCandidates` | D-1 候选恒空 |
 * | F3 | **备用启动项可增删**：`program.update` 的 `altLaunches` | D-2 那一列无写入口 |
 * | F4 | **简介可折叠**：展开/收起 + 编辑铅笔（双击改与单击折会打架） | — |
 * | F5 | **标记块从 `BLUEPRINT_MARK_TREE` 派生**（不写死三个串） | 两处真值必漂 |
 * | F6 | **设为封面**：右键 → 目录内图片候选 → `program.setCover` | — |
 * | F7 | **取消登记**入口（此前只在预览的右键里） | — |
 * | F8 | **样式 2（列表式）**真的变样（取值域与 CSS 已在阶段 1） | — |
 */

import { useCallback, useEffect, useMemo, useState, type JSX } from "react";

import { BLUEPRINT_MARK_TREE, panelSettingStorageKey } from "@hamster-pouch/config";

import { useApp } from "../../core/AppContext";
import type { PanelRenderCtx } from "../../core/panelRegistry";
import type { TranslationKey } from "../../i18n";

import {
  fileSetMarks,
  programCover,
  programExeCandidates,
  programGet,
  programIcon,
  programLaunch,
  programReveal,
  programSetCover,
  programUnregister,
  programUpdate,
} from "../../shared/api";
import { assetUrl } from "../../shared/assetUrl";
import { ContextMenu } from "../../menu/ContextMenu";
import { usePanelSettingValue, usePanelSwitch } from "../../shared/settingValue";
import { TextCover } from "../programpreview/ProgramIcon";
import { orPlaceholder, runStatsParts } from "../programpreview/programView";
import { ProgramTagBlock } from "./ProgramTagBlock";
import { writeProgramMark } from "./programProfileOps";
import { normalizeProgramStyle, PROGRAM_STYLE_SETTING_KEY } from "./programStyle";
import type { ProgramDetail, ProgramLaunchItem } from "../../shared/types";

/** 本面板 id（与 `panels.ts` 的 `BUILTIN_PANEL_IDS` 一致）。 */
export const PROGRAM_PROFILE_PANEL_ID = "programprofile";

const STYLE_STORAGE_KEY = panelSettingStorageKey(PROGRAM_PROFILE_PANEL_ID, "style");
const SHOW_STATS_STORAGE_KEY = panelSettingStorageKey(PROGRAM_PROFILE_PANEL_ID, "showStats");

/**
 * 程序可添加的**标记**候选（F5：从 `BLUEPRINT_MARK_TREE` 的 `程序` 分支派生）。
 *
 * ## 为什么要派生而不是写死
 *
 * 旧版写死 `["program", "game", "tool"]`，而这三个 id 的真值在
 * `packages/config/src/blueprintValues.ts` 的 `BLUEPRINT_MARK_TREE`（`程序` 节点的
 * `children`）。D262 加 `game` / `tool` 时，这份写死的清单**恰好也需要改**——
 * 若某次只改了一处，标记菜单就会少一项（或少的那一项点不到），而**没有任何门禁会发现**
 * （写死的字符串与树里的 id 都是合法 TS）。
 *
 * 现在从树里取：`程序` 分支自己 + 它的 children。
 *
 * **只取"程序"这一支**是正确的：媒体 / 音频 / 书籍那些标记给一个程序打上没有语义
 * （与旧版写死三个串的取舍相同，只是现在那个取舍**有唯一真值**）。
 */
export function programMarkChoices(): string[] {
  const branch = BLUEPRINT_MARK_TREE.find((node) => node.id === "program");
  if (!branch) return ["program"];
  return [branch.id, ...(branch.children ?? []).map((child) => child.id)];
}

export function ProgramProfilePanel({ api: _api }: { api: PanelRenderCtx["api"] }): JSX.Element {
  const app = useApp();
  const { t } = app;
  const repoId = app.repoId;
  // 样式：面板设置（`select`，当前只有 poster 一项——过渡态见 programStyle.ts）。
  const settingStyle = usePanelSettingValue(PROGRAM_PROFILE_PANEL_ID, PROGRAM_STYLE_SETTING_KEY, _api);
  const style = normalizeProgramStyle(settingStyle);
  const showStats = usePanelSwitch(PROGRAM_PROFILE_PANEL_ID, "showStats", { api: _api, fallback: true });

  /** 当前载入的程序 id：来自全局选中（程序预览双击把 `selectedFile` 设成程序行）。 */
  const fileId = app.selectedFile?.media_type === "program" ? app.selectedFile.id : null;

  const [detail, setDetail] = useState<ProgramDetail | null>(null);
  const [iconPath, setIconPath] = useState<string | null>(null);
  /** F1：**封面原图**的绝对路径（`program.cover`；与 `iconPath` 是两个东西）。 */
  const [coverPath, setCoverPath] = useState<string | null>(null);
  /** F6：「设为封面」的候选（程序目录里的图片裸文件名）。 */
  const [coverCandidates, setCoverCandidates] = useState<string[]>([]);
  /** F2：主 exe 的候选（`program.exeCandidates`；当前主 exe 恒排第一）。 */
  const [exeCandidates, setExeCandidates] = useState<ProgramLaunchItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 未设置主 exe 时就地展开的候选（`program.launch` 的 `candidates`）。 */
  const [launchCandidates, setLaunchCandidates] = useState<ProgramLaunchItem[] | null>(null);
  /** F4：简介是否展开（默认折 4 行）。 */
  const [descExpanded, setDescExpanded] = useState(false);
  /** 「运行中」标记（`program.launched` / `program.exited` 事件驱动）。 */
  const [running, setRunning] = useState(false);
  const [editing, setEditing] = useState<"version" | "description" | "name" | null>(null);
  const [editValue, setEditValue] = useState("");
  /**
   * 当前打开的二级菜单。
   *
   * **tag 菜单与标记菜单互斥**（同一个 `menu` 状态，另有 `menuKind` 区分）：
   * 两块各有一个候选菜单，同时开着既没意义、也会互相遮挡。
   */
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [menuKind, setMenuKind] = useState<"tags" | "marks" | "cover" | "alts">("marks");

  /**
   * 四个候选菜单的开关（tag / 标记 / 封面 / 备用项，**互斥**）。
   *
   * 做成稳定的回调：tag 块的 `useDismissableLayer` 依赖 `onDismiss`，回调每次渲染都是
   * 新函数会让监听反复重挂——这里用 `useCallback` 固定住引用。
   */
  const openTagMenu = useCallback((x: number, y: number) => {
    setMenuKind("tags");
    setMenu({ x, y });
  }, []);
  const openMarkMenu = useCallback((x: number, y: number) => {
    setMenuKind("marks");
    setMenu({ x, y });
  }, []);
  /** F6：封面菜单（右键封面打开）。 */
  const openCoverMenu = useCallback((x: number, y: number) => {
    setMenuKind("cover");
    setMenu({ x, y });
  }, []);
  /** F3：把某个 exe 加进备用启动项。 */
  const openAltMenu = useCallback((x: number, y: number) => {
    setMenuKind("alts");
    setMenu({ x, y });
  }, []);
  const closeMenu = useCallback(() => setMenu(null), []);

  const reload = useCallback(async () => {
    if (!repoId || !fileId) {
      setDetail(null);
      setIconPath(null);
      setCoverPath(null);
      setCoverCandidates([]);
      setExeCandidates([]);
      return;
    }
    setError(null);
    try {
      const next = await programGet(repoId, fileId);
      setDetail(next);
      // 图标（缓存 WebP）与封面（用户指定的原图）**分开取**（F1）。
      // 混在一起正是 D-3 的成因：两个分支返回同一个 `iconPath`，"设了封面也不变"。
      const [icon, cover, exe] = await Promise.all([
        programIcon(repoId, fileId),
        programCover(repoId, fileId),
        programExeCandidates(repoId, fileId),
      ]);
      setIconPath(icon.path);
      setCoverPath(cover.path);
      setCoverCandidates(cover.candidates);
      setExeCandidates(exe.candidates);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [repoId, fileId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // `program.launched` / `program.exited`：撤掉 / 挂上「运行中」。
  useEffect(() => {
    if (!fileId) return;
    let disposed = false;
    const unlisten: Array<() => void> = [];
    void (async () => {
      const { listenHp } = await import("../../shared/events");
      const a = await listenHp<{ fileId: string }>("program.launched", (event) => {
        if (event.payload.fileId === fileId) setRunning(true);
      });
      const b = await listenHp<{ fileId: string }>("program.exited", (event) => {
        if (event.payload.fileId === fileId) {
          setRunning(false);
          void reload();
        }
      });
      if (disposed) {
        a();
        b();
      } else {
        unlisten.push(a, b);
      }
    })();
    return () => {
      disposed = true;
      for (const off of unlisten) off();
    };
  }, [fileId, reload]);

  /**
   * 启动（R7 的第 6 块）：**主按钮永远显示**。
   *
   * 未设主 exe 时按钮**仍可点**——点击后后端返回 `run === null` + 候选，
   * 这里就地展开候选列表（规划 §8.3 第 6 行）。这不是错误路径。
   */
  const launch = useCallback(
    async (index = 0) => {
      if (!repoId || !fileId || busy) return;
      setBusy(true);
      setError(null);
      try {
        const outcome = await programLaunch({ repoId, fileId, launchIndex: index });
        if (outcome.run === null) {
          setLaunchCandidates(outcome.candidates);
        } else {
          setLaunchCandidates(null);
          setRunning(true);
          // 启动次数立刻变了：刷新一次统计（时长要等 `program.exited`）。
          await reload();
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [repoId, fileId, busy, reload],
  );

  const saveEdit = useCallback(async () => {
    if (!repoId || !fileId || editing === null) return;
    setBusy(true);
    try {
      const patch =
        editing === "version"
          ? { version: editValue }
          : editing === "description"
            ? { description: editValue }
            : { displayName: editValue };
      const next = await programUpdate(repoId, fileId, patch);
      setDetail(next);
      setEditing(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [repoId, fileId, editing, editValue]);

  const stats = useMemo(() => (detail === null ? null : runStatsParts(detail.stats)), [detail]);

  /**
   * F2：设主 exe（`program.update` 的 `exeRelativePath`）。
   *
   * 空串 = 清空（走 `clear` 而不是空串：三态里"空串"与"清空"不是一回事）。
   */
  const setMainExe = useCallback(
    async (path: string) => {
      if (!repoId || !fileId) return;
      setBusy(true);
      setError(null);
      try {
        const next = await programUpdate(
          repoId,
          fileId,
          path.trim().length > 0
            ? { exeRelativePath: path }
            : { clear: ["exeRelativePath"] },
        );
        setDetail(next);
        // 主 exe 变了，候选的第一项也变（下拉要显示新的当前值）。
        const exe = await programExeCandidates(repoId, fileId);
        setExeCandidates(exe.candidates);
        setLaunchCandidates(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [repoId, fileId],
  );

  /**
   * F3：把某个候选**加进备用启动项**（`altLaunches` 整体替换）。
   *
   * 不复用主 exe 之外的东西：备用项是"另一个能启动的 exe"，主 exe 本身不重复加入
   * （后端也会按 `path` 去重）。
   */
  const addAltLaunch = useCallback(
    async (path: string) => {
      if (!repoId || !fileId || detail === null) return;
      const existing = detail.launches.filter((it) => it.path !== detail.item.exe_relative_path);
      if (existing.some((it) => it.path === path)) return;
      setBusy(true);
      setError(null);
      try {
        const next = await programUpdate(repoId, fileId, {
          altLaunches: [...existing.map((it) => ({ path: it.path, label: it.label })), { path }],
        });
        setDetail(next);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [repoId, fileId, detail],
  );

  /** F3：从备用启动项里去掉一个（同样是**整体替换**）。 */
  const removeAltLaunch = useCallback(
    async (path: string) => {
      if (!repoId || !fileId || detail === null) return;
      const existing = detail.launches.filter(
        (it) => it.path !== detail.item.exe_relative_path && it.path !== path,
      );
      setBusy(true);
      setError(null);
      try {
        const next = await programUpdate(repoId, fileId, {
          altLaunches: existing.map((it) => ({ path: it.path, label: it.label })),
        });
        setDetail(next);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [repoId, fileId, detail],
  );

  /** F6：设为封面（只改索引，不碰磁盘）。空串 = 清除封面。 */
  const applyCover = useCallback(
    async (fileName: string) => {
      if (!repoId || !fileId) return;
      setBusy(true);
      setError(null);
      try {
        const next = await programSetCover(repoId, fileId, fileName);
        setDetail(next);
        const cover = await programCover(repoId, fileId);
        setCoverPath(cover.path);
        setCoverCandidates(cover.candidates);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [repoId, fileId],
  );

  /** F7：取消登记（此前只在程序预览的右键里）。 */
  const unregister = useCallback(async () => {
    if (!repoId || !fileId) return;
    const ok = await app.askConfirm({
      title: t("program.menu.unregister"),
      message: t("program.unregister.confirm"),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      await programUnregister(repoId, fileId);
      // 取消登记之后这个程序行就没了：清掉全局选中，面板回到空态。
      app.setSelectedFile(null);
      app.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [repoId, fileId, app, t]);

  /** 「在资源管理器中打开」——**只读索引，不改磁盘**（裁决 8 的替代动作）。 */
  const reveal = useCallback(async () => {
    if (!repoId || !fileId) return;
    try {
      await programReveal(repoId, fileId);
    } catch (e) {
      app.status(e instanceof Error ? e.message : String(e), "error");
    }
  }, [repoId, fileId, app]);

  /**
   * 增删一个**标记**（`file_marks`；固定清单、蓝图按 id 分派）。
   *
   * 与 tag 是**两套独立的读写**（裁决 2）：这里走 `file.setMarks` 的 `add`/`remove`，
   * 绝不写 `file_tags`；tag 的增删走 `tag.*` 那一族（见 `ProgramTagBlock`）。
   *
   * 写路径本身在 `programProfileOps.ts` 的 `writeProgramMark`——它**只拿得到**
   * `fileSetMarks`，因此"打标记顺手写 tag 表"这件事在类型上就写不出来。
   */
  const toggleMark = useCallback(
    async (mark: string) => {
      if (!repoId || !fileId || detail === null) return;
      setMenu(null);
      const has = detail.marks.includes(mark);
      setBusy(true);
      try {
        await writeProgramMark(
          { fileSetMarks },
          { repoId, fileId },
          mark,
          !has,
        );
        await reload();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [repoId, fileId, detail, reload],
  );

  if (fileId === null || detail === null) {
    return (
      <div className="pf-panel" data-style={style}>
        <div className="pf-empty">{t("program.profile.noSelection")}</div>
      </div>
    );
  }

  /**
   * F1：封面源（**三级回落**，与图标彻底分开）。
   *
   * 1. `program.cover` 的原图（用户指定的那张脸）——**这是 D-3 之前完全走不到的一档**；
   * 2. `program.icon` 的缓存 WebP（从 exe 或目录图生成）；
   * 3. `null` → 前端画文字封面。
   */
  const coverSrc =
    coverPath !== null
      ? assetUrl(coverPath)
      : iconPath !== null
        ? assetUrl(iconPath)
        : null;

  /** F5：标记候选从 `BLUEPRINT_MARK_TREE` 派生（一处真值）。 */
  const markChoices = useMemo(() => programMarkChoices(), []);

  /** F3：主 exe 之外的启动项（= 备用项）。 */
  const altLaunches = useMemo(
    () => detail.launches.filter((it) => it.path !== detail.item.exe_relative_path),
    [detail],
  );

  return (
    <div className="pf-panel" data-style={style}>
      <div className="pf-actions">
        <button className="pf-btn" onClick={() => void reveal()}>
          {t("program.menu.revealInExplorer")}
        </button>
        <button
          className="pf-btn"
          onClick={() => void reload()}
          disabled={busy}
          title={t("program.profile.refresh")}
        >
          {t("program.profile.refresh")}
        </button>
        {/* F7：取消登记（此前只在程序预览的右键里）。 */}
        <button className="pf-btn danger" onClick={() => void unregister()} disabled={busy}>
          {t("program.menu.unregister")}
        </button>
      </div>

      {error !== null && <div className="pf-error">{error}</div>}

      <div className="pf-hero">
        {/* ① 封面：`program.cover` 的原图 > 图标 > **文字封面**（恒可画，不存在空态）。
            F6：右键给「设为封面 / 清除封面」（候选 = 程序目录里的图片）。 */}
        <div
          className="pf-cover"
          onContextMenu={(e) => {
            e.preventDefault();
            openCoverMenu(e.clientX, e.clientY);
          }}
          title={t("program.profile.coverHint")}
        >
          {coverSrc !== null ? (
            <img src={coverSrc} alt="" draggable={false} className="pf-cover-img" />
          ) : (
            <TextCover name={detail.item.name} size={180} />
          )}
        </div>

        <div className="pf-info">
          {/* ② 程序名：显示名 > 目录名；纯空白回落 `—`，且**可编辑**。 */}
          {editing === "name" ? (
            <input
              className="pf-edit"
              autoFocus
              value={editValue}
              onChange={(e) => setEditValue(e.currentTarget.value)}
              onBlur={() => void saveEdit()}
              onKeyDown={(e) => {
                if (e.key === "Enter") void saveEdit();
                if (e.key === "Escape") setEditing(null);
              }}
            />
          ) : (
            <h1
              className="pf-name"
              title={t("program.profile.editName")}
              onDoubleClick={() => {
                setEditing("name");
                setEditValue(detail.item.name);
              }}
            >
              {orPlaceholder(detail.item.name)}
            </h1>
          )}

          {/* ③ 版本：手填 > 目录名抽出 > `—`；可编辑。 */}
          {editing === "version" ? (
            <input
              className="pf-edit"
              autoFocus
              value={editValue}
              onChange={(e) => setEditValue(e.currentTarget.value)}
              onBlur={() => void saveEdit()}
              onKeyDown={(e) => {
                if (e.key === "Enter") void saveEdit();
                if (e.key === "Escape") setEditing(null);
              }}
            />
          ) : (
            <div
              className="pf-version"
              title={t("program.profile.editVersion")}
              onDoubleClick={() => {
                setEditing("version");
                setEditValue(detail.item.version ?? "");
              }}
            >
              {orPlaceholder(detail.item.version)}
            </div>
          )}

          {/* ⑥ 启动：主按钮**永远显示**；未设主 exe 时可点并就地展开候选。 */}
          <div className="pf-launch">
            <button className="pf-launch-btn" onClick={() => void launch(0)} disabled={busy}>
              {running ? t("program.profile.running") : t("program.profile.launch")}
            </button>
            {/* F2：**常驻**的「启动文件」下拉（此前只能靠"启动失败"来补，而那条路是死代码 D-1）。
                选中即 `program.update({ exeRelativePath })`。 */}
            <div className="pf-launch-main">
              <span className="pf-launch-label">{t("program.profile.exe")}</span>
              <select
                className="pf-select"
                value={detail.item.exe_relative_path ?? ""}
                onChange={(e) => void setMainExe(e.currentTarget.value)}
                disabled={busy}
                title={t("program.profile.exeHint")}
              >
                {/* 未设置时给一条空值项：下拉框必须能表达"当前没设"。 */}
                <option value="">{t("program.profile.noExeSet")}</option>
                {exeCandidates.map((item) => (
                  <option key={item.path} value={item.path}>
                    {item.label}
                  </option>
                ))}
              </select>
              {/* F3：加一个备用启动项（`Game_CN.exe` / `Game_JP.exe` 这类同名不同用途的）。 */}
              <button
                className="pf-link"
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  openAltMenu(rect.left, rect.bottom);
                }}
                disabled={busy}
                title={t("program.profile.addAltHint")}
              >
                {t("program.profile.addAlt")}
              </button>
            </div>
            {launchCandidates !== null && launchCandidates.length > 0 && (
              <div className="pf-launch-alt">
                {launchCandidates.map((item, index) => (
                  <button
                    key={item.path}
                    className="pf-btn"
                    onClick={() => void launch(index)}
                    disabled={busy}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}
            {/* F3：备用启动项（`alt_launches_json` 此前无写入口，缺陷 D-2）。 */}
            {altLaunches.length > 0 && (
              <div className="pf-launch-alt">
                {altLaunches.map((item) => (
                  <span key={item.path} className="pf-alt-chip">
                    <button
                      className="pf-alt-run"
                      onClick={() => void launch(detail.launches.indexOf(item))}
                      disabled={busy}
                      title={item.path}
                    >
                      {item.label}
                    </button>
                    <button
                      className="pf-alt-x"
                      onClick={() => void removeAltLaunch(item.path)}
                      disabled={busy}
                      title={t("program.profile.removeAlt")}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
            {detail.launches.length === 0 && launchCandidates === null && (
              <div className="pf-launch-hint">{t("program.profile.noExe")}</div>
            )}
          </div>

          {/* ④ 简介：缺值 `—`（**不省略该行**）。
              F4：**折叠与编辑分开**——「展开 / 收起」按钮 + 编辑铅笔按钮。
              此前"双击改"与"单击折"会挂在同一个元素上互相打架。 */}
          {editing === "description" ? (
            <textarea
              className="pf-edit pf-desc-edit"
              autoFocus
              value={editValue}
              onChange={(e) => setEditValue(e.currentTarget.value)}
              onBlur={() => void saveEdit()}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void saveEdit();
                if (e.key === "Escape") setEditing(null);
              }}
            />
          ) : (
            <div className="pf-desc-row">
              <p className={`pf-desc${descExpanded ? " expanded" : ""}`}>
                {orPlaceholder(detail.description)}
              </p>
              <div className="pf-desc-actions">
                {/* 只有在**可能被折**的时候才给「展开」（短简介不需要这个按钮）。 */}
                {(detail.description ?? "").trim().length > 60 && (
                  <button
                    className="pf-link"
                    onClick={() => setDescExpanded((v) => !v)}
                  >
                    {descExpanded
                      ? t("program.profile.collapseDesc")
                      : t("program.profile.expandDesc")}
                  </button>
                )}
                <button
                  className="pf-link"
                  onClick={() => {
                    setEditing("description");
                    setEditValue(detail.description ?? "");
                  }}
                  title={t("program.profile.editDescription")}
                >
                  {t("program.profile.edit")}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ⑤ tag 与标记：**两块，不是一块**（裁决 2）。各自整块收起。 */}
      <div className="pf-blocks">
        {/* tag 块：`file_tags`。增删走 `tag.add` / `tag.remove`，候选来自仓库 tag 词库。 */}
        <ProgramTagBlock
          repoId={repoId}
          fileId={fileId}
          tags={detail.tags}
          onChanged={reload}
          onError={setError}
          menu={menuKind === "tags" ? menu : null}
          onOpenMenu={openTagMenu}
          onCloseMenu={closeMenu}
        />

        {/* 标记块：`file_marks`。增删走 `file.setMarks`（固定清单）。 */}
        <section className="pf-block" data-block="marks">
          <h2 className="pf-block-title">{t("program.profile.marks")}</h2>
          {detail.marks.length === 0 ? (
            <span className="pf-collapsed">{t("program.profile.marksEmpty")}</span>
          ) : (
            <div className="pf-chips">
              {detail.marks.map((mark) => (
                <span key={mark} className="pf-chip pf-chip-mark">
                  {t(`blueprint.mark.${mark}` as TranslationKey)}
                </span>
              ))}
            </div>
          )}
          <div className="pf-block-actions">
            <button
              className="pf-btn"
              onClick={() => openMarkMenu(window.innerWidth / 2, 120)}
            >
              {t("program.profile.addMark")}
            </button>
          </div>
        </section>
      </div>

      {/* ⑦ 运行统计：`showStats` 关掉即整块不渲染。 */}
      {showStats && stats !== null && (
        <section className="pf-stats">
          <span className="pf-stat">
            {t("program.profile.launchCount")}：{stats.launches}
          </span>
          <span className="pf-stat">
            {t("program.profile.totalRun")}：{stats.duration}
          </span>
          <span className="pf-stat">
            {t("program.profile.lastLaunched")}：{stats.last}
          </span>
        </section>
      )}

      {/* 标记菜单：**只在标记块打开时**渲染（tag 菜单在 `ProgramTagBlock` 里）。 */}
      {menu !== null && menuKind === "marks" && (
        <ContextMenu x={menu.x} y={menu.y}>
          {/* F5：标记是**固定清单**，候选从 `BLUEPRINT_MARK_TREE` 的 `程序` 分支派生
              （不再写死三个串——两处真值必然漂移，而漂移不会被任何门禁发现）。 */}
          {markChoices.map((mark) => (
            <button
              key={mark}
              className="menu-item"
              onClick={() => void toggleMark(mark)}
            >
              {detail.marks.includes(mark) ? "✓ " : ""}
              {t(`blueprint.mark.${mark}` as TranslationKey)}
            </button>
          ))}
        </ContextMenu>
      )}

      {/* F6：封面菜单（右键封面）。候选 = 程序目录里的图片。 */}
      {menu !== null && menuKind === "cover" && (
        <ContextMenu x={menu.x} y={menu.y}>
          {coverCandidates.length === 0 && (
            <div className="menu-item muted">{t("program.profile.noCoverCandidates")}</div>
          )}
          {coverCandidates.map((name) => (
            <button
              key={name}
              className="menu-item"
              onClick={() => {
                setMenu(null);
                void applyCover(name);
              }}
            >
              {detail.cover_file_name === name ? "✓ " : ""}
              {name}
            </button>
          ))}
          {detail.cover_file_name !== null && (
            <button
              className="menu-item"
              onClick={() => {
                setMenu(null);
                void applyCover("");
              }}
            >
              {t("program.profile.clearCover")}
            </button>
          )}
        </ContextMenu>
      )}

      {/* F3：把某个 exe 加进备用启动项（挂在「启动文件」下拉旁的入口）。 */}
      {menu !== null && menuKind === "alts" && (
        <ContextMenu x={menu.x} y={menu.y}>
          {exeCandidates
            .filter(
              (item) =>
                item.path !== detail.item.exe_relative_path &&
                !altLaunches.some((alt) => alt.path === item.path),
            )
            .map((item) => (
              <button
                key={item.path}
                className="menu-item"
                onClick={() => {
                  setMenu(null);
                  void addAltLaunch(item.path);
                }}
              >
                {item.label}
              </button>
            ))}
        </ContextMenu>
      )}
    </div>
  );
}

/**
 * 程序可添加的**标记**候选从 `BLUEPRINT_MARK_TREE` 派生（F5）——见 [`programMarkChoices`]。
 *
 * 旧版在这里写死 `["program", "game", "tool"]`。真值现在只有一处：那棵树。
 */
