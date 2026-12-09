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
 */

import { useCallback, useEffect, useMemo, useState, type JSX } from "react";

import { panelSettingStorageKey } from "@hamster-pouch/config";

import { useApp } from "../../core/AppContext";
import type { PanelRenderCtx } from "../../core/panelRegistry";
import type { TranslationKey } from "../../i18n";

import {
  fileSetMarks,
  programGet,
  programIcon,
  programLaunch,
  programReveal,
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
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 未设置主 exe 时就地展开的候选（`program.launch` 的 `candidates`）。 */
  const [launchCandidates, setLaunchCandidates] = useState<ProgramLaunchItem[] | null>(null);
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
  const [menuKind, setMenuKind] = useState<"tags" | "marks">("marks");

  /**
   * 两个候选菜单的开关（tag 块与标记块各一个，**互斥**）。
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
  const closeMenu = useCallback(() => setMenu(null), []);

  const reload = useCallback(async () => {
    if (!repoId || !fileId) {
      setDetail(null);
      setIconPath(null);
      return;
    }
    setError(null);
    try {
      const next = await programGet(repoId, fileId);
      setDetail(next);
      // 图标单独取一次（`program.icon` 会按需生成并落缓存）。
      const icon = await programIcon(repoId, fileId);
      setIconPath(icon.path);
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

  const coverSrc =
    detail.cover_file_name !== null && iconPath !== null
      ? // 封面优先：`programs.cover_file_name` 由用户在档案里指定；这里用目录图标的
        // 同一套 `assetUrl` 入口（`check-media-url` 禁止面板内直接 convertFileSrc）。
        assetUrl(iconPath)
      : iconPath !== null
        ? assetUrl(iconPath)
        : null;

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
      </div>

      {error !== null && <div className="pf-error">{error}</div>}

      <div className="pf-hero">
        {/* ① 封面：`coverFileName` > 主 exe 图标 > **文字封面**（恒可画，不存在空态）。 */}
        <div className="pf-cover">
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
            {detail.launches.length === 0 && launchCandidates === null && (
              <div className="pf-launch-hint">{t("program.profile.noExe")}</div>
            )}
          </div>

          {/* ④ 简介：缺值 `—`（**不省略该行**）；可编辑。 */}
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
            <p
              className="pf-desc"
              title={t("program.profile.editDescription")}
              onDoubleClick={() => {
                setEditing("description");
                setEditValue(detail.description ?? "");
              }}
            >
              {orPlaceholder(detail.description)}
            </p>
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
          {/* 标记是**固定清单**：候选由清单渲染，不手写（D262 裁决 5 的连带项）。 */}
          {MARK_CHOICES.map((mark) => (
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
    </div>
  );
}

/**
 * 程序可添加的**标记**候选（固定清单的子集）。
 *
 * 只列与"程序"有关的那几项：`program` 是默认值，`game` / `tool` 是它的两个细分
 * （D262 裁决 5 的连带项）。**不列** media / image / … 那几项——给一个程序打
 * "音频"标记没有语义。
 */
const MARK_CHOICES = ["program", "game", "tool"] as const;
