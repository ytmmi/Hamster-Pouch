/**
 * 设置值的**读取与热加载**（宿主项与面板项共用）。
 *
 * 声明的唯一权威在 `packages/config`：宿主项看 `settings.ts` 的 `SYSTEM_SETTING_DECLS`、
 * 面板项看 `panels.ts` 各面板的 `settings[]`。本文件不重写缺省值 / 解析规则，只做三件事：
 *
 * 1. 推出**落库键**（宿主项即 id；面板项 `panel.<panel_id>.<key>`，面板标准第 5.3 节）；
 * 2. 用 `normalizeHostSettingValue` / `normalizePanelSettingValue` 归一化读取结果
 *    ——两者共用同一份内核（`packages/config/src/settingValue.ts`），未知/非法取值一律
 *    回落声明缺省（失败关闭；设置值不参与任何表达式求值）；
 * 3. **四条独立触发源**（任一条可用即可生效；只靠事件会出现"改了设置没反应"）：
 *
 * | 触发源 | 覆盖的场景 |
 * | --- | --- |
 * | 同窗口本地广播（`settingChangeStore`） | 「全部设置」浮层就在本窗口：写完即生效，不等 IPC |
 * | `setting.changed` 事件 | 跨窗口（独立面板窗口）与后端其它写入方 |
 * | 窗口重新获得焦点 | 关掉「全部设置」浮层后回到面板 |
 * | 面板被激活 / 变为可见 | 后台标签期间改的设置，切回来即生效 |
 *
 * 面板设置与宿主设置**只有落库键与归一化入口不同**，订阅逻辑同一份，因此共用一个内核
 * （`useStoredSetting`），四条触发源本身也只有一份（`useSettingReload`，D212）；
 * `panels/imageviewer/useViewerSettings.ts` 是该面板多项设置的专用读取（一次读全部键），
 * 触发源同样复用 `useSettingReload`。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { listenHp } from "./events";

import {
  normalizeHostSettingValue,
  normalizePanelSettingValue,
  panelSettingStorageKey,
  type PanelSettingValue,
  type SettingValue,
} from "@hamster-pouch/config";

import type { PanelRenderCtx } from "../core/panelRegistry";
import { subscribeSettingChanged } from "../core/settingChangeStore";
import {
  fetchSettingKey,
  hasSettingRaw,
  peekSettingRaw,
  subscribeSettingKey,
} from "../core/settingStore";
import { usePanelActivity } from "./panelActivity";

/**
 * 通用内核：读取并订阅**一项**设置（按落库键），返回归一化后的值。
 *
 * 已收口至集中式 `core/settingStore.ts`：
 * - 全局仅 1 个 `setting.changed` 与 1 个节流焦点监听（消除 57 处 Alt-Tab IPC 风暴）；
 * - 任一设置修改仅通知订阅了该 `storageKey` 的组件，其余 0 IPC、0 重渲染。
 */
export function useStoredSetting<T>(
  storageKey: string,
  normalize: (raw: unknown) => T | undefined,
  fallback: T,
  panelApi?: PanelRenderCtx["api"],
): T {
  const normalizeRef = useRef(normalize);
  normalizeRef.current = normalize;

  const readNormalized = useCallback((): T => {
    if (!hasSettingRaw(storageKey)) return fallback;
    const next = normalizeRef.current(peekSettingRaw(storageKey));
    return next !== undefined ? next : fallback;
  }, [storageKey, fallback]);

  const [value, setValue] = useState<T>(readNormalized);

  useEffect(() => {
    const sync = (): void => {
      const next = readNormalized();
      setValue((prev) => (Object.is(prev, next) ? prev : next));
    };
    const unsub = subscribeSettingKey(storageKey, sync);
    sync();
    return unsub;
  }, [storageKey, readNormalized]);

  // 面板从后台切回前台时轻量复核（复用单键缓存去重）。
  usePanelActivity(panelApi, ({ isVisible, isActive }) => {
    if (isVisible && isActive && !hasSettingRaw(storageKey)) {
      void fetchSettingKey(storageKey);
    }
  });

  return value;
}

/**
 * 设置热加载的**四条触发源**——全仓唯一实现（D212）。
 *
 * 只有一条通路是**不够**的：事件是本进程外的一次往返（订阅时机、运行时环境都可能让它不达），
 * 而设置是「用户当下就要看到结果」的交互，必须有本地兜底。四条互相独立，任一条可用即可生效：
 *
 * | 触发源 | 覆盖的场景 |
 * | --- | --- |
 * | 同窗口本地广播（`settingChangeStore`） | 「全部设置」浮层就在本窗口：写完即生效，不等 IPC |
 * | `setting.changed` 事件 | 跨窗口（独立面板窗口）与后端其它写入方 |
 * | 窗口重新获得焦点 | 关掉「全部设置」浮层后回到面板 |
 * | 面板被激活 / 变为可见 | 后台标签期间改的设置，切回来即生效 |
 *
 * `reload` 必须是**幂等**的：一次切换可能触发多次（激活与可见各一次），它只该「读最新值 →
 * 覆盖本地状态」，不该做有副作用的推进。`panelApi` 缺省时少一条触发源（测试 / 非 dockview 宿主）。
 */
export function useSettingReload(
  reload: () => void | Promise<void>,
  panelApi?: PanelRenderCtx["api"],
): void {
  // 初次读取。
  useEffect(() => {
    void reload();
  }, [reload]);

  // 触发源 1：同窗口写入（「全部设置」浮层就在本窗口，写完即生效）。
  useEffect(() => subscribeSettingChanged(() => void reload()), [reload]);

  // 触发源 2：后端广播（跨窗口与其它写入方）。
  useEffect(() => {
    let dispose: (() => void) | undefined;
    let cancelled = false;
    void listenHp("setting.changed", () => {
      void reload();
    })
      .then((unlisten) => {
        // 注册期间组件已卸载：立刻退订，避免监听器泄漏。
        if (cancelled) unlisten();
        else dispose = unlisten;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [reload]);

  // 触发源 3：窗口重新获得焦点（关掉设置浮层后必然发生）。
  useEffect(() => {
    const onFocus = () => void reload();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [reload]);

  // 触发源 4：面板从后台标签回到前台（后台期间改的设置此时补齐）。
  // 订阅口只有一处（`shared/panelActivity.ts`）：激活与可见两个维度都算「回到前台」，
  // 但判据必须同时成立——只看 `isVisible` 会在「点了别的组」时也重读，只看 `isActive`
  // 则会在用户明明看着本面板时漏读（dockview 的语义见 `panelForeground.ts`）。
  usePanelActivity(panelApi, ({ isVisible, isActive }) => {
    if (isVisible && isActive) void reload();
  });
}

// ============================== 面板设置 ==============================

/**
 * 读取并订阅**一项面板设置**；返回归一化后的标量，声明缺项时返回 `undefined`。
 *
 * `panelApi` 由 dockview 面板注入（独立单面板窗口传恒激活替身），用于"面板重新可见时
 * 补读一次"；不传也能工作（少一条触发源）。
 */
export function usePanelSettingValue(
  panelId: string,
  key: string,
  panelApi?: PanelRenderCtx["api"],
): PanelSettingValue | undefined {
  return useStoredSetting(
    panelSettingStorageKey(panelId, key),
    (raw) => normalizePanelSettingValue(panelId, key, raw),
    normalizePanelSettingValue(panelId, key, undefined),
    panelApi,
  );
}

/** 布尔面板设置（`switch` / `checkbox`）的读取与实时刷新。 */
export function usePanelSwitch(
  panelId: string,
  key: string,
  options: { api?: PanelRenderCtx["api"]; fallback?: boolean } = {},
): boolean {
  const value = usePanelSettingValue(panelId, key, options.api);
  // 声明缺项（或声明本身不合法）时才用调用方的兜底值——正常路径上缺省来自注册表。
  return typeof value === "boolean" ? value : (options.fallback ?? false);
}

// ============================== 宿主设置 ==============================

/**
 * 读取并订阅**一项宿主设置**（`ui.*` / `layout.*`；声明在 `packages/config/src/settings.ts`）。
 *
 * 与面板设置同款四条触发源；落库键就是设置 id 本身。
 */
export function useHostSettingValue(
  key: string,
  panelApi?: PanelRenderCtx["api"],
): SettingValue | undefined {
  return useStoredSetting(
    key,
    (raw) => normalizeHostSettingValue(key, raw),
    normalizeHostSettingValue(key, undefined),
    panelApi,
  );
}

/** 布尔宿主设置（`switch` / `checkbox`）的读取与实时刷新。 */
export function useHostSwitch(
  key: string,
  options: { api?: PanelRenderCtx["api"]; fallback?: boolean } = {},
): boolean {
  const value = useHostSettingValue(key, options.api);
  return typeof value === "boolean" ? value : (options.fallback ?? false);
}
