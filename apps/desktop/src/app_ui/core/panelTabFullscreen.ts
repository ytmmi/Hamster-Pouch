/**
 * 双击面板标签 → 全屏（DOM `requestFullscreen()`）辅助逻辑。
 */

interface ElementLike {
  closest?: (selector: string) => unknown;
}

/**
 * 过滤标签页内的关闭按钮 / 操作按钮 / 输入控件，避免双击关闭图标时误触发全屏。
 */
export function shouldHandleTabDoubleClick(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return true;
  const el = target as ElementLike;
  if (typeof el.closest !== "function") return true;
  const hitInteractive = el.closest(
    '.dv-default-tab-action, button, [role="button"], input, textarea, select',
  );
  return hitInteractive === null;
}

/**
 * 在容器内查找对应面板的外壳元素（`.hp-panel-shell[data-panel-id]`）。
 */
export function resolvePanelDomTarget(
  root: Pick<ParentNode, "querySelectorAll"> | null | undefined,
  panelId: string,
): HTMLElement | null {
  if (!root || !panelId) return null;
  const shells = root.querySelectorAll(".hp-panel-shell");
  for (const node of shells) {
    const el = node as HTMLElement;
    if (el.dataset?.panelId === panelId) {
      return el;
    }
  }
  return null;
}

export interface FullscreenDocumentLike {
  fullscreenElement: Element | null;
  exitFullscreen: () => Promise<void>;
}

/**
 * 切换目标面板元素的 DOM 全屏状态。
 * 返回 `true` 表示请求了进入全屏，`false` 表示退出了全屏或被宿主拒绝。
 */
export async function togglePanelDomFullscreen(
  target: Pick<HTMLElement, "requestFullscreen" | "contains"> | null,
  doc: FullscreenDocumentLike = document,
): Promise<boolean> {
  if (!target) return false;
  try {
    const current = doc.fullscreenElement;
    if (current && (current === (target as unknown as Element) || target.contains(current))) {
      await doc.exitFullscreen();
      return false;
    }
    if (typeof target.requestFullscreen === "function") {
      await target.requestFullscreen();
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
