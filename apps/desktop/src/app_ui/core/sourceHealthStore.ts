/**
 * 媒体源**路径健康**的模块级 store（D258）。
 *
 * ## 为什么要有它
 *
 * 点击「源」或「含该源对象的相册」时，需要回答一个问题：**这个源现在该不该扫描？**
 * 判据是「源路径是不是还指向一个存在的目录」——它要读磁盘，**只有后端知道**
 * （`hp_scanner::classify_source_root`：父目录还在不在）。
 *
 * ## 为什么放在模块级 store 而不是 AppContext
 *
 * 与 `taskStore` 同一条理由（D205）：路径状态会被多个面板读（源面板点源、相册面板点相册），
 * 放进 AppContext 会让每次状态变化都换掉 `ctxValue` 的身份，于是**所有面板**重渲染、
 * 全部库查询重跑一遍。放独立 store，只有真正订阅它的面板会重渲染。
 */

import { createStore } from "./createStore";

/** 源路径的三态（与后端 `hp_scanner::SourceRootState` 同口径）。 */
export type SourceRootState = "available" | "deleted" | "offline";

/** 一个源的路径状态。 */
export interface SourceHealth {
  sourceId: string;
  rootState: SourceRootState;
  /** 该源的索引行数（界面如实说明"会波及多少条旧索引"）。 */
  fileCount: number;
  /** 路径是否已失效（`rootState === "deleted"`）。 */
  pathInvalid: boolean;
}

/**
 * 路径状态快照。
 *
 * `null` = 还没取过（此刻**不该**当成"健康"——那会让"路径已失效"的源被跳过）。
 */
export type SourceHealthMap = ReadonlyMap<string, SourceHealth>;

const store = createStore<SourceHealthMap>(new Map());

/** 当前快照（引用只在内容变化时更换）。 */
export function getSourceHealth(): SourceHealthMap {
  return store.get();
}

/** 写入一份新的路径状态。 */
export function setSourceHealth(next: SourceHealthMap): void {
  store.set(next);
}

/** 某个源的路径状态；没取过则 `undefined`。 */
export function healthOf(sourceId: string): SourceHealth | undefined {
  return store.get().get(sourceId);
}

/**
 * 这个源**该不该**在点击时自动扫描？
 *
 * 判据（**只有一条**，与后端同口径）：
 * - `deleted`（路径被删除）⇒ **该扫**：这一扫会把陈旧索引置位、让界面不再显示空格子，
 *   并把"路径已失效"如实报给用户。
 * - `offline`（盘没插）⇒ **不扫**：扫了也是白扫（扫描会报"源离线"），而且会把
 *   用户的移动硬盘折腾一遍。
 * - `available`（在线）⇒ **不扫**：路径是好的，点它不该起一个长任务——
 *   用户要扫描可以右键点「扫描-基础」，增删改的检测交给实时监听与定期兜底。
 *
 * **未知（没取过状态）⇒ 不扫**：宁可少扫一次，也不要在状态未知时给用户弹浮窗。
 */
export function shouldScanOnClick(sourceId: string): boolean {
  return healthOf(sourceId)?.rootState === "deleted";
}

/**
 * 这个源**是否需要提示「重新定位源路径」**。
 *
 * 路径被删除时，库里的行很可能只是"搬走了"（文件还在磁盘上，只是换了位置）。
 * 重新定位后，下一轮扫描靠移动识别接回原行，标签 / 评分 / 相册成员因此保住。
 */
export function needsRelocateHint(sourceId: string): boolean {
  return healthOf(sourceId)?.rootState === "deleted";
}

/** 相册 id → 该相册成员中**路径可疑**的源 id 列表。 */
export type SuspectAlbumSources = ReadonlyMap<string, readonly string[]>;

const albumStore = createStore<SuspectAlbumSources>(new Map());

/** 当前的相册 → 可疑源映射。 */
export function getSuspectAlbumSources(): SuspectAlbumSources {
  return albumStore.get();
}

/** 写入相册 → 可疑源映射。 */
export function setSuspectAlbumSources(next: SuspectAlbumSources): void {
  albumStore.set(next);
}
