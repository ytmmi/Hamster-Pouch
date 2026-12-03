/**
 * 「关于」页（D140）的类型。
 *
 * 规则同其他 `types/*`：返回值字段用**蛇形**（serde 默认序列化，无 `rename_all`），
 * 命令参数键用驼峰（Tauri v2 自动映射）。
 */

/** `app.info` 的返回体：`docs/spec/commands-events.md` §3.19。 */
export interface AppInfo {
  /**
   * 安装包版本（D230 两条管线各一种形状）。
   *
   * 开发包：四段 `X.Y.Z.A-Alpha`（如 `0.1.1.1-Alpha`，`A` 是开发迭代号）；
   * 发布包：三段 `X.Y.Z`（可带 `-beta`，如 `0.1.1-beta`）。
   * 来源是构建期注入的 `HP_APP_VERSION`，见 `apps/desktop/src-tauri/src/version.rs`。
   */
  version: string;
  /** 编译管线：`dev`（开发包）或 `release`（发布包）。 */
  pipeline: string;
  /** 构建时间（本地时间，形如 `2026/11/05 23:10:42`）；取不到时为空串。 */
  build_time: string;
  /** 构建时 HEAD 短哈希；取不到时为空串。 */
  commit: string;
  /** 许可证 SPDX 标识。 */
  license: string;
  /** 项目仓库地址。 */
  repo_url: string;
}


/**
 * `update.check` / `update.status` 的返回体（契约 §3.20，RFC 0012 决策 10）。
 *
 * **字段是驼峰**：桥接层的 `UpdateStatus` 带 `rename_all = "camelCase"`（D77）。
 * 这一点与上面 `AppInfo` 的蛇形不同——事件载荷与自更新命令都走驼峰，别照抄邻居。
 */
export interface UpdateStatus {
  /**
   * 判定结果，与界面文案一一对应：
   * - `latest`：线上版本 ≤ 本机；
   * - `outdated`：可以 **exe 原地更新**；
   * - `full-package-required`：资产变了 ⇒ 只能整包，只给 Release 页链接；
   * - `ready`：已下载待安装（重启后仍可读回）；
   * - `error`：拉取或解析失败（**不得**降级成 `latest`）。
   */
  state: string;
  /** 本机版本（开发构建是四段 `X.Y.Z.A-Alpha`）。 */
  currentVersion: string;
  /** 编译管线：`dev` / `release`。开发构建要标注，且不误报整包。 */
  pipeline: string;
  latestVersion: string | null;
  publishedAt: string | null;
  notesUrl: string | null;
  /** 该版本会迁移数据库 ⇒ 回滚按钮必须置灰（回滚到旧版本读不了新库，D139）。 */
  migrations: boolean;
  /** 本地资产指纹；`null` = 开发构建，没有 `assets-rev.txt`。 */
  localAssetsRev: string | null;
  remoteAssetsRev: string | null;
  /** 失败原因码（`update_unavailable` / `update_invalid_manifest` / …），成功时为 null。 */
  error: string | null;
  /** 人可读的诊断串，仅供日志；界面文案按 `error` 码走 i18n。 */
  detail: string | null;
  /** 上一次更新失败的记录（自动回滚之后尤其需要）。 */
  lastError: string | null;
}

/** `update.progress` 事件的载荷（决策 10）。 */
export interface UpdateProgress {
  received: number;
  total: number;
  /** `downloading` / `verifying` */
  phase: string;
}
/** GitHub Releases API 里本项目关心的字段（只声明用得到的，其余忽略）。 */
export interface GitHubRelease {
  tag_name: string;
  html_url: string;
  name?: string | null;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string | null;
}
