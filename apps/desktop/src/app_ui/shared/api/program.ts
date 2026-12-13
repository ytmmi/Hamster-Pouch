/**
 * 程序域命令封装（`program.*`，D262 / `docs/spec/commands-events.md` §3.21）。
 *
 * **D76 迁移状态：已包装** —— 九条命令都返回 `{ ok, data?, error? }`，这里一律经
 * [`invokeApi`] 解包（`check:commands` 断言"已包装命令的前端封装经 invokeApi"）。
 *
 * **前端永远不传路径给 `program.launch`**：只传 `fileId` + `launchIndex`，
 * 真正的 exe 路径由后端从 `programs` 表取并做三道校验（规划 §13.1 ②）。
 * 这不是"约定"，是安全边界——面板里也没有任何输入框能构造出路径。
 */

import { invokeApi } from "./call";

import type {
  ProgramCandidatesArgs,
  ProgramCandidatesResult,
  ProgramDetail,
  ProgramIconOutcome,
  ProgramIgnoreResult,
  ProgramIgnoredListResult,
  ProgramImportExeResult,
  ProgramLaunchArgs,
  ProgramLaunchItem,
  ProgramLaunchOutcome,
  ProgramListResult,
  ProgramRegisterArgs,
  ProgramRegisterResult,
  ProgramRunStats,
  ProgramScopedScanArgs,
  ProgramScopedScanResult,
  ProgramUnregisterResult,
  ProgramRootsOutcome,
  ProgramUpdatePatch,
} from "../types";

/**
 * 列出**尚未登记**的程序候选（读完即用，**不落库**）。
 *
 * 探测只读目录项、不读文件内容；已登记的程序根整支跳过。
 *
 * **这是一条异步长任务**（D262 阶段 3）：后端在后台线程走文件系统，
 * 进度与取消走 `program.candidates.*` 事件族（见 `core/taskStore.ts`）。
 * 本函数在探测跑完时**返回候选列表**——进度事件与取消按钮由面板另接。
 *
 * **范围**（`sourceId` / `dirPrefix`）：两者都**缩小**探查范围，
 * 缺省才是"整个仓库"。前端应当**按需传范围**（面板默认给"当前源 / 当前目录"），
 * 否则一次调用就是整棵树。
 */
export function programCandidates(args: ProgramCandidatesArgs): Promise<ProgramCandidatesResult> {
  return invokeApi<ProgramCandidatesResult>("program_candidates", {
    repoId: args.repoId,
    sourceId: args.sourceId ?? null,
    dirPrefix: args.dirPrefix ?? null,
  });
}

/**
 * 把某目录登记为程序（建 `files` 代表行 + `programs` 行，**幂等**）。
 *
 * 重复登记返回原 `fileId` 且 `created === false`；用户已填的版本 / 简介 / 显示名
 * **不会被覆盖**。
 */
export function programRegister(args: ProgramRegisterArgs): Promise<ProgramRegisterResult> {
  return invokeApi<ProgramRegisterResult>("program_register", {
    repoId: args.repoId,
    args: {
      sourceId: args.sourceId,
      dirRelativePath: args.dirRelativePath,
      exeRelativePath: args.exeRelativePath ?? null,
      name: args.name ?? null,
    },
  });
}

/** 取消登记（**只删索引，不碰磁盘**）。`ignore = true` 时同时加入忽略清单，防止全自动扫描再次登记。 */
export function programUnregister(
  repoId: string,
  fileId: string,
  ignore = false,
): Promise<ProgramUnregisterResult> {
  return invokeApi<ProgramUnregisterResult>("program_unregister", { repoId, fileId, ignore });
}

/** 将某目录加入程序忽略清单（若已登记为程序则一并取消登记）。 */
export function programIgnore(
  repoId: string,
  sourceId: string,
  dirRelativePath: string,
): Promise<ProgramIgnoreResult> {
  return invokeApi<ProgramIgnoreResult>("program_ignore", { repoId, sourceId, dirRelativePath });
}

/** 将某目录从程序忽略清单移除（下次扫描可重新自动识别）。 */
export function programUnignore(
  repoId: string,
  sourceId: string,
  dirRelativePath: string,
): Promise<ProgramIgnoreResult> {
  return invokeApi<ProgramIgnoreResult>("program_unignore", { repoId, sourceId, dirRelativePath });
}

/** 列出已忽略的程序目录清单。 */
export function programIgnoredList(
  repoId: string,
  sourceId?: string | null,
): Promise<ProgramIgnoredListResult> {
  return invokeApi<ProgramIgnoredListResult>("program_ignored_list", {
    repoId,
    sourceId: sourceId ?? null,
  });
}

/** 将嵌套程序根上移一层（如 `多娜多娜/多娜多娜ver1.1` → `多娜多娜`）。 */
export function programPromoteParent(
  repoId: string,
  fileId: string,
): Promise<ProgramRegisterResult> {
  return invokeApi<ProgramRegisterResult>("program_promote_parent", { repoId, fileId });
}

/** 程序预览的取数口（键集游标分页；`nextCursor` 原样回传即可续页）。 */
export function programList(
  repoId: string,
  cursor?: string | null,
  limit?: number,
): Promise<ProgramListResult> {
  return invokeApi<ProgramListResult>("program_list", {
    repoId,
    cursor: cursor ?? null,
    limit: limit ?? null,
  });
}

/** 程序档案（含扩展字段 + 统计 + 启动项）。 */
export function programGet(repoId: string, fileId: string): Promise<ProgramDetail> {
  return invokeApi<ProgramDetail>("program_get", { repoId, fileId });
}

/** 改版本 / 简介 / 主 exe / 封面 / 显示名（**索引侧**）。返回更新后的档案。 */
export function programUpdate(
  repoId: string,
  fileId: string,
  patch: ProgramUpdatePatch,
): Promise<ProgramDetail> {
  return invokeApi<ProgramDetail>("program_update", { repoId, fileId, patch });
}

/**
 * 取（或生成）程序图标，返回缓存文件的**绝对路径**。
 *
 * `path === null` = 三档回落都拿不到，前端画**文字封面**（第 ③ 档）。
 * `refresh` 为真时忽略 `icon_status = -1` 的"不重试"口径。
 */
export function programIcon(
  repoId: string,
  fileId: string,
  refresh = false,
): Promise<ProgramIconOutcome> {
  return invokeApi<ProgramIconOutcome>("program_icon", { repoId, fileId, refresh });
}

/**
 * **启动**一个已登记的程序。
 *
 * 三道安全边界全在后端（只启动库里的路径 / `canonicalize` 后仍在程序根下 /
 * `hidden_command` + `arg`）。本函数能表达的输入只有 `fileId` 与启动项序号。
 *
 * 未设置主 exe 时**不是错误**：返回 `run === null` + `candidates` 非空，
 * 面板据此就地展开候选列表。
 */
export function programLaunch(args: ProgramLaunchArgs): Promise<ProgramLaunchOutcome> {
  return invokeApi<ProgramLaunchOutcome>("program_launch", {
    repoId: args.repoId,
    fileId: args.fileId,
    launchIndex: args.launchIndex ?? null,
  });
}

/** 运行统计明细（最近 N 次 + 聚合，含 `estimatedRunSeconds`）。 */
export function programRunStats(repoId: string, fileId: string): Promise<ProgramRunStats> {
  return invokeApi<ProgramRunStats>("program_run_stats", { repoId, fileId });
}

/**
 * 取**封面**（D268 / 规划 §15.6）。
 *
 * 与 [`programIcon`] **是两件事**，不要混用：
 * - 这条返回 `programs.cover_file_name` 指向的**原图绝对路径**（用户指定的那张脸）；
 * - `programIcon` 返回缓存里的 **WebP 图标**（从 exe 或目录图生成）。
 *
 * 档案面板此前把两者混在一起（三元表达式两个分支返回同一个值），于是
 * "设了封面也看不出区别"——那正是缺陷 D-3。
 *
 * `candidates` 是程序根这一层里可用作封面的图片（裸文件名），供「设为封面」。
 */
export function programCover(
  repoId: string,
  fileId: string,
): Promise<{ path: string | null; candidates: string[] }> {
  return invokeApi<{ path: string | null; candidates: string[] }>("program_cover", {
    repoId,
    fileId,
  });
}

/**
 * 把某个**裸文件名**定为封面（只改索引，**不复制、不改名任何磁盘文件**）。
 *
 * 传空串 = 清除封面（回落到图标 → 文字封面）。
 *
 * 前端只传文件名、**不传路径**：后端会校验它是裸文件名、就在程序根这一层、且是图片
 * （见 `commands/program/cover.rs` 的三道校验）。这条纪律与 `programLaunch` 同源。
 */
export function programSetCover(
  repoId: string,
  fileId: string,
  fileName: string,
): Promise<ProgramDetail> {
  return invokeApi<ProgramDetail>("program_set_cover", { repoId, fileId, fileName });
}

/** 从本机图片文件设置自定义封面（拷贝到用户封面目录，被替换的旧自定义封面标记为可清理缓存）。 */
export function programSetCustomCover(
  repoId: string,
  fileId: string,
  sourcePath: string,
): Promise<ProgramDetail> {
  return invokeApi<ProgramDetail>("program_set_custom_cover", {
    repoId,
    fileId,
    sourcePath,
  });
}

/**
 * 主 exe 的候选（**读文件系统、不落库**；D268 修 D-1）。
 *
 * 与 `programCandidates` 的 `exeCandidates` 同一套判据，但作用对象是**已登记**的程序根
 * ——那正是"补设主 exe"最需要它的时刻（旧版只有未登记的目录拿得到候选）。
 *
 * **当前主 exe 恒排第一**（哪怕它已不在磁盘上：用户才知道"设过但没了"）。
 */
export function programExeCandidates(
  repoId: string,
  fileId: string,
): Promise<{ candidates: ProgramLaunchItem[] }> {
  return invokeApi<{ candidates: ProgramLaunchItem[] }>("program_exe_candidates", {
    repoId,
    fileId,
  });
}

/**
 * 在系统资源管理器中打开这个程序的目录（裁决 8 的**替代动作**）。
 *
 * 入参只有 `fileId`——路径由后端从 `files` 表取，并且必须是**已登记的程序行**。
 * 前端因此构造不出任意路径（与 `program.launch` 同一条纪律）。
 */
export function programReveal(repoId: string, fileId: string): Promise<void> {
  return invokeApi<void>("program_reveal", { repoId, fileId });
}

/**
 * **按需扫描一个程序目录的内部**（D264 /「扫描媒体」「扫描文档」「扫描全量」）。
 *
 * **异步长任务**：进度走 `program.scan.progress`，收尾走 `program.scan.completed`
 * / `program.scan.error`（**不复用** `scan.*`——那条族是整源扫描的，前端分不清
 * 这次扫的是整源还是一棵子树）。本函数在后台跑完时**返回本轮统计**。
 *
 * `scope` 的取值域是 `media` / `document` / `all`（**不接受 `none``**：
 * 那不需要一次扫描，直接改那一列即可）。后端会把这个范围记进
 * `programs.scan_scope`，因此之后的整源扫描也按它索引这个程序目录的内部。
 */
export function programScopedScan(
  repoId: string,
  sourceId: string,
  args: ProgramScopedScanArgs,
): Promise<ProgramScopedScanResult> {
  return invokeApi<ProgramScopedScanResult>("program_scoped_scan", {
    repoId,
    sourceId,
    args: {
      dirRelativePath: args.dirRelativePath,
      scope: args.scope,
    },
  });
}

/**
 * 全仓库**已登记的程序根**（`source.programRoots`，D272 / 规划 §15.12 裁决 1）。
 *
 * 纯读、不落库、跨源聚合——**角标三态的唯一判据源**。
 *
 * ## 为什么归在 `program.*` 的封装里，命令却叫 `source.programRoots`
 *
 * 命令名按**消费方**归域（源面板与媒体预览目录视图都在回答关于"目录"的问题），
 * 但它的**语义主体**是程序（已登记的程序根）。前端这两个消费点本来就已经在 import
 * 本模块（源面板要 `programRegister`、媒体预览要 `programIcon`），把封装放这里
 * 不新增一条 import 方向；`check:commands` 只断言"命令 ↔ 封装函数"的存在与
 * `invokeApi`，与文件位置无关。
 *
 * ## 拿它做什么
 *
 * - `programBadgeTier()`（`programLink.ts`）的 `roots` 参数；
 * - "在程序预览里定位"（按 `fileId` 找到程序行）。
 *
 * **不要用它替代 `source.tree` 的 `is_program`**：那条是后端算好的前缀判据，
 * 已经下推到了建树过程里；这里给的是"哪些路径**是**根"的清单，两者互补。
 */
export function sourceProgramRoots(repoId: string): Promise<ProgramRootsOutcome> {
  return invokeApi<ProgramRootsOutcome>("source_program_roots", { repoId });
}

/** 从资源管理器拖入 `.exe` 文件：推断程序目录并幂等登记为程序。 */
export function programImportExe(
  repoId: string,
  exePaths: string[],
): Promise<ProgramImportExeResult> {
  return invokeApi<ProgramImportExeResult>("program_import_exe", { repoId, exePaths });
}
