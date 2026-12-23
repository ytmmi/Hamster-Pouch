/**
 * 界面导航历史栈（按仓库隔离，上限 32 步）。
 *
 * 用于「返回上一界面」快捷键（默认 `Escape`，可自定义）：
 * 仅在蓝图 `navigate` 或界面页标签切换层时压栈；返回时弹栈并跳过已删除或等于当前层的项。
 */

const MAX_HISTORY_PER_REPO = 32;

const histories = new Map<string, string[]>();

function stackOf(repoId: string): string[] {
  let stack = histories.get(repoId);
  if (!stack) {
    stack = [];
    histories.set(repoId, stack);
  }
  return stack;
}

/** 记录一次从 `fromLayer` 切到 `toLayer` 的导航。 */
export function pushLayerHistory(
  repoId: string,
  fromLayer: string | null | undefined,
  toLayer: string,
): void {
  if (!repoId || !fromLayer || fromLayer === toLayer) return;
  const stack = stackOf(repoId);
  if (stack[stack.length - 1] === fromLayer) return;
  stack.push(fromLayer);
  if (stack.length > MAX_HISTORY_PER_REPO) {
    stack.splice(0, stack.length - MAX_HISTORY_PER_REPO);
  }
}

/**
 * 弹出最近一个仍然存在于 `validLayerKeys` 且不等于 `currentLayer` 的界面层 key。
 * 没有可返回的界面时返回 `null`。
 */
export function popLayerHistory(
  repoId: string,
  currentLayer: string | null | undefined,
  validLayerKeys: ReadonlySet<string> | readonly string[],
): string | null {
  if (!repoId) return null;
  const stack = histories.get(repoId);
  if (!stack || stack.length === 0) return null;
  const valid =
    validLayerKeys instanceof Set ? validLayerKeys : new Set(validLayerKeys);
  while (stack.length > 0) {
    const candidate = stack.pop();
    if (!candidate) continue;
    if (candidate === currentLayer) continue;
    if (!valid.has(candidate)) continue;
    return candidate;
  }
  return null;
}

/** 查看历史栈副本（只读，供调试与测试）。 */
export function peekLayerHistory(repoId: string): readonly string[] {
  return [...(histories.get(repoId) ?? [])];
}

/** 清空指定仓库（或全部仓库）的界面导航历史。 */
export function clearLayerHistory(repoId?: string): void {
  if (repoId) {
    histories.delete(repoId);
  } else {
    histories.clear();
  }
}
