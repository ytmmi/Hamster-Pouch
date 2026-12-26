/**
 * 程序档案面板（`programprofile`）：重写版。
 *
 * - **模块化拆解**：头图与直编标题/版本（`ProgramHero`）、启动与备用项（`ProgramLaunchSection`）、
 *   直编简介（`ProgramMetaSection`）、Tag 与标记双区块（`ProgramTagBlock` + 树派生标记）、
 *   运行统计（`ProgramStatsSection`）各成独立模块。
 * - **点击即直编**：显示名、版本、简介支持点击行内编辑，失焦/回车保存、Esc 取消。
 * - **全局运行态同步**：复用 `core/programStore` 的 `runningIds` 与退出回刷，
 *   并在工具条提供「上移一级」「取消登记」「取消登记并忽略」操作。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { BLUEPRINT_MARK_TREE } from "@hamster-pouch/config";

import { useApp } from "../../core/AppContext";
import { useAlbumStore } from "../../core/albumStore";
import { useAllMarks } from "../../core/markStore";
import { usePanelMarks } from "../../core/panelMarksStore";
import type { PanelRenderCtx } from "../../core/panelRegistry";
import { markProgramRunning, patchProgramItem, removeProgramItem, useProgramStore } from "../../core/programStore";
import {
  effectiveMarksForObject,
  inheritedMarksForObject,
  toProgramRootPrefixes,
} from "../../shared/markInheritance";
import { markLabel } from "../blueprintLabels";
import { ObjectMarkMenuTree } from "../markMenu";

import {
  fileSetMarks,
  programCover,
  programExeCandidates,
  programGet,
  programIcon,
  programLaunch,
  programPromoteParent,
  programReveal,
  programSetCover,
  programSetCustomCover,
  programUnregister,
  programUpdate,
} from "../../shared/api";
import { ContextMenu } from "../../menu/ContextMenu";
import { useDismissableLayer } from "../../menu/useDismissableLayer";
import { usePanelForeground } from "../../shared/panelForeground";
import { usePanelSettingValue, usePanelSwitch } from "../../shared/settingValue";
import { ProgramTagBlock } from "./ProgramTagBlock";
import { ProgramHero } from "./ProgramHero";
import { ProgramLaunchSection } from "./ProgramLaunchSection";
import { ProgramMetaSection } from "./ProgramMetaSection";
import { ProgramStatsSection } from "./ProgramStatsSection";
import { writeProgramMark } from "./programProfileOps";
import { normalizeProgramStyle, PROGRAM_STYLE_SETTING_KEY } from "./programStyle";
import type { ProgramDetail, ProgramLaunchItem } from "../../shared/types";

export const PROGRAM_PROFILE_PANEL_ID = "programprofile";

/** 从 `BLUEPRINT_MARK_TREE` 的 `程序` 分支派生标记候选（唯一真值源）。 */
export function programMarkChoices(): string[] {
  const branch = BLUEPRINT_MARK_TREE.find((node) => node.id === "program");
  if (!branch) return ["program"];
  return [branch.id, ...(branch.children ?? []).map((child) => child.id)];
}

export function ProgramProfilePanel({ api }: { api: PanelRenderCtx["api"] }): JSX.Element {
  const app = useApp();
  const foreground = usePanelForeground(api);
  const { t } = app;
  const repoId = app.repoId;
  const settingStyle = usePanelSettingValue(PROGRAM_PROFILE_PANEL_ID, PROGRAM_STYLE_SETTING_KEY, api);
  const style = normalizeProgramStyle(settingStyle);
  const showStats = usePanelSwitch(PROGRAM_PROFILE_PANEL_ID, "showStats", { api, fallback: true });
  const store = useProgramStore(repoId, app.refreshKey);
  const albumStore = useAlbumStore(repoId, app.refreshKey);
  const { marks: panelMarks, persist: persistPanelMarks } = usePanelMarks(repoId);
  const allRegisteredMarks = useAllMarks();
  const programRootPrefixes = useMemo(
    () => toProgramRootPrefixes(store.roots),
    [store.roots],
  );

  const fileId = app.selectedFile?.media_type === "program" ? app.selectedFile.id : null;
  const running = fileId !== null && store.runningIds.has(fileId);
  const prevRunningRef = useRef(false);

  const [detail, setDetail] = useState<ProgramDetail | null>(null);
  const [iconPath, setIconPath] = useState<string | null>(null);
  const [iconRev, setIconRev] = useState(0);
  const [coverPath, setCoverPath] = useState<string | null>(null);
  const [coverCandidates, setCoverCandidates] = useState<string[]>([]);
  const [exeCandidates, setExeCandidates] = useState<ProgramLaunchItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [launchCandidates, setLaunchCandidates] = useState<ProgramLaunchItem[] | null>(null);
  const reloadTokenRef = useRef(0);
  const menuRef = useRef<HTMLDivElement>(null);

  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [menuKind, setMenuKind] = useState<"marks" | "cover" | "alts">("marks");

  const openMarkMenu = useCallback((x: number, y: number) => {
    setMenuKind("marks");
    setMenu({ x, y });
  }, []);
  const openCoverMenu = useCallback((x: number, y: number) => {
    setMenuKind("cover");
    setMenu({ x, y });
  }, []);
  const openAltMenu = useCallback((x: number, y: number) => {
    setMenuKind("alts");
    setMenu({ x, y });
  }, []);
  const closeMenu = useCallback(() => setMenu(null), []);
  useDismissableLayer({
    active: menu !== null,
    ownRef: menuRef,
    onDismiss: closeMenu,
  });

  const reload = useCallback(async () => {
    const token = ++reloadTokenRef.current;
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
      if (token !== reloadTokenRef.current) return;
      setDetail(next);
      const [icon, cover, exe] = await Promise.all([
        programIcon(repoId, fileId),
        programCover(repoId, fileId),
        programExeCandidates(repoId, fileId),
      ]);
      if (token !== reloadTokenRef.current) return;
      setIconPath(icon.path);
      setCoverPath(cover.path);
      setCoverCandidates(cover.candidates);
      setExeCandidates(exe.candidates);
    } catch (e) {
      if (token !== reloadTokenRef.current) return;
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [repoId, fileId]);

  useEffect(() => {
    if (!foreground) return;
    void reload();
  }, [foreground, reload, app.refreshKey]);

  // 进程退出时刷新当前程序统计快照
  useEffect(() => {
    if (prevRunningRef.current && !running && fileId) {
      void reload();
    }
    prevRunningRef.current = running;
  }, [running, fileId, reload]);

  // 与程序预览的重命名保持同步
  const storeName = fileId
    ? store.items.find((item) => item.file_id === fileId)?.name ?? null
    : null;
  useEffect(() => {
    if (storeName === null) return;
    setDetail((prev) => {
      if (!prev || prev.item.name === storeName) return prev;
      return { ...prev, item: { ...prev.item, name: storeName } };
    });
  }, [storeName]);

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
          markProgramRunning(fileId, true);
          // 启动后只刷新档案统计，避免重复触发图标/封面/候选的磁盘枚举
          const next = await programGet(repoId, fileId);
          setDetail(next);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [repoId, fileId, busy],
  );

  const saveField = useCallback(
    async (field: "displayName" | "version" | "description", value: string) => {
      if (!repoId || !fileId) return;
      setBusy(true);
      setError(null);
      try {
        const patch =
          field === "displayName"
            ? { displayName: value }
            : field === "version"
              ? { version: value }
              : { description: value };
        const next = await programUpdate(repoId, fileId, patch);
        setDetail(next);
        patchProgramItem(fileId, {
          name: next.item.name,
          version: next.item.version,
        });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [repoId, fileId],
  );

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
        const [exe, icon] = await Promise.all([
          programExeCandidates(repoId, fileId),
          programIcon(repoId, fileId, true),
        ]);
        patchProgramItem(fileId, {
          exe_relative_path: next.item.exe_relative_path,
          icon_status: icon.status,
        });
        setIconPath(icon.path);
        setIconRev((r) => r + 1);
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

  const altLaunches = useMemo(() => (detail ? detail.launches.slice(1) : []), [detail]);

  const addAltLaunch = useCallback(
    async (path: string) => {
      if (!repoId || !fileId || !detail) return;
      if (altLaunches.some((item) => item.path === path)) return;
      setBusy(true);
      setError(null);
      try {
        const nextAlts = [...altLaunches.map((a) => ({ path: a.path, label: a.label })), { path }];
        const next = await programUpdate(repoId, fileId, { altLaunches: nextAlts });
        setDetail(next);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [repoId, fileId, detail, altLaunches],
  );

  const removeAltLaunch = useCallback(
    async (path: string) => {
      if (!repoId || !fileId || !detail) return;
      setBusy(true);
      setError(null);
      try {
        const nextAlts = altLaunches
          .filter((a) => a.path !== path)
          .map((a) => ({ path: a.path, label: a.label }));
        const next = await programUpdate(
          repoId,
          fileId,
          nextAlts.length > 0 ? { altLaunches: nextAlts } : { clear: ["altLaunches"] },
        );
        setDetail(next);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [repoId, fileId, detail, altLaunches],
  );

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

  const applyCustomCover = useCallback(
    async (sourcePath: string) => {
      if (!repoId || !fileId) return;
      setBusy(true);
      setError(null);
      try {
        const next = await programSetCustomCover(repoId, fileId, sourcePath);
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

  const pickCoverFile = useCallback(async () => {
    if (busy) return;
    const picked = await openDialog({
      multiple: false,
      directory: false,
      title: t("program.profile.pickCoverFile"),
      filters: [
        {
          name: t("program.profile.coverImageFilter"),
          extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif", "svg", "ico"],
        },
      ],
    });
    if (typeof picked === "string" && picked) {
      setMenu(null);
      await applyCustomCover(picked);
    }
  }, [busy, t, applyCustomCover]);

  const inheritedMarks = useMemo(() => {
    if (!detail) return [] as string[];
    if (app.albumId) {
      return inheritedMarksForObject(panelMarks, {
        kind: "album",
        albumId: app.albumId,
        albumById: albumStore.albumById,
      });
    }
    return inheritedMarksForObject(panelMarks, {
      kind: "source",
      sourceId: detail.item.source_id,
      relativePath: detail.item.dir_relative_path,
      isProgramDir: true,
      programRoots: programRootPrefixes,
    });
  }, [detail, app.albumId, panelMarks, albumStore.albumById, programRootPrefixes]);

  const effectiveMarks = useMemo(
    () => (detail ? effectiveMarksForObject(detail.marks, inheritedMarks) : []),
    [detail, inheritedMarks],
  );

  const toggleMark = useCallback(
    async (mark: string, nextOn: boolean) => {
      if (!repoId || !fileId || !detail) return;
      if (!nextOn && inheritedMarks.includes(mark)) return;
      try {
        await writeProgramMark({ fileSetMarks }, { repoId, fileId }, mark, nextOn);
        const nextMarks = nextOn
          ? detail.marks.includes(mark)
            ? detail.marks
            : [...detail.marks, mark]
          : detail.marks.filter((m) => m !== mark);
        patchProgramItem(fileId, { marks: nextMarks });
        await reload();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [repoId, fileId, detail, inheritedMarks, reload],
  );

  const promoteParent = useCallback(async () => {
    if (!repoId || !fileId || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await programPromoteParent(repoId, fileId);
      app.setSelectedFile({
        id: res.file_id,
        source_id: detail?.item.source_id ?? "",
        relative_path: "",
        media_type: "program",
        marks: detail?.marks ?? [],
        size: 0,
        mtime: "",
        width: null,
        height: null,
      });
      app.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [repoId, fileId, busy, detail, app]);

  const unregister = useCallback(
    async (ignore: boolean) => {
      if (!repoId || !fileId || busy) return;
      if (!ignore && !window.confirm(t("program.unregister.confirm"))) return;
      setBusy(true);
      setError(null);
      try {
        await programUnregister(repoId, fileId, ignore);
        removeProgramItem(fileId);
        app.setSelectedFile(null);
        app.refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [repoId, fileId, busy, t, app],
  );

  if (!repoId || !fileId) {
    return (
      <div className="panel pf-panel" data-style={style}>
        <div className="pf-empty">{t("program.profile.noSelection")}</div>
      </div>
    );
  }

  if (detail === null) {
    return (
      <div className="panel pf-panel" data-style={style}>
        {error ? (
          <div className="pf-error">{error}</div>
        ) : (
          <div className="pf-empty">{t("program.preview.loading")}</div>
        )}
      </div>
    );
  }

  return (
    <div className="panel pf-panel" data-style={style}>
      <div className="pf-toolbar">
        <span className="pf-title-bar">{t("panel.programprofile")}</span>
        <div className="pf-toolbar-actions">
          <button
            type="button"
            className="pf-btn"
            onClick={() => void reload()}
            disabled={busy}
          >
            {t("program.profile.refresh")}
          </button>
          <button
            type="button"
            className="pf-btn"
            onClick={() => void programReveal(repoId, fileId)}
            disabled={busy}
          >
            {t("program.menu.revealInExplorer")}
          </button>
          {detail.item.dir_relative_path.includes("/") && (
            <button
              type="button"
              className="pf-btn"
              onClick={() => void promoteParent()}
              disabled={busy}
            >
              {t("program.menu.promoteParent")}
            </button>
          )}
          <span className="pf-toolbar-sep" aria-hidden="true" />
          <button
            type="button"
            className="pf-btn danger"
            onClick={() => void unregister(false)}
            disabled={busy}
          >
            {t("program.menu.unregister")}
          </button>
          <button
            type="button"
            className="pf-btn danger"
            onClick={() => void unregister(true)}
            disabled={busy}
          >
            {t("program.menu.unregisterIgnore")}
          </button>
        </div>
      </div>

      {error && (
        <div className="pf-error">
          <span>{error}</span>
          <button
            type="button"
            className="pf-error-close"
            onClick={() => setError(null)}
            aria-label="Close"
          >
            ✕
          </button>
        </div>
      )}

      <div className="pf-hero">
        <ProgramHero
          name={detail.item.name}
          dirRelativePath={detail.item.dir_relative_path}
          version={detail.item.version}
          engine={detail.engine}
          coverPath={coverPath}
          iconPath={iconPath}
          iconRev={iconRev}
          busy={busy}
          onSaveName={(v) => saveField("displayName", v)}
          onSaveVersion={(v) => saveField("version", v)}
          onOpenCoverMenu={openCoverMenu}
          onDropCustomCover={applyCustomCover}
          onError={setError}
        />

        <div className="pf-info">
          <ProgramLaunchSection
            running={running}
            busy={busy}
            mainExe={detail.item.exe_relative_path}
            launches={detail.launches}
            exeCandidates={exeCandidates}
            launchCandidates={launchCandidates}
            onLaunch={launch}
            onSetMainExe={setMainExe}
            onRemoveAltLaunch={removeAltLaunch}
            onOpenAltMenu={openAltMenu}
          />

          <ProgramMetaSection
            description={detail.description}
            busy={busy}
            onSaveDescription={(v) => saveField("description", v)}
          />
        </div>
      </div>

      <div className="pf-blocks">
        <ProgramTagBlock
          repoId={repoId}
          fileId={fileId}
          tags={detail.tags}
          onChanged={reload}
          onSynced={app.refresh}
          onError={setError}
        />

        <section className="pf-block" data-block="marks">
          <h2 className="pf-block-title">{t("program.profile.marks")}</h2>
          {effectiveMarks.length === 0 ? (
            <span className="pf-collapsed">{t("program.profile.marksEmpty")}</span>
          ) : (
            <div className="pf-chips">
              {effectiveMarks.map((mark) => {
                const locked = inheritedMarks.includes(mark);
                return (
                  <span
                    key={mark}
                    className={`pf-chip pf-chip-mark${locked ? " is-inherited" : ""}`}
                    title={locked ? t("mark.inherited") : undefined}
                  >
                    {markLabel(mark, t)}
                    {locked ? (
                      <span className="mark-menu-lock" aria-hidden="true">🔒</span>
                    ) : (
                      <button
                        type="button"
                        className="tag-pill-x"
                        title={t("tag.removeTitle")}
                        aria-label={t("tag.removeTitle")}
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation();
                          void toggleMark(mark, false);
                        }}
                      >
                        ×
                      </button>
                    )}
                  </span>
                );
              })}
            </div>
          )}
          <div className="pf-block-actions">
            <button
              type="button"
              className="pf-btn"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                openMarkMenu(rect.left, rect.bottom + 4);
              }}
            >
              {t("program.profile.addMark")}
            </button>
          </div>
        </section>
      </div>

      {showStats && <ProgramStatsSection stats={detail.stats} />}

      {menu !== null && menuKind === "marks" && (
        <div ref={menuRef}>
          <ContextMenu x={menu.x} y={menu.y}>
            <ObjectMarkMenuTree
              ownMarks={detail.marks}
              inheritedMarks={inheritedMarks}
              extraMarks={allRegisteredMarks}
              marks={panelMarks}
              onPersistMarks={persistPanelMarks}
              onToggleObjectMark={(token, nextOn) => void toggleMark(token, nextOn)}
              onClose={closeMenu}
            />
          </ContextMenu>
        </div>
      )}

      {menu !== null && menuKind === "cover" && (
        <div ref={menuRef}>
          <ContextMenu x={menu.x} y={menu.y}>
            <button
              type="button"
              className="menu-item"
              onClick={() => void pickCoverFile()}
            >
              {t("program.profile.pickCoverFile")}
            </button>
            <div className="menu-sep" />
            {coverCandidates.length === 0 && (
              <div className="menu-item muted">{t("program.profile.noCoverCandidates")}</div>
            )}
            {coverCandidates.map((name) => (
              <button
                key={name}
                type="button"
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
                type="button"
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
        </div>
      )}

      {menu !== null && menuKind === "alts" && (
        <div ref={menuRef}>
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
                  type="button"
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
        </div>
      )}
    </div>
  );
}
