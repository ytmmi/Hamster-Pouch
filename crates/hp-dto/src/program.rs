//! `program.*` 域的 DTO（D262 / D264）。
//!
//! **为什么单独成文件**：`lib.rs` 原本承载**全部**域的 DTO，D264 加了按需扫描的
//! 五个类型之后越过了 1200 行的硬门禁（`tools/check-line-count.mjs`）。
//! 程序域是**自成一体**的一块（候选 / 登记 / 档案 / 启动 / 按需扫描），
//! 因此整块搬进本文件——搬的是**位置**，不是**内容**（类型与字段一字未改，
//! 生成的 TS 也逐字相同）。
//!
//! 建模背景见 `docs/roadmap/program-panels-plan.md` §4.2（方案 C）：
//! 程序根目录在 `files` 里有一条**代表行**（`media_type = 'program'`），
//! 程序专属字段在 `programs`（迁移 `repo/0017`），运行明细在 `program_runs`。

use serde::Serialize;
use ts_rs::TS;
// ============================== program.*（D262，2026-12-08）==============================
//
// 程序是**文件夹级**实体（一个绿色版程序 = 一个目录），而既有索引是文件级的。
// 建模是「`files` 代表行 + `programs` 扩展表」（规划 §4.2 方案 C）：
// `file.query` / 相册成员 / tag / 标记 / 蓝图类目全部照旧按 `files.id` 走，
// 程序专属字段在 `programs`，运行明细在 `program_runs`。
//
// 命令域的划分理由：`file.*` 是"文件索引"域（每文件），`program.*` 是"程序实体与
// 启动"域（每程序根），两者生命周期不同。**不放进 `app.*`**：那一组明文写着
// "不属于任何业务域、不参与仓库上下文"，而启动程序必须带 `repoId`。

/// `program.candidates` 返回的一个候选目录（**尚未登记**，读完即弃、不落库）。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProgramCandidate {
    /// 目录相对源根的路径（`/` 分隔）。
    pub dir_relative_path: String,
    pub source_id: String,
    /// 命中的"这是程序目录"的正证据（`UnityPlayer.dll` / `*.xp3` / `Game.exe` …）。
    ///
    /// **只是建议，不是事实**（规划 §4.3）：用户确认后才落库。
    pub evidence: Vec<String>,
    /// 推断的主 exe 候选（按相似度粗排，第一个是建议值）。
    ///
    /// 空数组 = 这个目录里没有非黑名单的 exe（此时仍可登记，只是"未设置启动文件"）。
    pub exe_candidates: Vec<ProgramLaunchItem>,
    /// 该目录下是否还有一个"更像程序"的子目录（规划 §3.2 ① 的实测形态：
    /// `多娜多娜\多娜多娜ver1.1\`）。
    ///
    /// 面板据此给一句提示，由用户决定是否下移——**不自动下移**。
    pub nested_program_hint: Option<String>,
    /// **程序根是怎么判出来的**（规划 §4.3 的核心开放点）。
    ///
    /// 取值域是闭集（前端按它分档显示）：
    /// - `"fingerprint"`：**含 exe 的那一层自带引擎指纹** ⇒ 指纹自带边界，就是程序根；
    /// - `"direct"`：**含 exe 的那一层就是程序根**（父目录是"一堆程序"的集合）；
    /// - `"wrapped"`：**程序根是父目录**，含 exe 的那一层是"引擎层"（规划 §3.2 ① 的
    ///   反例：`多娜多娜ver1.1\` 有 exe，用户心里的程序是 `多娜多娜`）。
    ///
    /// **只是建议**：程序根仍由用户确认后登记（规划 §4.3 的半自动裁决），
    /// 发现侧**绝不自动登记**。
    pub root_kind: String,
}

/// 一个可启动项（主 exe 或备用启动项）。
#[derive(Serialize, TS, Clone)]
pub struct ProgramLaunchItem {
    /// 相对**程序根**的路径（不是相对源根）。
    pub path: String,
    /// 显示标签（缺省用文件名去扩展名）。
    pub label: String,
}

/// `program.candidates` 返回。
#[derive(Serialize, TS)]
pub struct ProgramCandidatesResult {
    pub candidates: Vec<ProgramCandidate>,
}

/// `program.register` 返回。
#[derive(Serialize, TS)]
pub struct ProgramRegisterResult {
    pub file_id: String,
    /// 本次是否真的新建了 `files` 代表行（`false` = 原来就登记过，幂等命中）。
    pub created: bool,
}

/// `program.unregister` 返回。
#[derive(Serialize, TS)]
pub struct ProgramUnregisterResult {
    pub removed: bool,
}

/// **程序预览的一条**（`program.list` 的分页元素）。
///
/// 与 [`AlbumFileItem`] 的差别是它带上了列表页要直接显示的程序字段
/// （图标状态 / 版本 / 显示名 / 运行统计快照）——列表页据此**零聚合**渲染，
/// 不必为每个格子再发一次 `program.get`。
#[derive(Serialize, TS)]
pub struct ProgramItem {
    /// = `files.id`（程序行的稳定身份，也是所有既有链路的挂点）。
    pub file_id: String,
    pub source_id: String,
    /// 程序根目录相对源根的路径（`/` 分隔）。
    pub dir_relative_path: String,
    /// 显示名（`programs.display_name` 优先，否则目录名）。**恒非空**。
    pub name: String,
    /// 主 exe 相对程序根的路径；`null` = 未设置（面板显示"未设置启动文件"）。
    pub exe_relative_path: Option<String>,
    pub version: Option<String>,
    /// 图标状态：0 = 未生成，1 = 已生成，-1 = 失败（失败不重复尝试）。
    pub icon_status: i64,
    /// 该程序文件行的**标记集合**（`file_marks`；`program` / `game` / `tool` …）。
    pub marks: Vec<String>,
    /// 目录项**自身**的字节数（`files.size`，**非递归**）。
    ///
    /// 口径见规划 §5.1：程序行的 `size` 是**目录项本身**的大小，不对整棵子树求和
    /// ——递归求和要把 GB 级目录读一遍，那是 §3.2 ⑦ 明令不做的性能黑洞。
    ///
    /// 因此它是**排序键 `size` 的数据来源**，不是"这个游戏占多少磁盘"。
    /// NTFS 上目录项常常是 0，排在末尾是诚实的结果，不是缺陷。
    #[ts(type = "number")]
    pub size: i64,
    #[ts(type = "number")]
    pub launch_count: i64,
    #[ts(type = "number")]
    pub total_run_seconds: i64,
    pub last_launched_at: Option<String>,
}

/// `program.list` 返回（键集游标分页，键与 `file.query` 同一套）。
#[derive(Serialize, TS)]
pub struct ProgramListResult {
    pub items: Vec<ProgramItem>,
    /// 下一页游标；`null` = 末页。原样回传即可续页。
    #[serde(rename = "nextCursor")]
    pub next_cursor: Option<String>,
}

/// 一次运行明细（`program.runStats` 的元素，也是 `program.get` 的 `recentRuns`）。
#[derive(Serialize, TS)]
pub struct ProgramRunItem {
    pub id: String,
    pub started_at: String,
    /// `null` = 会话未结算（应用被强杀 / 进程仍在跑）。
    pub ended_at: Option<String>,
    /// `null` = 尚未结算，**不得**当成 0 秒。
    #[ts(type = "number | null")]
    pub seconds: Option<i64>,
    /// `true` = 这个秒数是**估算**的（按该程序最长实测会话估），界面以 `≈` 显示。
    pub estimated: bool,
}

/// 运行统计的聚合（R7 的第 7 块内容）。
#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProgramRunStats {
    #[ts(type = "number")]
    pub launch_count: i64,
    #[ts(type = "number")]
    pub total_run_seconds: i64,
    pub last_launched_at: Option<String>,
    /// 其中**估算**出来的秒数（`estimated = 1` 的那些会话之和）。
    ///
    /// 单列这个字段是为了让界面能说清"≈3.5 小时里有 0.5 小时是估的"，
    /// 而不是只给一个混在一起的累计值（裁决 6 的附带要求）。
    #[ts(type = "number")]
    pub estimated_run_seconds: i64,
    /// 最近 N 次明细（按 `started_at` 倒序）。
    pub recent_runs: Vec<ProgramRunItem>,
}

/// `program.get` 返回：程序档案（样式 1 的七块内容全在这里）。
#[derive(Serialize, TS)]
pub struct ProgramDetail {
    /// 程序行的基础字段（与列表项同源，避免两处各拼一遍）。
    pub item: ProgramItem,
    /// 简介（`programs.description`）；`null` = 没填，界面渲染 `—`。
    pub description: Option<String>,
    /// 封面图的**裸文件名**（相对程序根）；`null` = 走"主 exe 图标 → 文字封面"回落。
    pub cover_file_name: Option<String>,
    /// 全部启动项（主 exe 恒为第一项）；空数组 = 还没有任何启动项。
    pub launches: Vec<ProgramLaunchItem>,
    /// 运行统计。
    pub stats: ProgramRunStats,
    /// 该程序带的所有**标记**（`file_marks`）与 **tag**（`file_tags`）**分两个字段**。
    ///
    /// 裁决 2 的重点：tag（自由命名、有词库、多值）与标记（固定清单、蓝图按 id 分派）
    /// 是**两个不同的功能**，面板里是两块、各自独立增删、互不写入对方的表。
    /// 合成一个字段的后果是可预见的：自定义 tag 会被拿去当标记匹配（永远匹配不上），
    /// 或者标记被写进 tag 表（蓝图读不到）。
    pub marks: Vec<String>,
    /// 该程序的 tag（人工 tag 的**名称**列表；自动 tag 不在本面板的编辑口径内）。
    pub tags: Vec<String>,
    /// 程序根目录的绝对路径（"在资源管理器中打开"用；**只读索引，不改磁盘**）。
    pub abs_path: String,
    /// 检测到的游戏引擎标识（如 `"renpy"` / `"krkr2"` / `"godot"` / `"unity"` / `"rpgmaker"`）。
    pub engine: Option<String>,
}

/// `program.update` 返回（与 `program.get` 同形，前端可直接替换状态）。
pub type ProgramUpdateResult = ProgramDetail;

/// `program.icon` 返回。
#[derive(Serialize, TS)]
pub struct ProgramIconResult {
    /// 图标缓存文件的**绝对路径**；`null` = 三档回落都拿不到（前端画文字封面）。
    pub path: Option<String>,
    /// 图标状态（0 / 1 / -1），与 `programs.icon_status` 同一口径。
    pub status: i64,
}

/// `program.launch` 返回。
///
/// **发出即返回**，不阻塞等待进程退出：启动是"发出即可"，UI 立刻显示"运行中"，
/// 退出由 `program.exited` 事件回报。这也保证 `ApiResponse` 不需要长连接。
#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProgramLaunchResult {
    pub run_id: String,
    pub started_at: String,
}

/// `program.launch` 的**拒绝**结果之一：主 exe 未设置时把候选带回前端。
///
/// 为什么不用错误返回：那不是失败，而是"还没配置"这个**合法状态**的正常应答
/// （规划 §8.3 第 6 行：主按钮永远显示，未设主 exe 时按钮可点并就地展开候选列表）。
#[derive(Serialize, TS)]
pub struct ProgramLaunchCandidates {
    pub candidates: Vec<ProgramLaunchItem>,
}

/// `program.launched` 事件载荷。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProgramLaunchedPayload {
    pub file_id: String,
    pub run_id: String,
}

/// `program.exited` 事件载荷（结算后广播，面板据此撤掉"运行中"标记）。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProgramExitedPayload {
    pub file_id: String,
    pub run_id: String,
    /// 本次会话的秒数（估算时也在这里，前端按 `estimated` 决定要不要加 `≈`）。
    #[ts(type = "number")]
    pub seconds: i64,
    pub estimated: bool,
    /// 进程退出码；`null` = 拿不到（被强杀 / 平台不支持）。
    #[ts(type = "number | null")]
    pub code: Option<i32>,
}

// ─────────────────── 程序候选探测的进度事件（D262 阶段 3）───────────────────
//
// 候选探测是**一条长任务**（大游戏库上要走很久），因此它有自己的三态事件族：
// `program.candidates.progress` / `.completed` / `.error`。
//
// **为什么不复用 `scan.*`**：那条事件族的"总量"口径是**文件数**（扫描器索引的文件），
// 而候选探测的总量是**目录数**——两者不是一回事，混用会让进度条显示"索引 n 个文件"
// 而用户以为在数程序。事件名分族正是为了让前端各按各的口径渲染。
//
// **为什么必须有终止事件**：前端在等 `program.candidates` 的应答；后台任务若
// 因任何原因没有发终止事件，界面就永远停在"正在探测"——因此 completed / error
// **恰好一条**（含 panic 收敛）。

/// `program.candidates.progress` 载荷（探测中的进度）。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProgramCandidatesProgressPayload {
    pub task_id: String,
    /// 本次探测的**范围根**（相对源根；空串 = 源根）。
    pub dir_prefix: String,
    /// 已枚举的目录数。
    #[ts(type = "number")]
    pub processed: u64,
    /// 目录总数**未知**（走之前不知道有多少）⇒ 0 = 不定进度条。
    #[ts(type = "number")]
    pub total: u64,
    /// 当前正在枚举的目录（相对源根）；让用户看得见"扫到哪儿了"。
    pub current: Option<String>,
}

/// `program.candidates.completed` 载荷（探测结束）。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProgramCandidatesCompletedPayload {
    pub task_id: String,
    pub dir_prefix: String,
    /// 找到的候选数（**不落库**：落库由用户点「登记选中」）。
    #[ts(type = "number")]
    pub found: u64,
    /// 是否被用户取消（取消不是错误；已扫到的部分照常作废——候选是"读完即用"的建议）。
    pub cancelled: bool,
}

/// `program.candidates.error` 载荷（探测失败）。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProgramCandidatesErrorPayload {
    pub task_id: String,
    pub dir_prefix: String,
    pub error: String,
}

// ─────────────────── 程序目录的按需扫描（D264）───────────────────
//
// 用户口径：「登记为程序后，"源"右键菜单增加"扫描媒体"，"扫描文档"，"扫描全量"」。
// 这三条菜单项走**一条**命令（`program.scopedScan`），用 `scope` 区分内容范围。
//
// **为什么单独一族事件而不复用 `scan.*`**：`scan.progress` 的"总量"口径是
// **整源**的文件数，而按需扫描的总量是**一棵子树**的文件数；两者混用会让浮窗
// 显示"索引 n 个文件"而用户以为在数整个源。更要紧的是**终止事件**：
// `scan.completed` / `scan.error` 已被整源扫描占用，前端分不清这次是整源扫描
// 还是按需扫描（树的刷新时机因此不同）。
//
// ⇒ 事件族：`program.scan.progress` / `program.scan.completed` / `program.scan.error`。

/// `program.scopedScan` 的请求。
#[derive(Serialize, TS, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ProgramScopedScanArgs {
    /// 程序根目录相对源根的路径（`/` 分隔）。
    pub dir_relative_path: String,
    /// 内容范围：`media` / `document` / `all`（**不接受 `none`**——那不需要一次扫描）。
    pub scope: String,
}

/// `program.scopedScan` 返回：任务 ID + 本轮统计。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProgramScopedScanResult {
    /// 长任务 ID（取消 / 浮窗按它定位）。
    pub task_id: String,
    /// 新建的索引行数。
    #[ts(type = "number")]
    pub indexed: u64,
    /// 内容变化重建的行数。
    #[ts(type = "number")]
    pub changed: u64,
    /// 未知类型跳过数。
    #[ts(type = "number")]
    pub skipped: u64,
    /// 是否被用户取消。
    pub cancelled: bool,
}

/// `program.scan.progress` 载荷（按需扫描的进度）。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProgramScanProgressPayload {
    pub task_id: String,
    pub source_id: String,
    /// 被扫的程序根目录（相对源根）。
    pub dir_relative_path: String,
    #[ts(type = "number")]
    pub processed: u64,
    /// 遍历阶段为 0（总数未知）；索引阶段为该子树的总数。
    #[ts(type = "number")]
    pub total: u64,
    /// `walking`（遍历目录）| `indexing`（逐文件索引）。
    pub phase: String,
    /// 正在处理的条目（相对路径）。
    pub current: Option<String>,
}

/// `program.scan.completed` 载荷（按需扫描结束）。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProgramScanCompletedPayload {
    pub task_id: String,
    pub source_id: String,
    pub dir_relative_path: String,
    /// 本次写入的内容范围（`media` / `document` / `all`）。
    pub scope: String,
    #[ts(type = "number")]
    pub indexed: u64,
    #[ts(type = "number")]
    pub changed: u64,
    #[ts(type = "number")]
    pub skipped: u64,
    pub cancelled: bool,
}

/// `program.scan.error` 载荷（按需扫描失败）。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProgramScanErrorPayload {
    pub task_id: String,
    pub source_id: String,
    pub dir_relative_path: String,
    pub error: String,
}

/// 一条被忽略的程序目录（`program.ignoredList` 返回元素）。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProgramIgnoreItem {
    pub source_id: String,
    pub dir_relative_path: String,
    pub created_at: String,
}

/// `program.ignoredList` 返回。
#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProgramIgnoredListResult {
    pub items: Vec<ProgramIgnoreItem>,
}

/// `program.ignore` / `program.unignore` 返回。
#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ProgramIgnoreResult {
    pub ignored: bool,
}

/// 外部文件拖入 WebView2 后经原生桥解析出的本地路径事件载荷（`program.drop.resolved`）。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProgramDropResolvedPayload {
    pub request_id: String,
    pub paths: Vec<String>,
}

/// `program.importExe` 成功导入的单条程序。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProgramImportExeItem {
    pub file_id: String,
    pub source_id: String,
    pub dir_relative_path: String,
    pub exe_relative_path: String,
    pub program_name: String,
    pub created: bool,
    pub source_mounted: bool,
    pub source_path: String,
}

/// `program.importExe` 跳过的条目与原因。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProgramImportExeSkipped {
    pub path: String,
    pub reason: String,
}

/// `program.importExe` 返回。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProgramImportExeResult {
    pub imported: Vec<ProgramImportExeItem>,
    pub skipped: Vec<ProgramImportExeSkipped>,
}
