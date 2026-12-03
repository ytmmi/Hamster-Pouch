/**
 * 程序自更新命令（RFC 0012 决策 5 / 决策 10，契约 §3.20）。
 *
 * **这四条命令的参数里没有任何地址**——manifest 地址、主机白名单、`sha256` 的来源
 * 全部写死在 Rust。理由（决策 5）：`csp: null` 意味着一次 XSS 就能调任意 IPC 命令，
 * 若 `update.download` 接受前端传入的 `url + sha256`，攻击者传一份自洽的地址与哈希
 * 即可让应用「下载并安装任意 exe」，校验形同虚设。
 *
 * 因此前端能做只有：**表达意图**（检查 / 下载 / 安装 / 回滚），不能指定来源。
 *
 * **D76 迁移状态：已包装**。
 */

import { invokeApi } from "./call";

import type { UpdateStatus } from "../types/app";

/**
 * `update.check`：拉线上清单并判定。
 *
 * 失败**不会**折叠成「已是最新」——后端落 `error` 态并带错误码，由界面按码渲染文案。
 * 把「查不到」说成「您已是最新」是在替用户做一个我们并不知道的断言。
 */
export function updateCheck(): Promise<UpdateStatus> {
  return invokeApi<UpdateStatus>("update_check");
}

/** `update.status`：读上一次检查的结果，**不发任何请求**（重启后恢复「已下载待安装」）。 */
export function updateStatus(): Promise<UpdateStatus | null> {
  return invokeApi<UpdateStatus | null>("update_status");
}

/** `update.download`：下载并校验（进度经 `update.progress` 事件）。目标版本由 Rust 决定。 */
export function updateDownload(): Promise<void> {
  return invokeApi<void>("update_download");
}

/** `update.apply`：拉起 helper 完成原地替换。**命令返回后本进程退出**。 */
export function updateApply(): Promise<void> {
  return invokeApi<void>("update_apply");
}

/** `update.rollback`：回滚到上一版本（`migrations: true` 的版本会被拒绝）。 */
export function updateRollback(): Promise<void> {
  return invokeApi<void>("update_rollback");
}
