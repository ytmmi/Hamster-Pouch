/**
 * 协调乐观覆盖与已落库设置值（纯函数，可在 Node `--test` 中直接单测）：
 * 只有当某键没有在途写入、也没有待触发防抖定时器、且 `persisted[key] === overrides[key]`
 * 时才移除该覆盖，避免异步 `settingGet` 回读前闪回旧值。
 */
export function reconcileReaderOverrides<T extends object>(
  persisted: T,
  overrides: Partial<T>,
  pendingValues: Partial<T>,
  activeTimers: ReadonlyMap<keyof T, unknown>,
): Partial<T> | null {
  let changed = false;
  const next: Partial<T> = { ...overrides };
  for (const key of Object.keys(overrides) as Array<keyof T>) {
    if (key in pendingValues || activeTimers.has(key)) {
      continue;
    }
    if (persisted[key] === overrides[key]) {
      delete next[key];
      changed = true;
    }
  }
  return changed ? next : null;
}
