/**
 * 程序域的**前端类型**（`program.*`，D262 / `commands-events.md` §3.21）。
 *
 * 返回值 / 事件负载的字段名来自 `packages/shared-types`（由 `hp-dto` 的 ts-rs 生成，
 * 禁手改）。这里只补**命令参数**与"前端专用的视图模型"：
 *
 * - 命令参数键一律 camelCase（Tauri v2 自动映射）；
 * - `ProgramLaunchOutcome` 是 `program.launch` 的应答形状：成功时 `run` 非空，
 *   "未设置主 exe"时 `run == null` + `candidates` 非空（**不是错误**，是合法状态）。
 */

import type {
  ProgramCandidatesResult,
  ProgramCandidatesCompletedPayload,
  ProgramCandidatesErrorPayload,
  ProgramCandidatesProgressPayload,
  ProgramDetail,
  ProgramDropResolvedPayload,
  ProgramIconResult,
  ProgramIgnoreItem,
  ProgramIgnoredListResult,
  ProgramIgnoreResult,
  ProgramImportExeItem,
  ProgramImportExeResult,
  ProgramImportExeSkipped,
  ProgramItem,
  ProgramLaunchItem,
  ProgramListResult,
  ProgramRegisterResult,
  ProgramRunStats,
  ProgramScopedScanArgs,
  ProgramScopedScanResult,
  ProgramScanCompletedPayload,
  ProgramScanErrorPayload,
  ProgramScanProgressPayload,
  ProgramUnregisterResult,
} from "@hamster-pouch/shared-types";

export type {
  ProgramCandidatesResult,
  ProgramCandidatesCompletedPayload,
  ProgramCandidatesErrorPayload,
  ProgramCandidatesProgressPayload,
  ProgramDetail,
  ProgramDropResolvedPayload,
  ProgramIconResult,
  ProgramIgnoreItem,
  ProgramIgnoredListResult,
  ProgramIgnoreResult,
  ProgramImportExeItem,
  ProgramImportExeResult,
  ProgramImportExeSkipped,
  ProgramItem,
  ProgramLaunchItem,
  ProgramListResult,
  ProgramRegisterResult,
  ProgramRunStats,
  ProgramScopedScanArgs,
  ProgramScopedScanResult,
  ProgramScanCompletedPayload,
  ProgramScanErrorPayload,
  ProgramScanProgressPayload,
  ProgramUnregisterResult,
};

/** `program.candidates` 的参数。 */
export interface ProgramCandidatesArgs {
  repoId: string;
  /** 只探某个源；缺省 = 全部已挂载源（**范围**：后端据此只探那一个源）。 */
  sourceId?: string;
  /** 只探某个目录前缀（相对源根）；缺省 = 源根（**范围**：后端据此只探那棵子树）。 */
  dirPrefix?: string;
}

/** `program.register` 的参数。 */
export interface ProgramRegisterArgs {
  repoId: string;
  sourceId: string;
  /** 程序根目录相对源根的路径（`/` 分隔）。 */
  dirRelativePath: string;
  /** 主 exe **相对程序根**的路径；缺省 = 未设置（面板显示"未设置启动文件"）。 */
  exeRelativePath?: string;
  /** 显示名；缺省 = 用目录名。 */
  name?: string;
}

/** `program.update` 的 patch。 */
export interface ProgramUpdatePatch {
  exeRelativePath?: string;
  version?: string;
  description?: string;
  displayName?: string;
  coverFileName?: string;
  /**
   * **备用启动项**（D268 修 D-2）：**整体替换**，不是增量。
   *
   * `alt_launches_json` 这一列从迁移 `0017` 就建好了，但此前**没有任何写入口**——
   * `Game_CN.exe` / `Game_JP.exe` 这类"同名不同用途"的启动项只能靠登记时的建议值，
   * 用户改不了（那是缺陷 D-2 的形态）。
   *
   * 语义是"这一组"而不是"一条"：增量会让"删掉中间一条"变成两条命令。
   * 每一项都要过后端与主 exe 同一道校验（相对路径、不逃逸、是文件）。
   */
  altLaunches?: { path: string; label?: string }[];
  /**
   * 要**清空**的字段名（`exeRelativePath` / `version` / `description` /
   * `displayName` / `coverFileName` / `altLaunches`）。
   *
   * 三态全靠这两个字段表达：**字段缺省 = 不动**、**出现在 `clear` 里 = 清空**、
   * **给值 = 写入**。不要用空串代替"清空"——`displayName` 的空串与 `null` 语义不同
   * （前者是个空名字，后者是"用目录名"）。
   */
  clear?: string[];
}

/** `program.launch` 的参数。 */
export interface ProgramLaunchArgs {
  repoId: string;
  fileId: string;
  /** 启动项索引；缺省 0 = 主 exe。 */
  launchIndex?: number;
}

/**
 * `program.launch` 的应答。
 *
 * **发出即返回**：`run` 非空表示已经 `spawn` 成功，进程退出由 `program.exited`
 * 事件回报（面板据此撤掉"运行中"标记）。
 */
export interface ProgramLaunchOutcome {
  run: {
    runId: string;
    startedAt: string;
  } | null;
  /** 未设置主 exe 时的候选（成功时为空数组）。 */
  candidates: ProgramLaunchItem[];
  /** 解析后的目标文件绝对路径（诊断用，不参与任何入参）。 */
  resolvedPath: string | null;
}

/** `program.icon` 的应答（比生成的 DTO 多一个 `source` 诊断字段）。 */
export interface ProgramIconOutcome {
  path: string | null;
  /** 0 未生成 / 1 已生成 / -1 失败（失败不重复尝试，除非 refresh）。 */
  status: number;
  /** `cache` / `exe` / `dir` / `none`，只用于诊断与门禁。 */
  source: string;
}

/**
 * `source.programRoots` 的元素：一个**已登记的程序根**（D272 / 规划 §15.12 裁决 1）。
 *
 * 它是**角标三态的唯一判据源**：「源」面板与媒体预览的目录视图**共用这一条**，
 * 不各自再判（`sourceMenu.ts` 头注释写死了这条纪律：判据只有一处，两处真值必然漂移）。
 *
 * 与 `SourceTreeNode.is_program` 的分工必须分清——前者是**前缀**语义（"在不在某个根
 * 之下"，后端已给），后者回答的是"我**自己**是不是根"，只有这份清单能给。
 */
export interface ProgramRootRef {
  /** 所属源：相对路径**只在源内唯一**，因此判据必须按源过滤。 */
  sourceId: string;
  /** 相对源根的路径，与 `files.relative_path` 同口径（`/` 分隔）。 */
  relativePath: string;
  /** 程序行的 `files.id`（「在程序预览里定位」与「取消登记」都要它）。 */
  fileId: string;
}

/** `source.programRoots` 的应答（`roots` 为空是合法结果，不是错误）。 */
export interface ProgramRootsOutcome {
  roots: ProgramRootRef[];
}
