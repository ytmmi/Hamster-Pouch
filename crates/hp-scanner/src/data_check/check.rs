//! **启动检查**的组合入口（D256）：格式归一 + 完整性清理，一次跑完。
//!
//! 顺序是刻意的——**格式归一在前**：它只看库里的行，与磁盘无关，几十毫秒就能收敛；
//! 完整性清理要 stat，遇到离线盘还会多花几次超时。先做不受外部影响的那一半。
//!
//! 两根线**互不短路**：格式归一失败（例如某个子步骤 SQL 出错）不该拦住完整性清理，
//! 反过来也一样。两者的报告各自带着自己的 `errors`，调用方合并成一条状态栏文案 + 一行诊断日志。
//!
//! `repo_id` 由调用方给：仓库库里不存它（权威在全局库的 `repos` 表），
//! 而 `sources.source_id` 是按仓库查的——这是唯一需要外部上下文的地方。

use std::path::Path;

use hp_media::ThumbnailCache;

use super::format::{DataFormatReport, normalize_data_format};
use super::missing::{MissingSweepReport, sweep_missing_index_rows};

/// 一次启动检查的完整结果。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StartupCheckReport {
    /// 数据格式归一（版本 / 改写了多少行 / 是否真的跑过）。
    pub format: DataFormatReport,
    /// 完整性清理（置位 / 删行 / 清缓存）。
    pub missing: MissingSweepReport,
    /// 整体失败的原因（库打不开）；空 = 两根线都跑到了。
    pub error: Option<String>,
}

impl StartupCheckReport {
    /// 是否改写了任何一行（未改写 = 静默，不打扰用户）。
    pub fn changed_rows(&self) -> u64 {
        self.format.changed_rows() + self.missing.changed_rows()
    }

    /// 合并两侧的非致命错误（诊断日志用）。
    pub fn errors(&self) -> Vec<String> {
        let mut out = self.format.errors.clone();
        out.extend(self.missing.errors.iter().cloned());
        out
    }
}

/// 跑一次完整的启动检查。
///
/// **不返回 Err**：库打不开之类的整体失败也折成 `report.error`——调用方（`repo.open`）
/// 不该因为一次卫生工作而让用户开不了仓库。
pub fn run_startup_check(
    repo_id: &str,
    repo_path: &Path,
    thumbnail_cache: Option<&ThumbnailCache>,
) -> StartupCheckReport {
    let mut report = StartupCheckReport::default();
    match normalize_data_format(repo_path) {
        Ok(format) => report.format = format,
        Err(e) => report.error = Some(format!("数据格式检查失败: {e}")),
    }
    match sweep_missing_index_rows(repo_id, repo_path, thumbnail_cache) {
        Ok(missing) => report.missing = missing,
        Err(e) => {
            let msg = format!("数据完整性检查失败: {e}");
            report.error = match report.error {
                Some(prev) => Some(format!("{prev}; {msg}")),
                None => Some(msg),
            };
        }
    }
    report
}
// SENTINEL-C
