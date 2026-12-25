/**
 * 集中式设置值缓存与单点热加载 store（消除 57 处各自注册事件与 Alt-Tab 焦点 IPC 风暴）。
 *
 * 架构：
 * - 全局仅注册 **1** 个 `subscribeSettingChanged`（同窗口按 `key` 精确刷新）；
 * - 全局仅注册 **1** 个 `listenHp("setting.changed")`（跨窗口按 `key` 精确刷新）；
 * - 全局仅注册 **1** 个焦点恢复检查（失焦超过 5s 切回时才批量校验已知键，避免频繁 Alt-Tab 风暴）；
 * - 任一设置变更时，仅通知真正订阅了该 `key` 的组件，其余 56 处 0 IPC、0 重渲染。
 */

import * as api from "../shared/api";
import { listenHp } from "../shared/events";
import { createStore, type Store } from "./createStore";
import { subscribeSettingChanged } from "./settingChangeStore";

/** 焦点恢复校验节流阈值：失焦超过 5s 切回才复核后端。 */
const FOCUS_REFRESH_THRESHOLD_MS = 5_000;

interface SettingStoreState {
  values: ReadonlyMap<string, unknown>;
  /** 递增版本（配合 per-key 监听实现精确路由）。 */
  revision: number;
}

const store: Store<SettingStoreState> = createStore<SettingStoreState>({
  values: new Map<string, unknown>(),
  revision: 0,
});

const keyListeners = new Map<string, Set<() => void>>();
const knownKeys = new Set<string>();
const inflightKeys = new Set<string>();
let wired = false;
let lastBlurredAt = 0;

function notifyKey(key: string): void {
  const subs = keyListeners.get(key);
  if (!subs || subs.size === 0) return;
  for (const listener of [...subs]) listener();
}

/** 获取缓存中的原始设置值（未加载返回 `undefined`）。 */
export function peekSettingRaw(key: string): unknown {
  return store.get().values.get(key);
}

/** 判断某个设置键是否已加载过。 */
export function hasSettingRaw(key: string): boolean {
  return store.get().values.has(key);
}

/** 主动写入缓存（用于单测或本地即时同步）。 */
export function setSettingRawForCache(key: string, value: unknown): void {
  const cur = store.get();
  const prev = cur.values.get(key);
  if (cur.values.has(key) && Object.is(prev, value)) return;
  const next = new Map(cur.values);
  next.set(key, value);
  store.set({ values: next, revision: cur.revision + 1 });
  notifyKey(key);
}

/** 从后端读取单项设置并写入缓存（同键在途去重）。 */
export async function fetchSettingKey(key: string): Promise<void> {
  if (inflightKeys.has(key)) return;
  inflightKeys.add(key);
  try {
    const result = await api.settingGet({ key });
    setSettingRawForCache(key, result.value);
  } catch {
    /* 保持现有值（首帧即声明缺省值） */
  } finally {
    inflightKeys.delete(key);
  }
}

/** 批量刷新当前已登记的已知设置键。 */
export async function refreshKnownSettings(): Promise<void> {
  const keys = [...knownKeys];
  if (keys.length === 0) return;
  // 按小批次温和拉取，避免瞬时并发打满 IPC
  const CHUNK = 8;
  for (let i = 0; i < keys.length; i += CHUNK) {
    await Promise.all(keys.slice(i, i + CHUNK).map((k) => fetchSettingKey(k)));
  }
}

function ensureWired(): void {
  if (wired) return;
  wired = true;

  // 1. 同窗口广播：只刷新真正改变的那个 key
  subscribeSettingChanged((key) => {
    if (key) {
      if (knownKeys.has(key)) void fetchSettingKey(key);
      notifyKey(key);
    } else {
      void refreshKnownSettings();
    }
  });

  if (typeof window === "undefined") return;

  // 2. 跨窗口 / 后端广播：全局仅 1 个 Tauri 事件监听
  void listenHp<{ key?: string }>("setting.changed", (event) => {
    const key = event.payload?.key;
    if (typeof key === "string" && key.length > 0) {
      if (knownKeys.has(key)) void fetchSettingKey(key);
      notifyKey(key);
    } else {
      void refreshKnownSettings();
    }
  }).catch(() => undefined);

  // 3. 窗口焦点恢复：全局仅 1 个监听，失焦超过阈值才复核
  window.addEventListener("blur", () => {
    lastBlurredAt = Date.now();
  });
  window.addEventListener("focus", () => {
    if (lastBlurredAt > 0 && Date.now() - lastBlurredAt >= FOCUS_REFRESH_THRESHOLD_MS) {
      void refreshKnownSettings();
    }
  });
}

/** 订阅**单个**设置键的变更（返回退订函数）；首次订阅自动触发一次拉取。 */
export function subscribeSettingKey(key: string, listener: () => void): () => void {
  ensureWired();
  knownKeys.add(key);
  let subs = keyListeners.get(key);
  if (!subs) {
    subs = new Set<() => void>();
    keyListeners.set(key, subs);
  }
  subs.add(listener);
  if (!store.get().values.has(key)) {
    void fetchSettingKey(key);
  }
  return () => {
    const cur = keyListeners.get(key);
    if (!cur) return;
    cur.delete(listener);
    if (cur.size === 0) {
      keyListeners.delete(key);
      knownKeys.delete(key);
    }
  };
}

/** 订阅 `createStore` 顶层快照（供测试/调试用）。 */
export function subscribeSettingStore(listener: () => void): () => void {
  ensureWired();
  return store.subscribe(listener);
}

/** 测试辅助：按 key 直接派发模拟变更并验证精确路由。 */
export function emitSettingKeyForTest(key: string, value: unknown): void {
  setSettingRawForCache(key, value);
}
