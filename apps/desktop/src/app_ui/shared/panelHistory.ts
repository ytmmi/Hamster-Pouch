/**
 * 面板激活历史栈（严格按 `(repoId, layerKey)` 隔离，上限 32 步）。
 *
 * 用于「回退到上一面板」快捷键（默认 `Escape`，可自定义）：
 * 只记录当前界面层内的面板切换；跨界面导航由 `layerHistory.ts`（`Alt+Escape`）负责。
 */

export const MAX_PANEL_HISTORY = 32;

export type PanelHistoryState = Readonly<Record<string, readonly string[]>>;

/** 生成 `(repoId, layerKey)` 隔离键；缺少 `repoId` 时返回空串（不记录）。 */
export function panelHistoryScopeKey(
  repoId: string | null | undefined,
  layerKey: string | null | undefined,
): string {
  if (!repoId) return "";
  return `${repoId}::${layerKey ?? ""}`;
}

/**
 * 压入一次切出的面板 ID。
 * - 空 `scopeKey` 或空 `panelId` 忽略；
 * - 与栈顶连续重复忽略；
 * - 超出 `MAX_PANEL_HISTORY` 时丢弃最旧记录。
 */
export function pushPanelHistory(
  state: PanelHistoryState,
  scopeKey: string,
  panelId: string | null | undefined,
): PanelHistoryState {
  if (!scopeKey || !panelId) return state;
  const current = state[scopeKey] ?? [];
  if (current[current.length - 1] === panelId) return state;
  const next = [...current, panelId];
  if (next.length > MAX_PANEL_HISTORY) {
    next.splice(0, next.length - MAX_PANEL_HISTORY);
  }
  return { ...state, [scopeKey]: next };
}

export interface PopPanelHistoryResult {
  targetPanelId: string | null;
  state: PanelHistoryState;
}

/**
 * 从指定作用域弹出上一个仍然有效的面板 ID。
 * 自动跳过 `currentPanelId` 与 `isValidPanelId` 返回 `false` 的已关闭面板。
 */
export function popPanelHistory(
  state: PanelHistoryState,
  scopeKey: string,
  currentPanelId: string | null | undefined,
  isValidPanelId: (panelId: string) => boolean,
): PopPanelHistoryResult {
  if (!scopeKey) return { targetPanelId: null, state };
  const current = state[scopeKey];
  if (!current || current.length === 0) return { targetPanelId: null, state };

  const next = [...current];
  while (next.length > 0) {
    const candidate = next.pop();
    if (!candidate) continue;
    if (candidate === currentPanelId) continue;
    if (!isValidPanelId(candidate)) continue;
    return {
      targetPanelId: candidate,
      state: { ...state, [scopeKey]: next },
    };
  }

  return {
    targetPanelId: null,
    state: { ...state, [scopeKey]: next },
  };
}

/** 清空指定作用域（不传则清空全部）。 */
export function clearPanelHistoryScope(
  state: PanelHistoryState,
  scopeKey?: string,
): PanelHistoryState {
  if (!scopeKey) return {};
  if (!(scopeKey in state)) return state;
  const next = { ...state };
  delete next[scopeKey];
  return next;
}
