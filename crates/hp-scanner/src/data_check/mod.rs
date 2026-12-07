//! 启动期数据检查（D256）：**数据完整性** + **数据格式**。
//!
//! 用户口径（2026-12-04）：「启动时检查数据完整性和数据格式，当数据格式陈旧时进行转换，
//! 如当前的开发数据，当文件缺失时即时移除索引，如当前的开发数据。此处的数据主要指用户数据，
//! 如视频、图像、音频等被管理的文件。」
//!
//! 两根线，都只在 `repo.open`（以及首次运行建库后）跑一次，**不占长任务闸门**：
//!
//! - `format`：索引行里带版本口径的列（`mtime` 形状 / `color_refs.color_json` 版本 /
//!   已废弃的 `subtype` / `thumb_status` 取值域）与 `DATA_FORMAT_VERSION` 不一致时归一，
//!   然后把版本戳写进 `repo_meta`。**不依赖媒体源在线**——它只看库里的行。
//! - `missing`：媒体源里的索引行所指的文件**已经不在了**时清掉那一行（连同标签 / 评分 /
//!   相册成员 / 标记 / 批注）。这是 D233 的两步清理在**启动时**的即时版：D233 只能等下一次
//!   扫描，而"开仓就看到一排点不开的空格子"是当下就发生的体验问题。
//!
//! ## 三条刻意的不变量
//!
//! 1. **源目录不在 = 源离线，不是文件没了**。整源跳过（移动硬盘、网络盘没挂、U 盘拔掉）。
//!    少了这条判断，插着空读卡器开一次应用就会把整库几百个标签连带成员一起抹掉。
//! 2. **只删"上一轮就已经确认缺失"的行**（`missing_status != 0`）。启动时没有"完整遍历"
//!    这层保证，单次 stat 失败（杀软占用、权限、瞬时 IO 错误）不能升级成删除——这正是
//!    D233 把清理拆成两步的理由，这里沿用同一条口径。首次发现的只置位，下结论留到下一轮扫描。
//! 3. **格式归一先于完整性清理**。归一是纯库内改写（与磁盘无关），先跑它，
//!    即使后面的清理因为源离线而什么都没做，格式也已经收敛。
//!
//! ## 为什么不用 `task_shell`
//!
//! `tools/check-task-shell.mjs` 断言长任务的登记 / panic 收敛 / 收尾只在
//! `commands/task_shell.rs` 里。启动检查是**短任务**（真实开发库 1 124 行：格式 2 ms、
//! 完整性 62 ms，且只 stat 上一轮已经可疑的行），跑完就把结果交给前端一条状态栏文案，
//! 没有进度浮窗、没有取消、没有单任务闸门。因此它照着"不抢闸门、不起事件族"的样子写。

mod check;
pub mod format;
pub mod missing;

pub use check::{StartupCheckReport, run_startup_check};
pub use format::{DATA_FORMAT_VERSION, DataFormatReport, normalize_data_format};
pub use missing::{
    MISSING_STATUS_ROOT_DELETED, MissingSweepReport, mark_source_rows_root_deleted,
    sweep_missing_index_rows,
};
