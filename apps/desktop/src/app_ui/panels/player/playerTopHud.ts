/**
 * 媒体播放器顶栏 HUD 边缘热区判定纯函数（与图书阅读器、漫画阅读器顶边 48px 阈值对齐）。
 */

export const PLAYER_TOP_EDGE_PX = 48;

export interface PlayerTopHudState {
  hasVideo: boolean;
  railOpen: boolean;
  hoveringTop: boolean;
  edgeHovered: boolean;
}

/**
 * 判断指针是否处于面板顶部边缘热区内（兼容 Windows HiDPI 分数像素 `rect.top`）。
 */
export function isInPlayerTopEdge(
  clientY: number,
  containerTop: number,
  thresholdPx: number = PLAYER_TOP_EDGE_PX,
): boolean {
  return clientY - containerTop <= thresholdPx;
}

/**
 * 计算顶栏浮窗是否可见：
 * 无视频 / 参数侧栏打开 / 悬停顶栏 / 指针进入顶边热区时显示；其余情形隐藏。
 */
export function computePlayerTopHudVisible(state: PlayerTopHudState): boolean {
  return !state.hasVideo || state.railOpen || state.hoveringTop || state.edgeHovered;
}
