/**
 * 窗口生命周期状态 store（单点监听 `document.visibilitychange` 与 `window.focus` / `window.blur`）。
 *
 * 严格区分两个维度：
 * - `documentVisible`：窗口是否未最小化 / 未被完全遮蔽（`!document.hidden`）。
 *   不可见时，面板立即冻结计算并释放 GPU / Canvas / 预取资源。
 * - `windowFocused`：窗口当前是否处于系统焦点态。
 *   失焦但仍可见时，保持当前画面与音频正常，仅暂停装饰性动画（如色晕）与非必要轮询。
 */

import { useSyncExternalStore } from "react";

import { createStore, type Store } from "./createStore";

export interface WindowLifecycleState {
  documentVisible: boolean;
  windowFocused: boolean;
}

function readInitialLifecycle(): WindowLifecycleState {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return { documentVisible: true, windowFocused: true };
  }
  return {
    documentVisible: document.visibilityState !== "hidden",
    windowFocused: typeof document.hasFocus === "function" ? document.hasFocus() : true,
  };
}

const store: Store<WindowLifecycleState> = createStore<WindowLifecycleState>(
  readInitialLifecycle(),
  (a, b) => a.documentVisible === b.documentVisible && a.windowFocused === b.windowFocused,
);

let wired = false;

function ensureWired(): void {
  if (wired || typeof document === "undefined" || typeof window === "undefined") {
    return;
  }
  wired = true;
  const sync = (): void => {
    store.set({
      documentVisible: document.visibilityState !== "hidden",
      windowFocused: typeof document.hasFocus === "function" ? document.hasFocus() : true,
    });
  };
  const onFocus = (): void => {
    store.set({
      documentVisible: document.visibilityState !== "hidden",
      windowFocused: true,
    });
  };
  const onBlur = (): void => {
    store.set({
      documentVisible: document.visibilityState !== "hidden",
      windowFocused: false,
    });
  };
  document.addEventListener("visibilitychange", sync);
  window.addEventListener("focus", onFocus);
  window.addEventListener("blur", onBlur);
}

/** 读取当前窗口生命周期快照。 */
export function getWindowLifecycle(): WindowLifecycleState {
  ensureWired();
  return store.get();
}

/** 订阅窗口生命周期变更。 */
export function subscribeWindowLifecycle(listener: () => void): () => void {
  ensureWired();
  return store.subscribe(listener);
}

/** 测试或手动同步用：直接设置生命周期状态。 */
export function setWindowLifecycleForTest(next: WindowLifecycleState): void {
  store.set(next);
}

/** 窗口是否未最小化 / 未完全隐藏。 */
export function useDocumentVisible(): boolean {
  ensureWired();
  return useSyncExternalStore(
    store.subscribe,
    () => store.get().documentVisible,
    () => true,
  );
}

/** 窗口当前是否拥有系统焦点。 */
export function useWindowFocused(): boolean {
  ensureWired();
  return useSyncExternalStore(
    store.subscribe,
    () => store.get().windowFocused,
    () => true,
  );
}
