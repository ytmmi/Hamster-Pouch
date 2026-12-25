/**
 * 原生 Dockview 8.6.1 面板标签组（`ITabGroup`）辅助模块。
 *
 * 与 `InterfacePageBar`（垂直界面页分组）共享一致的 8 色视觉语言，
 * 提供：
 * - 调色板定义（`PANEL_TAB_GROUP_COLORS`）与色值解析；
 * - 折叠组内面板激活时的自动展开（`ensurePanelVisibleInTabGroup`）；
 * - 右键面板标签菜单构建（新建组 / 加入已有组 / 移出组）；
 * - 取消组合（解散组但不关闭面板）。
 */

import type {
  DockviewApi,
  DockviewTabGroupColorEntry,
  GetTabContextMenuItemsParams,
  ITabGroup,
} from "dockview-react";

import type { Translate } from "../i18n";

/** 与 `InterfacePageBar` 视觉对齐的 8 色标签组调色板。 */
export const PANEL_TAB_GROUP_COLORS: readonly DockviewTabGroupColorEntry[] = [
  { id: "blue", value: "#3b82f6", label: "Blue" },
  { id: "violet", value: "#8b5cf6", label: "Violet" },
  { id: "emerald", value: "#10b981", label: "Emerald" },
  { id: "amber", value: "#f59e0b", label: "Amber" },
  { id: "rose", value: "#f43f5e", label: "Rose" },
  { id: "cyan", value: "#06b6d4", label: "Cyan" },
  { id: "orange", value: "#f97316", label: "Orange" },
  { id: "slate", value: "#64748b", label: "Slate" },
];

const COLOR_MAP = new Map(PANEL_TAB_GROUP_COLORS.map((entry) => [entry.id, entry.value]));

/** 将标签组 `color`（调色板 id 或 CSS 字面量）解析为实际 CSS 色值。 */
export function resolveTabGroupColor(color: string | undefined): string {
  if (!color) {
    return PANEL_TAB_GROUP_COLORS[0].value;
  }
  return COLOR_MAP.get(color) ?? color;
}

/** 挑选一个尚未在当前组中使用的推荐颜色 id。 */
export function pickNextTabGroupColor(existingColors: readonly (string | undefined)[]): string {
  const used = new Set(existingColors.filter(Boolean));
  for (const entry of PANEL_TAB_GROUP_COLORS) {
    if (!used.has(entry.id)) {
      return entry.id;
    }
  }
  return PANEL_TAB_GROUP_COLORS[existingColors.length % PANEL_TAB_GROUP_COLORS.length].id;
}

/**
 * 覆写 Dockview 组模型的 `_handleGroupCollapse`，使折叠标签组胶囊时**仅收起标签条里的标签**，
 * 绝不把组内当前激活面板强制切走、卸载 DOM 或置为后台（`isVisible: false`）。
 */
export function patchGroupKeepForegroundOnCollapse(group: unknown): boolean {
  if (!group || typeof group !== "object") {
    return false;
  }
  const model = (group as { model?: { _handleGroupCollapse?: (tabGroup: ITabGroup) => void } }).model;
  if (!model || typeof model._handleGroupCollapse !== "function") {
    return false;
  }
  model._handleGroupCollapse = () => undefined;
  return true;
}

/**
 * 为当前与后续新增的全部 Dockview 分组安装「胶囊收起不切后台」补丁。
 */
export function installKeepForegroundOnTabGroupCollapse(dv: DockviewApi): { dispose: () => void } {
  for (const group of dv.groups) {
    patchGroupKeepForegroundOnCollapse(group);
  }
  return dv.onDidAddGroup((group) => {
    patchGroupKeepForegroundOnCollapse(group);
  });
}

/**
 * 面板被激活（如蓝图跳转 / `focusPanel`）时，若其所在标签组处于折叠态，
 * 自动展开该组，避免出现“已激活但标签条上看不见”的困惑。
 */
export function ensurePanelVisibleInTabGroup(dv: DockviewApi, panelId: string): boolean {
  const panel = dv.getPanel(panelId);
  const groupId = panel?.group?.id;
  if (!groupId) {
    return false;
  }
  const tabGroup = dv.getTabGroupForPanel({ groupId, panelId });
  if (tabGroup && tabGroup.collapsed) {
    tabGroup.expand();
    return true;
  }
  return false;
}

/** 在指定窗格中为单个面板创建新的标签组并加入。 */
export function createTabGroupForPanel(
  dv: DockviewApi,
  groupId: string,
  panelId: string,
  label: string,
  color?: string,
): ITabGroup | null {
  const existing = dv.getTabGroups({ groupId });
  const chosenColor = color ?? pickNextTabGroupColor(existing.map((g) => g.color));
  const created = dv.createTabGroup({
    groupId,
    label: label.trim(),
    color: chosenColor,
  });
  dv.addPanelToTabGroup({
    groupId,
    tabGroupId: created.id,
    panelId,
  });
  return created;
}

/** 取消组合：解散标签组（不关闭面板）。 */
export function ungroupTabGroup(dv: DockviewApi, groupId: string, tabGroupId: string): void {
  dv.dissolveTabGroup({ groupId, tabGroupId });
}

/** 关闭标签组内的全部面板。 */
export function closeTabGroupPanels(dv: DockviewApi, groupId: string, tabGroupId: string): void {
  const groups = dv.getTabGroups({ groupId });
  const target = groups.find((g) => g.id === tabGroupId);
  if (!target) {
    return;
  }
  const ids = [...target.panelIds];
  for (const panelId of ids) {
    dv.getPanel(panelId)?.api.close();
  }
}

export interface TabContextMenuDeps {
  t: Translate;
  onDetachPanel: (panelId: string) => void;
}

/** 为 Dockview `getTabContextMenuItems` 构建含「标签组」操作的完整菜单。 */
export function buildTabContextMenuItems(
  params: GetTabContextMenuItemsParams,
  deps: TabContextMenuDeps,
) {
  const { api, group, panel } = params;
  const { t, onDetachPanel } = deps;
  const groupId = group.id;
  const panelId = panel.id;
  const currentTabGroup = api.getTabGroupForPanel({ groupId, panelId });
  const allTabGroups = api.getTabGroups({ groupId });

  const items: Array<{ label: string; action: () => void }> = [];

  if (currentTabGroup) {
    items.push({
      label: t("tabgroup.removeFromGroup"),
      action: () => api.removePanelFromTabGroup({ groupId, panelId }),
    });
  } else {
    items.push({
      label: t("tabgroup.newGroup"),
      action: () => {
        const defaultName = t("tabgroup.defaultName", { index: allTabGroups.length + 1 });
        createTabGroupForPanel(api, groupId, panelId, defaultName);
      },
    });
  }

  for (const tg of allTabGroups) {
    if (tg.id === currentTabGroup?.id) {
      continue;
    }
    const label = tg.label.trim() || t("tabgroup.untitled");
    items.push({
      label: t("tabgroup.addToGroup", { name: label }),
      action: () => api.addPanelToTabGroup({ groupId, tabGroupId: tg.id, panelId }),
    });
  }

  items.push(
    {
      label: t("tabmenu.close"),
      action: () => panel.api.close(),
    },
    {
      label: t("tabmenu.float"),
      action: () => api.addFloatingGroup(panel),
    },
    {
      label: t("tabmenu.detach"),
      action: () => onDetachPanel(panelId),
    },
  );

  return items;
}
