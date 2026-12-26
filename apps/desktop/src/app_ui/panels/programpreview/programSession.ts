/**
 * 程序预览面板：**视图 / 图标尺寸 / 排序 / 显示名**的有效取值
 * （面板设置缺省 + 本会话覆盖）。
 *
 * 与 `mediaPreviewSession.ts` 同一种形状（D262 的规划 §7.3 明确要求"照抄"）：
 *
 * - 缺省值来自**面板设置**：声明在 `packages/config/src/panels.ts` 的
 *   `programpreview.settings`（「全部设置 → 面板 → 程序预览」），读取与热加载走
 *   `shared/settingValue.ts` 的四条触发源；
 * - 面板工具条上的下拉是**本会话内**的临时覆盖（模块级变量，与滚动位置同一口径：
 *   面板被 dockview 卸载重建后仍保持）；
 * - 用户在「全部设置」里改动该项时**放弃**本次会话的覆盖——否则就是
 *   `docs/spec/panel-standard.md` 点名的那类缺陷："改了设置没反应"。
 *
 * 取值域与夹紧在 `programView.ts`（**零依赖**，门禁可直接 import）。
 */

import { useCallback, useEffect, useState } from "react";

import { panelSettingStorageKey } from "@hamster-pouch/config";

import { subscribeSettingChanged } from "../../core/settingChangeStore";
import { usePanelActivity } from "../../shared/panelActivity";
import { usePanelSettingValue, usePanelSwitch } from "../../shared/settingValue";
import {
  clampIconSize,
  DEFAULT_PROGRAM_FILTER,
  DEFAULT_PROGRAM_SORT_DIR,
  DEFAULT_PROGRAM_SORT_KEY,
  DEFAULT_PROGRAM_VIEW,
  normalizeProgramFilter,
  normalizeProgramView,
  normalizeSortDir,
  normalizeSortKey,
  type ProgramFilter,
  type ProgramSortDir,
  type ProgramSortKey,
  type ProgramViewMode,
} from "./programView";
import {
  DEFAULT_PROGRAM_LINK_MODE,
  normalizeProgramLinkMode,
  type ProgramLinkMode,
} from "./programLink";

/** 本面板的 id（与 `panels.ts` 的 `BUILTIN_PANEL_IDS` 一致）。 */
export const PROGRAM_PREVIEW_PANEL_ID = "programpreview";

const VIEW_STORAGE_KEY = panelSettingStorageKey(PROGRAM_PREVIEW_PANEL_ID, "view");
const ICON_SIZE_STORAGE_KEY = panelSettingStorageKey(PROGRAM_PREVIEW_PANEL_ID, "iconSize");
const SORT_KEY_STORAGE_KEY = panelSettingStorageKey(PROGRAM_PREVIEW_PANEL_ID, "sortKey");
const SORT_DIR_STORAGE_KEY = panelSettingStorageKey(PROGRAM_PREVIEW_PANEL_ID, "sortDir");
const SHOW_NAME_STORAGE_KEY = panelSettingStorageKey(PROGRAM_PREVIEW_PANEL_ID, "showName");

/**
 * 跨挂载保存面板内的选择（面板被 dockview 卸载重建时也能恢复浏览进度与排布方式）。
 *
 * `null` = 跟随面板设置（注册表缺省或用户在「全部设置」里的选择）。
 */
let sessionView: ProgramViewMode | null = null;
let sessionIconSize: number | null = null;
let sessionSortKey: ProgramSortKey | null = null;
let sessionSortDir: ProgramSortDir | null = null;
/**
 * 「跟随源」与「只显示」在本会话内的覆盖（D266 阶段 2）。
 *
 * 与上面四项同一口径：**模块级变量**，面板被 dockview 卸载重建后仍保持；
 * `null` = 跟随面板设置 / 注册表缺省。
 *
 * 两者都**不落库**（不进面板设置）：「跟随源」是**当前上下文**的临时视角
 * （用户换一个源就该跟着换），存下来反而会在下次打开时指向一个早已不相干的目录；
 * 「只显示」是一次性的排障视角，同理。这与媒体预览的后缀筛选是同一处置
 * （`MediaPreviewPanel` 的 `selectedExtensions` 也不落库）。
 */
let sessionLinkMode: ProgramLinkMode | null = null;
let sessionFilter: ProgramFilter | null = null;

/** 面板实际使用的取值，以及面板内的各项本会话覆盖回调。 */
export interface ProgramViewState {
  view: ProgramViewMode;
  /** 图标边长（px），已夹紧到 `[ICON_SIZE_MIN, ICON_SIZE_MAX]`。 */
  iconSize: number;
  sortKey: ProgramSortKey;
  sortDir: ProgramSortDir;
  /** 图标下是否显示程序名（面板设置 `showName`，缺省开）。 */
  showName: boolean;
  /** 「跟随源」档位（D266 P1）；`resolveProgramLinkMode` 会把不可用的档降级。 */
  linkMode: ProgramLinkMode;
  /** 「只显示」筛选（D266 P6）。 */
  filter: ProgramFilter;
  setView: (next: ProgramViewMode) => void;
  setIconSize: (next: number) => void;
  setSort: (key: ProgramSortKey, dir: ProgramSortDir) => void;
  setLinkMode: (next: ProgramLinkMode) => void;
  setFilter: (next: ProgramFilter) => void;
}

/**
 * 解析"面板设置缺省 + 本会话覆盖"。
 *
 * `api` 用于凑齐热加载的第四条触发源（面板从后台标签回到前台时补读一次）——
 * 与媒体预览 / 查看器 / 图书预览完全同款。缺省 `undefined` 时不影响功能，
 * 只是少一条触发源。
 */
export function useProgramViewState(
  api?: import("../../core/panelRegistry").PanelRenderCtx["api"],
): ProgramViewState {
  const settingView = usePanelSettingValue(PROGRAM_PREVIEW_PANEL_ID, "view", api);
  const settingIconSize = usePanelSettingValue(PROGRAM_PREVIEW_PANEL_ID, "iconSize", api);
  const settingSortKey = usePanelSettingValue(PROGRAM_PREVIEW_PANEL_ID, "sortKey", api);
  const settingSortDir = usePanelSettingValue(PROGRAM_PREVIEW_PANEL_ID, "sortDir", api);
  const showName = usePanelSwitch(PROGRAM_PREVIEW_PANEL_ID, "showName", { api, fallback: true });

  const [, force] = useState(0);
  const rerender = useCallback(() => force((n) => n + 1), []);

  // 用户在「全部设置」里改动 → **放弃**本会话覆盖（"改了设置没反应"的另一半）。
  useEffect(() => {
    const unsubscribe = subscribeSettingChanged((key) => {
      if (key === VIEW_STORAGE_KEY) sessionView = null;
      else if (key === ICON_SIZE_STORAGE_KEY) sessionIconSize = null;
      else if (key === SORT_KEY_STORAGE_KEY) sessionSortKey = null;
      else if (key === SORT_DIR_STORAGE_KEY) sessionSortDir = null;
      else return;
      rerender();
    });
    return unsubscribe;
  }, [rerender]);

  // 第四条触发源：面板从后台标签回到前台时补读一次（dockview 会把非激活标签留在 DOM 里，
  // `setting.changed` 的同窗口广播与 focus 都可能错过）。
  //
  // 走 `shared/panelActivity.ts` 的**唯一订阅口**，不自己接 dockview 事件
  // （`check:settings` 有一条断言守着："面板激活 / 可见性的订阅口只有一个"）。
  // `isVisible` 而不是 `isActive`：切回本组标签即生效，与焦点无关（`isActive` 还要
  // 求该组本身是激活组，用户点别的组时会漏掉"本面板仍在自己组里稳稳显示"这一场景）。
  usePanelActivity(api, (state) => {
    if (state.isVisible) rerender();
  });

  const setView = useCallback(
    (next: ProgramViewMode) => {
      const normalized = normalizeProgramView(next);
      if (sessionView === normalized) return;
      sessionView = normalized;
      rerender();
    },
    [rerender],
  );
  const setIconSize = useCallback(
    (next: number) => {
      const clamped = clampIconSize(next);
      if (sessionIconSize === clamped) return;
      sessionIconSize = clamped;
      rerender();
    },
    [rerender],
  );
  const setSort = useCallback(
    (key: ProgramSortKey, dir: ProgramSortDir) => {
      const nextKey = normalizeSortKey(key);
      const nextDir = normalizeSortDir(dir);
      if (sessionSortKey === nextKey && sessionSortDir === nextDir) return;
      sessionSortKey = nextKey;
      sessionSortDir = nextDir;
      rerender();
    },
    [rerender],
  );
  const setLinkMode = useCallback(
    (next: ProgramLinkMode) => {
      const normalized = normalizeProgramLinkMode(next);
      if (sessionLinkMode === normalized) return;
      sessionLinkMode = normalized;
      rerender();
    },
    [rerender],
  );
  const setFilter = useCallback(
    (next: ProgramFilter) => {
      const normalized = normalizeProgramFilter(next);
      if (sessionFilter === normalized) return;
      sessionFilter = normalized;
      rerender();
    },
    [rerender],
  );

  return {
    view: sessionView ?? normalizeProgramView(settingView ?? DEFAULT_PROGRAM_VIEW),
    iconSize: clampIconSize(sessionIconSize ?? settingIconSize),
    sortKey: sessionSortKey ?? normalizeSortKey(settingSortKey ?? DEFAULT_PROGRAM_SORT_KEY),
    sortDir: sessionSortDir ?? normalizeSortDir(settingSortDir ?? DEFAULT_PROGRAM_SORT_DIR),
    showName: showName ?? true,
    linkMode: sessionLinkMode ?? DEFAULT_PROGRAM_LINK_MODE,
    filter: sessionFilter ?? DEFAULT_PROGRAM_FILTER,
    setView,
    setIconSize,
    setSort,
    setLinkMode,
    setFilter,
  };
}

/** 测试与门禁用：清掉本会话覆盖（不影响面板设置）。 */
export function resetProgramSessionOverrides(): void {
  sessionView = null;
  sessionIconSize = null;
  sessionSortKey = null;
  sessionSortDir = null;
  sessionLinkMode = null;
  sessionFilter = null;
}
