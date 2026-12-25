/**
 * 状态栏消息 store：抽离自 `AppUiApp` 顶层 `useState`，避免更新一句状态提示就
 * 重渲染整个工作区（`<MenuBar>` / `<DockviewReact>` / 全部面板）。
 */

import { useSyncExternalStore } from "react";

import type { StatusType } from "../shared/types";
import { createStore, type Store } from "./createStore";

export interface StatusMessage {
  text: string;
  type: StatusType;
}

const store: Store<StatusMessage | null> = createStore<StatusMessage | null>(
  null,
  (a, b) => a?.text === b?.text && a?.type === b?.type,
);

export function pushStatus(text: string, type: StatusType = "info"): void {
  store.set({ text, type });
}

export function clearStatus(): void {
  store.set(null);
}

export function useStatusMessage(): StatusMessage | null {
  return useSyncExternalStore(
    store.subscribe,
    () => store.get(),
    () => null,
  );
}
