/**
 * 正式 UI（app_ui）根组件 — 应用外壳（`docs/spec/panel-standard.md` 第 7.2 节 /
 * RFC 0010 决策 3、4、7）：装配 dockview、接入蓝图运行时与插件注册表、渲染顶部功能条、
 * 工作区、状态栏、进度浮窗与「全部设置」覆盖层。
 *
 * 本文件只做**装配与渲染**；其余职责各自成文件（同在 `core/` 下）：
 * - `blueprintExecutor.ts`：蓝图动作 → dockview 面板操作；
 * - `overlayHost.ts`：浮层容器渲染（登记与撤销）；
 * - `defaultWorkspaceLayout.ts` / `workspaceBootstrap.ts`：首屏布局与默认仓库装载；
 * - `panelDetach.ts`：面板脱离为独立窗口；
 * - `useShellSettings.ts` / `usePluginRegistrations.ts` / `useBlueprintRuntimeWiring.ts` /
 *   `useTaskWiring.ts`：设置、插件注册表、蓝图运行时、长任务的生命周期接线。
 */

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type JSX } from "react";
import {
  DockviewReact,
  themeDark,
  themeLight,
  type DockviewApi,
  type DockviewReadyEvent,
} from "dockview-react";
import "dockview-react/dist/styles/dockview.css";

import { listenHp } from "../shared/events";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  PANEL_MIN_SIZE,
  SETTING_KEYS,
  resolveInterfacePagesPosition,
  resolvePanelTabDoubleClickMode,
} from "@hamster-pouch/config";
import {
  currentLayerKey,
  navigateBackLayer,
  reconcileActiveBlueprint,
  subscribeBlueprintRuntime,
} from "../shared/blueprintRuntime";
import { matchesShortcut } from "../shared/shortcut";
import {
  panelHistoryScopeKey,
  popPanelHistory,
  pushPanelHistory,
  type PanelHistoryState,
} from "../shared/panelHistory";
import {
  publishStructure,
  snapshotFromDockview,
} from "../panels/blueprintStructure";

import { AppContext, AppCoreContext, useApp, type AppContextValue, type AppCoreValue } from "./AppContext";
import { ConfirmDialog } from "./ConfirmDialog";
import { InterfacePageBar } from "./InterfacePageBar";
import { useInterfacePages } from "./useInterfacePages";
import { TaskOverlay } from "./TaskOverlay";
import { SourceHealthHost } from "./SourceHealthHost";
import { blueprintEngine, type BlueprintDispatchInput } from "./blueprintEngine";
import { useBlueprintExecutor } from "./blueprintExecutor";
import { addDefaultPanels } from "./defaultWorkspaceLayout";
import { makeTranslator } from "../i18n";
import { MenuBar } from "../menu/MenuBar";
import { useAllPanelDefs, useDockComponents, panelTitle } from "./panelRegistry";
import { bindPanelDragOut, detachPanelToWindow } from "./panelDetach";
import { PanelTab, PanelTabDoubleClickProvider } from "./PanelTab";
import { resolvePanelDomTarget, togglePanelDomFullscreen } from "./panelTabFullscreen";
import { PanelTabGroupChip } from "./PanelTabGroupChip";
import {
  buildTabContextMenuItems,
  ensurePanelVisibleInTabGroup,
  installKeepForegroundOnTabGroupCollapse,
  PANEL_TAB_GROUP_COLORS,
} from "./panelTabGroups";
import { clearAllRepoScopedCaches } from "../shared/urlCache";
import { pushStatus, useStatusMessage } from "./statusStore";
import { setSelectedFileAction, setSelectedIdsAction } from "./selectionStore";
import type { FileItem, StatusType } from "../shared/types";

const SettingsApp = lazy(() =>
  import("../settings/SettingsApp").then((m) => ({ default: m.SettingsApp })),
);

const STABLE_TAB_GROUP_COLORS = [...PANEL_TAB_GROUP_COLORS];

function StatusBar({
  repoId,
  sourceId,
  selectedFile,
  panelCount,
  t,
}: {
  repoId: string | null;
  sourceId: string | null;
  selectedFile: FileItem | null;
  panelCount: number;
  t: ReturnType<typeof makeTranslator>;
}): JSX.Element {
  const statusMsg = useStatusMessage();
  return (
    <div className="app-status">
      <span className={`status-text ${statusMsg?.type ?? "info"}`}>
        {statusMsg?.text ?? t("status.ready")}
      </span>
      <span className="dim">
        {t("status.repo")}: {repoId ?? "—"} | {t("status.source")}: {sourceId ?? "—"} |{" "}
        {t("status.file")}: {selectedFile?.relative_path ?? "—"} | {t("status.panels")}:{" "}
        {panelCount}
      </span>
    </div>
  );
}
import { useBlueprintRuntimeWiring } from "./useBlueprintRuntimeWiring";
import { useConfirm } from "./useConfirm";
import { useOverlayHost } from "./overlayHost";
import { usePluginRegistrations } from "./usePluginRegistrations";
import { useHostSettingValue, useHostSwitch } from "../shared/settingValue";
import { useShellSettings } from "./useShellSettings";
import { resolveRepoChangedId, useMcpUiBridge } from "./useMcpUiBridge";
import { useTaskWiring } from "./useTaskWiring";
import { bootstrapDefaultRepo } from "./workspaceBootstrap";
import { appInfo } from "../shared/api";

/**
 * 垂直「界面页」标签条宿主（D124）。
 *
 * 为什么必须是**独立组件**而不是直接在 `AppUiApp` 里调 hook：`useInterfacePages`
 * 依赖 `useApp()`（仓库 id / 状态栏 / dockview 实例），而 `AppUiApp` 本身在
 * `AppContext.Provider` **外面**——在这里调会抛"必须在 Provider 内使用"。
 * 拆成子组件后，它天然落在 Provider 之内，也能顺带把"关闭时不挂载"表达成条件渲染
 * （关闭期间不读库、不订阅运行时）。
 */
function InterfacePagesHost({ position }: { position: "left" | "right" }): JSX.Element {
  const { t } = useApp();
  const pages = useInterfacePages();
  return (
    <InterfacePageBar
      layers={pages.layers}
      current={pages.currentLayer}
      state={pages.state}
      position={position}
      onSwitch={pages.switchTo}
      onCreatePage={pages.createPage}
      onCreateGroupWithPage={(layerKey, name, colorIndex) =>
        void pages.createGroupWithPage(layerKey, name, colorIndex)
      }
      onRenameGroup={pages.renameGroup}
      onMovePage={pages.movePage}
      onToggleCollapsed={pages.toggleCollapsed}
      onReorderPage={pages.reorderPage}
      onDropOnPage={pages.dropOnPage}
      onDropOnGroup={pages.dropOnGroup}
      onDropToUngrouped={pages.dropToUngrouped}
      onSetGroupColor={pages.setGroupColor}
      onClearGroupAssignment={pages.clearGroupAssignment}
      onDeleteGroup={pages.deleteGroup}
      onDeletePage={pages.deletePage}
      t={t}
    />
  );
}

export function AppUiApp(): JSX.Element {
  // 界面偏好（主题 / 语言）：菜单条与「全部设置」共用同一份状态与写回入口。
  const { theme, language, changeTheme, changeLanguage } = useShellSettings();

  const [repoId, setRepoId] = useState<string | null>(null);
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [albumId, setAlbumId] = useState<string | null>(null);
  const [dirPath, setDirPath] = useState<string | null>(null);
  const [selectedFile, setSelectedFileState] = useState<FileItem | null>(null);
  const [selectedIds, setSelectedIdsState] = useState<Set<string>>(new Set());
  const [refreshKey, setRefreshKey] = useState(0);
  const [isDevPipeline, setIsDevPipeline] = useState(false);
  const apiRef = useRef<DockviewApi | null>(null);

  const setSelectedFile = useCallback((f: FileItem | null) => {
    setSelectedFileAction(f);
    setSelectedFileState(f);
  }, []);

  const setSelectedIds = useCallback((ids: Set<string>) => {
    setSelectedIdsAction(ids);
    setSelectedIdsState(ids);
  }, []);

  // 切换仓库时统一清空所有有界 URL / 缩略图 / 宽高比缓存
  const prevRepoIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (prevRepoIdRef.current !== null && prevRepoIdRef.current !== repoId) {
      clearAllRepoScopedCaches();
    }
    prevRepoIdRef.current = repoId;
  }, [repoId]);

  useEffect(() => {
    let cancelled = false;
    void appInfo()
      .then((info) => {
        if (!cancelled) {
          setIsDevPipeline(info.pipeline === "dev");
        }
      })
      .catch(() => {
        /* 获取不到构建管线时按正式版只读保护处理 */
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const workspaceRef = useRef<HTMLDivElement>(null);

  const t = useMemo(() => makeTranslator(language), [language]);

  // 面板注册表（内置 14 个 + 插件注册项）：插件注册/卸载时自动更新菜单与 dockview 组件表。
  const panelDefs = useAllPanelDefs();
  const dockComponents = useDockComponents();

  // 「全部设置」系统界面（RFC 0010 决策 7）：应用级、独立于仓库蓝图与布局预设。
  const [settingsOpen, setSettingsOpen] = useState(false);

  // 垂直「界面页」标签条（D124）：启用开关与左右位置都是宿主设置，改动即时生效。
  const interfacePagesEnabled = useHostSwitch(SETTING_KEYS.interfacePagesEnabled, { fallback: true });
  const interfacePagesPosition = resolveInterfacePagesPosition(
    useHostSettingValue(SETTING_KEYS.interfacePagesPosition),
  );
  // 双击面板标签行为（默认 `fullscreen` 系统全屏；可切换为 `fullWindow` 全窗口）。
  const panelTabDoubleClickMode = resolvePanelTabDoubleClickMode(
    useHostSettingValue(SETTING_KEYS.panelTabDoubleClickMode),
  );
  // 「返回上一界面」自定义快捷键（默认 `Alt+Escape`）。
  const rawBackShortcut = useHostSettingValue(SETTING_KEYS.backInterfaceShortcut);
  const backShortcut = typeof rawBackShortcut === "string" ? rawBackShortcut : "Alt+Escape";
  // 「回退到上一面板」自定义快捷键（默认 `Escape`，限定当前界面层）。
  const rawBackPanelShortcut = useHostSettingValue(SETTING_KEYS.backPanelShortcut);
  const backPanelShortcut =
    typeof rawBackPanelShortcut === "string" ? rawBackPanelShortcut : "Escape";

  // 当前处于全窗口模式的面板 ID（null 表示未进入）。
  const [fullWindowPanelId, setFullWindowPanelId] = useState<string | null>(null);
  const fullWindowPanelIdRef = useRef<string | null>(null);
  useEffect(() => {
    fullWindowPanelIdRef.current = fullWindowPanelId;
  }, [fullWindowPanelId]);

  // 当前界面层内面板切换历史（按 repoId + layerKey 隔离）。
  const panelHistoryRef = useRef<PanelHistoryState>({});
  const lastActivePanelByScopeRef = useRef<Record<string, string>>({});
  const suppressPanelHistoryRef = useRef(false);
  const repoIdRef = useRef<string | null>(repoId);
  useEffect(() => {
    repoIdRef.current = repoId;
  }, [repoId]);
  const [dvReadySeq, setDvReadySeq] = useState(0);

  /** 当前 dockview 实例（只读用途：执行器、蓝图对账、结构快照、上下文）。 */
  const getDockview = useCallback(() => apiRef.current, []);
  /** 工作区元素（浮层定位换算与"拖出工作区"判定）。 */
  const getWorkspace = useCallback(() => workspaceRef.current, []);

  const refresh = useCallback(() => setRefreshKey((k) => k + 1), []);

  const status = useCallback(
    (text: string, type: StatusType = "info") => pushStatus(text, type),
    [],
  );

  // 插件注册表（RFC 0010 决策 3/4/5/7）：按当前仓库重建三张注册表的插件部分。
  // 注册项数量变化时刷新 key，让依赖注册表的蓝图与结构快照重新收敛。
  usePluginRegistrations(repoId, refresh);

  // 面板标题**始终**由「面板注册表 + 当前语言」派生，不采信布局里持久化的 `title`。
  //
  // 为什么需要这一步：dockview 的 `fromJSON` 会把持久化布局里存的 `title` 原样恢复，
  // 而标题是派生显示值、不是布局数据。少了它，面板改名（或切换语言）后旧布局会一直
  // 显示旧名——包括**未激活的标签页**（其组件尚未挂载，没法自行纠正）。
  // 因此这里既订阅 `onDidAddPanel`（覆盖 `fromJSON` 重建出来的每一个面板），
  // 也对已存在的面板立即补一遍。
  useEffect(() => {
    const dv = apiRef.current;
    if (!dv) {
      return;
    }
    for (const panel of dv.panels) {
      panel.setTitle(panelTitle(panel.id, t));
    }
    const disposable = dv.onDidAddPanel((panel) => {
      panel.setTitle(panelTitle(panel.id, t));
    });
    // 语言切换后按蓝图重新对账布局（默认可见/组收起状态与语言无关，
    // 但重渲染后需保持不漂移）。
    reconcileActiveBlueprint(dv);
    return () => disposable.dispose();
  }, [t, language]);

  // 双击预览：已存在的目标面板 → 激活（切换 tab）；不存在 → 创建（可按需浮动）
  const focusPanel = useCallback(
    (id: string, floating = false) => {
      const dv = apiRef.current;
      if (!dv) {
        return;
      }
      const existing = dv.getPanel(id);
      if (existing) {
        ensurePanelVisibleInTabGroup(dv, id);
        existing.api.setActive();
        return;
      }
      dv.addPanel({
        ...PANEL_MIN_SIZE,
        id,
        component: id,
        title: panelTitle(id, t),
        ...(floating
          ? { floating: { width: 880, height: 640, x: 140, y: 100 } }
          : {}),
      });
    },
    [t],
  );

  // 蓝图引擎执行器（把求值动作映射到 dockview 与媒体命令）与其容器宿主。
  const overlayHost = useOverlayHost({ getDockview, theme });
  const blueprintExecutor = useBlueprintExecutor({
    getDockview,
    getWorkspace,
    focusPanel,
    repoId,
    status,
    t,
    overlayHost,
  });

  // 引擎装配、生效蓝图装载、热更新订阅与回退提示（RFC 0007）。
  useBlueprintRuntimeWiring({
    executor: blueprintExecutor,
    repoId,
    refreshKey,
    getDockview,
    status,
    t,
  });

  const dispatch = useCallback((input: BlueprintDispatchInput) => {
    blueprintEngine.dispatch(input);
  }, []);

  const detachPanel = useCallback(
    (id: string) => {
      detachPanelToWindow({ panelId: id, getDockview, language, status, t });
    },
    [getDockview, language, status, t],
  );

  const getTabContextMenuItems = useCallback(
    (params: Parameters<typeof buildTabContextMenuItems>[0]) =>
      buildTabContextMenuItems(params, {
        t,
        onDetachPanel: detachPanel,
      }),
    [detachPanel, t],
  );

  // 监听对话框窗口或 MCP 的仓库变更（创建/切换/关闭）
  useEffect(() => {
    const un = listenHp<{ repoId: string }>("repo.changed", (e) => {
      const nextRepoId = resolveRepoChangedId(e.payload.repoId);
      setRepoId(nextRepoId);
      if (!nextRepoId) {
        setSelectedFile(null);
        setSelectedIds(new Set());
      }
      refresh();
      if (nextRepoId) {
        status(`${t("repo.opened")}: ${nextRepoId.slice(0, 8)}`, "ok");
      }
    });
    return () => {
      void un.then((fn) => fn());
    };
  }, [refresh, status, t]);

  // MCP 实时 UI 控制桥接（panel.focus / viewer.open / bookreader.open / mangareader.open / music.play / layout.changed）
  useMcpUiBridge({
    repoId,
    focusPanel,
    setSelectedFile,
    setSelectedIds,
    getDockview,
    refresh,
  });

  // 监听独立窗口的「收回主窗口」请求
  useEffect(() => {
    const un = listenHp<{ id: string }>("panel.restore", (e) => {
      const id = e.payload.id;
      const apiInstance = apiRef.current;
      if (apiInstance && !apiInstance.getPanel(id)) {
        apiInstance.addPanel({ ...PANEL_MIN_SIZE, id, component: id, title: panelTitle(id, t) });
        status(`${panelTitle(id, t)} ← ${t("single.restore")}`, "ok");
      }
    });
    return () => {
      void un.then((fn) => fn());
    };
  }, [status, t]);

  // 长任务（扫描/卸载）事件：模块级 store + 订阅只在启动时注册一次。
  useTaskWiring({ status, refresh, t });

  // 危险操作确认弹窗
  const { confirm, askConfirm, resolveConfirm } = useConfirm();

  const exitFullWindow = useCallback(() => {
    const targetId = fullWindowPanelIdRef.current;
    if (!targetId) return;
    const dv = apiRef.current;
    const panel = dv?.getPanel(targetId);
    if (panel && panel.api.isMaximized()) {
      panel.api.exitMaximized();
    }
    setFullWindowPanelId(null);
  }, []);

  const handlePanelTabDoubleClick = useCallback(
    (panelId: string) => {
      const dv = apiRef.current;
      if (!dv) return;
      if (panelTabDoubleClickMode === "fullWindow") {
        if (fullWindowPanelIdRef.current === panelId) {
          exitFullWindow();
          return;
        }
        const panel = dv.getPanel(panelId);
        if (!panel) return;
        ensurePanelVisibleInTabGroup(dv, panelId);
        panel.api.setActive();
        if (!panel.api.isMaximized()) {
          panel.api.maximize();
        }
        setFullWindowPanelId(panelId);
        return;
      }
      const target = resolvePanelDomTarget(workspaceRef.current, panelId);
      if (target) {
        void togglePanelDomFullscreen(target);
      }
    },
    [exitFullWindow, panelTabDoubleClickMode],
  );

  // 追踪当前界面层内的面板切换历史，并在全窗口目标面板被关闭时自动清理状态。
  useEffect(() => {
    const dv = apiRef.current;
    if (!dv) return;

    const recordActive = (panelId: string | undefined) => {
      if (!panelId) return;
      const scope = panelHistoryScopeKey(repoIdRef.current, currentLayerKey());
      if (!scope) return;
      const prev = lastActivePanelByScopeRef.current[scope];
      if (!suppressPanelHistoryRef.current && prev && prev !== panelId) {
        panelHistoryRef.current = pushPanelHistory(panelHistoryRef.current, scope, prev);
      }
      lastActivePanelByScopeRef.current[scope] = panelId;
    };

    const seedActiveIfMissing = () => {
      const panelId = dv.activePanel?.id;
      if (!panelId) return;
      const scope = panelHistoryScopeKey(repoIdRef.current, currentLayerKey());
      if (!scope) return;
      if (!lastActivePanelByScopeRef.current[scope]) {
        lastActivePanelByScopeRef.current[scope] = panelId;
      }
    };

    seedActiveIfMissing();

    const activeSub = dv.onDidActivePanelChange((event) => {
      recordActive(event.panel?.id);
    });
    const removeSub = dv.onDidRemovePanel((panel) => {
      if (fullWindowPanelIdRef.current === panel.id) {
        setFullWindowPanelId(null);
      }
    });
    const runtimeUnsub = subscribeBlueprintRuntime(() => {
      seedActiveIfMissing();
      if (fullWindowPanelIdRef.current) {
        const current = apiRef.current?.getPanel(fullWindowPanelIdRef.current);
        if (!current) {
          setFullWindowPanelId(null);
        }
      }
    });

    return () => {
      activeSub.dispose();
      removeSub.dispose();
      runtimeUnsub();
    };
  }, [dvReadySeq]);

  // 仓库加载完成或切换后补种当前界面层的初始活跃面板，避免首次切面板后 Esc 无法回退。
  useEffect(() => {
    const dv = apiRef.current;
    const panelId = dv?.activePanel?.id;
    const scope = panelHistoryScopeKey(repoId, currentLayerKey());
    if (scope && panelId && !lastActivePanelByScopeRef.current[scope]) {
      lastActivePanelByScopeRef.current[scope] = panelId;
    }
  }, [dvReadySeq, repoId]);

  // 切换仓库时退出全窗口状态。
  useEffect(() => {
    if (fullWindowPanelIdRef.current) {
      exitFullWindow();
    }
  }, [exitFullWindow, repoId]);

  // 全局快捷键监听：
  // 严格让步优先级：输入框/IME → 模态框/设置/确认框/[role="dialog"] → 已被内层消费 →
  // DOM 全屏 → 全窗口退出 → Alt+Esc 返回上一界面 → Esc 回退到上一面板（当前界面内）。
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.isComposing) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (settingsOpen || confirm !== null) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (e.defaultPrevented) return;
      if (document.fullscreenElement) return;

      if (fullWindowPanelIdRef.current !== null && matchesShortcut(e, "Escape")) {
        e.preventDefault();
        exitFullWindow();
        return;
      }

      if (matchesShortcut(e, backShortcut)) {
        if (!repoId) return;
        e.preventDefault();
        void navigateBackLayer(repoId, apiRef.current);
        return;
      }

      if (matchesShortcut(e, backPanelShortcut)) {
        const dv = apiRef.current;
        if (!dv || !repoId) return;
        const scope = panelHistoryScopeKey(repoId, currentLayerKey());
        if (!scope) return;
        const currentId = dv.activePanel?.id;
        const popped = popPanelHistory(
          panelHistoryRef.current,
          scope,
          currentId,
          (panelId) => dv.getPanel(panelId) !== undefined,
        );
        panelHistoryRef.current = popped.state;
        if (!popped.targetPanelId) return;
        const targetPanel = dv.getPanel(popped.targetPanelId);
        if (!targetPanel) return;
        e.preventDefault();
        suppressPanelHistoryRef.current = true;
        try {
          ensurePanelVisibleInTabGroup(dv, popped.targetPanelId);
          targetPanel.api.setActive();
          lastActivePanelByScopeRef.current[scope] = popped.targetPanelId;
        } finally {
          suppressPanelHistoryRef.current = false;
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [backPanelShortcut, backShortcut, confirm, exitFullWindow, repoId, settingsOpen]);

  const coreValue: AppCoreValue = useMemo(
    () => ({
      repoId,
      setRepoId,
      sourceId,
      setSourceId,
      albumId,
      setAlbumId,
      dirPath,
      setDirPath,
      setSelectedFile,
      setSelectedIds,
      refreshKey,
      refresh,
      status,
      askConfirm,
      resolveConfirm,
      focusPanel,
      dispatch,
      getDockview,
      language,
      setLanguage: changeLanguage,
      theme,
      isDevPipeline,
      t,
    }),
    [
      repoId,
      sourceId,
      albumId,
      dirPath,
      setSelectedFile,
      setSelectedIds,
      refreshKey,
      refresh,
      status,
      askConfirm,
      resolveConfirm,
      focusPanel,
      dispatch,
      getDockview,
      language,
      changeLanguage,
      theme,
      isDevPipeline,
      t,
    ],
  );

  const ctxValue: AppContextValue = useMemo(
    () => ({
      ...coreValue,
      selectedFile,
      selectedIds,
      confirm,
    }),
    [coreValue, selectedFile, selectedIds, confirm],
  );

  const onReady = useCallback(
    (event: DockviewReadyEvent) => {
      apiRef.current = event.api;
      setDvReadySeq((s) => s + 1);
      const dv = event.api;
      // 胶囊收起只隐藏标签条里的标签，不将当前前台面板切至后台。
      installKeepForegroundOnTabGroupCollapse(dv);
      // 默认布局：左侧功能栏 + 中央媒体预览 + 右侧检查器
      addDefaultPanels(dv, t);

      // 启动：若设置了默认仓库，自动打开并应用其默认布局（D25 相邻能力，失败忽略）。
      void bootstrapDefaultRepo(dv, setRepoId, t);

      // 拖出工作区 → 独立窗口（左键按住标签页拖拽，指针离开工作区即脱离）
      bindPanelDragOut({ dv, getWorkspace, detach: detachPanel });

      // 首屏布局就绪后再显示窗口，避免白屏（窗口初始 visible=false）
      requestAnimationFrame(() => {
        void getCurrentWindow().show().catch(() => undefined);
      });
    },
    [detachPanel, getWorkspace, t],
  );

  /**
   * 把当前工作区布局结构发布到**跨窗口共享存储**：蓝图面板可能开在独立窗口，
   * 那里没有 dockview 实例，需要靠这份快照才能生成"布局块→标签组→控件"结构骨架。
   */
  useEffect(() => {
    const dv = apiRef.current;
    if (!dv) {
      return;
    }
    const publish = () => publishStructure(snapshotFromDockview(dv));
    publish();
    const disposable = dv.onDidLayoutChange(publish);
    return () => disposable.dispose();
  }, [repoId, refreshKey, theme]);

  return (
    <AppCoreContext.Provider value={coreValue}>
    <AppContext.Provider value={ctxValue}>
      <div
        className={`app-root ${theme === "dark" ? "theme-dark" : ""} ${
          fullWindowPanelId ? "is-panel-fullwindow" : ""
        }`}
      >
        <MenuBar
          apiRef={apiRef}
          theme={theme}
          onThemeChange={changeTheme}
          language={language}
          onLanguageChange={changeLanguage}
          onOpenSettings={() => setSettingsOpen(true)}
        />
        {fullWindowPanelId && (
          <div className="hp-fullwindow-exit-bar" role="toolbar">
            <span className="hp-fullwindow-exit-title">
              {panelTitle(fullWindowPanelId, t)}
            </span>
            <button
              type="button"
              className="hp-fullwindow-exit-btn"
              onClick={exitFullWindow}
            >
              {t("panel.fullWindow.exit")}
            </button>
          </div>
        )}
        {/* 「全部设置」打开时给工作区加 `inert`（D141）：
            z 序（`.settings-overlay` 1150 > dockview 浮动层 ≤1109）负责"画在上面"，
            `inert` 负责"命中测试与键盘焦点根本到不了下层"——两者互为兜底，
            上层浮层打开时指针绝不会穿透去操作下面的面板与布局块。 */}
        <div className="app-workspace" ref={workspaceRef} inert={settingsOpen}>
          {/* 垂直「界面页」标签条（D124 / D124-R2）：默认启用、默认左侧，启用与位置在设置里改。
              它是**界面导航**（点击切层），与 dockview 的面板标签不是一回事，也不属于任何面板组。
              收起态是工作区里一条 **12px 真实占位**的窄条（面板区整体让开 12px，不覆盖任何面板）；
              指针移入时从窄条外侧滑出 200px 浮层，不改变 dockview 尺寸 → 面板不重排、不会点错。
              位置只决定它排在 dockview 之前（左）还是之后（右）。 */}
          {interfacePagesEnabled && interfacePagesPosition === "left" && (
            <InterfacePagesHost position="left" />
          )}
          <PanelTabDoubleClickProvider value={handlePanelTabDoubleClick}>
            <DockviewReact
              components={dockComponents}
              defaultTabComponent={PanelTab}
              onReady={onReady}
              disableFloatingGroups={false}
              dndStrategy="pointer"
              theme={theme === "dark" ? themeDark : themeLight}
              popoutUrl="/popout.html"
              tabGroupColors={STABLE_TAB_GROUP_COLORS}
              tabGroupChipComponent={PanelTabGroupChip}
              getTabContextMenuItems={getTabContextMenuItems}
            />
          </PanelTabDoubleClickProvider>
          {interfacePagesEnabled && interfacePagesPosition === "right" && (
            <InterfacePagesHost position="right" />
          )}
        </div>
        <StatusBar
          repoId={repoId}
          sourceId={sourceId}
          selectedFile={selectedFile}
          panelCount={panelDefs.length}
          t={t}
        />
        {/* 调色板**不再**由「选中图像」触发提取（用户口径 2026-09）：它是**全面分析文件**
            的副产品——源扫描 / 源全量重扫 / 「重新分析该文件」在 `hp_scanner` 里顺带写入
            （`Scanner::write_palette`）。因此这里没有选中监视器，色彩参考面板只读缓存。 */}
        {/* 路径健康状态（D258）：在 Provider 内取一次全仓库的源路径状态。
            放在这里是**必须**的——hook 依赖 useApp()，Provider 外面调会抛。 */}
        <SourceHealthHost />
        {/* 长任务进度浮窗 + 危险操作确认弹窗：界面居中，盖在布局/面板之上 */}
        <TaskOverlay />
        <ConfirmDialog />
        {/* 「全部设置」系统界面（RFC 0010 决策 7）：不进蓝图、不参与布局预设 */}
        {settingsOpen && (
          <Suspense fallback={null}>
            <SettingsApp
              onClose={() => setSettingsOpen(false)}
              onThemeChange={changeTheme}
              onLanguageChange={changeLanguage}
            />
          </Suspense>
        )}
      </div>
    </AppContext.Provider>
    </AppCoreContext.Provider>
  );
}
