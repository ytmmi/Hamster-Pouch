//! **数据完整性**检查：媒体源里被索引的文件已经不在了 → 即时移除索引行（D256）。
//!
//! ## 与 D233 的分工
//!
//! D233 的清理写在**扫描**的收尾里：首次发现磁盘上没有 → 只置 `missing_status = 1`，
//! **下一轮**扫描确认仍然不在 → 才真删行（连同标签 / 评分 / 相册成员 / 标记 / 批注 / 封面）。
//! 这个两步法是刻意的：一步删会让"网络盘掉线 30 秒""移动硬盘刚拔掉""扫描中途被结束"
//! 把整库连同用户数据一起抹掉。
//!
//! 但扫描只在用户**主动扫描**、实时监听发现变化、或定期兜底调度（6 小时）时才跑。
//! 于是用户断网/换盘几天后打开应用，看到的仍是一排点不开的空格子——这正是缺陷 0049
//! 的观感，只是触发路径不同（文件在应用关闭期间被删掉）。本模块把**已经等过一次**的那一步
//! 提前到开仓时执行。
//!
//! ## 三道闸门（缺一条就会误删用户数据）
//!
//! 1. **只处理已挂载的源**（`mounted = 1`）。
//! 2. **源目录必须存在**：`local_path` 不是目录 ⇒ 整个源跳过。移动硬盘没插、网络盘没连、
//!    U 盘拔掉时，库里每一行都"不存在"，一次开仓就能把整库标签抹掉。
//! 3. **只删已经确认过一轮的行**（`missing_status != 0`）。启动时没有"完整遍历"这层保证，
//!    单次 stat 失败（杀软占用、权限、瞬时 IO 错误）不能升级成删除。
//!    首次发现的**只置位**（与 D233 的第一步同形），下一轮扫描或下一次开仓再下结论。
//!
//! ## 为什么每源只查四列
//!
//! `list_file_locations_by_source` 只取 `(id, relative_path, missing_status, content_hash)`，
//! stat 次数**等于"上一轮已可疑的行数"**而不是全表——健康库上这条路径几乎零成本
//! （真实开发库 1 124 行实测 62 ms，其中绝大部分是那 2 次 stat 与收尾的删行）。

use std::collections::BTreeMap;
use std::path::Path;

use hp_core::{HpResult, VerifyStatus};
use hp_media::ThumbnailCache;
use hp_repo::RepoDb;

use crate::source_path::{SourceRootState, classify_source_root};

/// `missing_status` = **源根目录被删除**时的取值（D258）。
///
/// **为什么它要与 1（文件确实没了）区分开**：`1` 的含义是"上一轮**完整遍历**
/// 确认过这个文件不在了"；而根目录被删除时，我们**只 stat 了一下**，根本没遍历过——
/// 文件很可能只是**搬走了**（在源根目录内的子目录之间，或整个根目录换了位置）。
///
/// 两者若混为一谈，后果是**真删用户数据**：开发数据的「音乐」源重新定位后，
/// 启动检查会在扫描的移动识别之前把那 256 行连同 256 条相册成员与 1 条评分一起删掉——
/// 移动识别根本没机会把它们接回原 id。
///
/// 因此：**只有一次完整遍历（源扫描）才能把这一档升级成"确实没了"并删除**。
/// 启动检查（只 stat、不遍历）只置位、不删。
pub const MISSING_STATUS_ROOT_DELETED: i64 = 2;

/// 一次启动完整性检查的结果（只用于日志与前端状态栏文案）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MissingSweepReport {
    /// stat 过的源数（目录不在的源不计）。
    pub sources_checked: u64,
    /// 因为源目录不存在而**整源跳过**的源数（源离线：盘没插、网没连）。
    pub sources_skipped: u64,
    /// 根目录**被删除**（父目录还在）的源数：这些源的行被置为缺失，但**不删**。
    pub sources_deleted: u64,
    /// 首次发现磁盘上没有、只置位的行数（与扫描的第一步同形）。
    pub marked: u64,
    /// 真删掉的行数（此前已确认缺失、这回仍然不在）。
    pub removed: u64,
    /// 清掉的缩略图 / 预览 / 波形缓存文件数（按内容哈希，见下）。
    pub cache_files: u64,
    /// 非致命错误（有值不影响其它源继续处理）。
    pub errors: Vec<String>,
}

impl MissingSweepReport {
    /// 是否有任何一行被改写过。
    pub fn changed_rows(&self) -> u64 {
        self.marked + self.removed
    }
}

/// 扫描仓库库的全部媒体源，把**确已消失**的文件索引行按 D233 的口径收敛。
///
/// `thumbnail_cache` 为 `None` 时只动库、不碰磁盘（测试与精简环境）。
///
/// 顺序是：先标记、再删行、**最后**判缓存。判哈希必须在删行之后——行还躺在表里的时候，
/// 它自己就会让 `has_visible_content_hash` 恒真，缓存永远清不掉（D233 记过的坑）。
pub fn sweep_missing_index_rows(
    repo_id: &str,
    repo_path: &Path,
    thumbnail_cache: Option<&ThumbnailCache>,
) -> HpResult<MissingSweepReport> {
    let mut db = RepoDb::open(repo_path)?;
    // 仓库库里**不存 repo_id**（权威在全局库的 `repos` 表，见 database-schema 4.1），
    // 所以必须由调用方带进来——这也是唯一需要外部上下文的地方。
    let sources = db.list_sources(repo_id)?;
    let mut report = MissingSweepReport::default();
    // 内容哈希 → 被删掉的 file_id：删完之后按哈希判"还有没有别人要这份缓存"。
    let mut vanished: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut file_ids: Vec<String> = Vec::new();

    for source in sources {
        if !source.mounted {
            continue;
        }
        let root = Path::new(&source.local_path);
        // **根目录三态**（D258）：「路径被删除」与「源离线」必须分开——前者要清陈旧
        // 索引，后者要等盘回来。判据只有一条：**父目录还在不在**。
        let state = classify_source_root(&source.local_path);
        if state == SourceRootState::Offline {
            // 源离线不是"文件没了"——整源跳过，一行都不标。
            report.sources_skipped += 1;
            continue;
        }
        report.sources_checked += 1;
        let locations = match db.list_file_locations_by_source(source.id.as_str()) {
            Ok(rows) => rows,
            Err(e) => {
                report
                    .errors
                    .push(format!("源 {} 读索引失败: {e}", source.id.as_str()));
                continue;
            }
        };
        if state == SourceRootState::Deleted {
            // 路径被删除：整源的行都指向"已经不存在的路径"，全部置缺失位。
            //
            // **只置位、不删行**：根目录没了，文件很可能只是搬走了（开发数据的「音乐」源
            // 有 228 行的文件仍在磁盘上，只是换了位置）。用户可以「重新定位源路径」，
            // 下一轮扫描靠移动识别把行接回原 id，标签 / 评分 / 相册成员因此不丢。
            report.sources_deleted += 1;
            for loc in locations {
                if loc.missing_status != 0 {
                    continue;
                }
                // 置 **2** 而不是 1：这一档的语义是"根目录没了、文件可能只是搬走了"，
                // 只有完整遍历（扫描）才能确认它真的没了。见 MISSING_STATUS_ROOT_DELETED。
                if let Err(e) = db.update_file_status(
                    &loc.id,
                    VerifyStatus::Missing,
                    MISSING_STATUS_ROOT_DELETED,
                ) {
                    report
                        .errors
                        .push(format!("源 {} 置缺失失败: {e}", source.id.as_str()));
                } else {
                    report.marked += 1;
                }
            }
            continue;
        }
        for loc in locations {
            if root.join(&loc.relative_path).exists() {
                continue;
            }
            if loc.missing_status == 0 {
                // 第一次发现：只置位。保留标签 / 相册成员 / 批注（RFC 0001 与 D233 的口径）。
                if let Err(e) = db.update_file_status(&loc.id, VerifyStatus::Missing, 1) {
                    report
                        .errors
                        .push(format!("源 {} 置缺失失败: {e}", source.id.as_str()));
                } else {
                    report.marked += 1;
                }
                continue;
            }
            // **只有 1 档**（"上一轮完整遍历确认过文件没了"）才真删。
            // 2 档（根目录被删除）必须留着——文件可能只是搬走了，
            // 要等扫描的移动识别去认领它。启动检查（只 stat、不遍历）
            // 分不清"文件没了"与"文件搬了"，因此**没有资格**删这一档。
            if loc.missing_status != 1 {
                continue;
            }
            if let Some(hash) = loc.content_hash.clone() {
                vanished.entry(hash).or_default().push(loc.id.clone());
            }
            file_ids.push(loc.id);
        }
    }

    if !file_ids.is_empty() {
        report.removed = db.delete_files(&file_ids)?;
        if let Some(cache) = thumbnail_cache {
            for hash in vanished.keys() {
                if db.has_visible_content_hash(hash)? {
                    continue;
                }
                report.cache_files += cache.purge_hash(hash);
            }
        }
    }
    Ok(report)
}

/// 把某源**全部**索引行置为「根目录已删除」（只置位、不删行）。
///
/// 与本模块的启动检查是**同一份口径**：置 `missing_status = 2` +
/// `verify_status = missing`，标签 / 评分 / 相册成员 / 批注一律保留。
///
/// 扫描器在源根目录被删除时也调它（`scanner.rs`）——同一个问题只该有一个答案，
/// 两处各写一份必然漂移。
pub fn mark_source_rows_root_deleted(db: &mut RepoDb, source_id: &str) -> HpResult<u64> {
    let mut marked = 0u64;
    for loc in db.list_file_locations_by_source(source_id)? {
        if loc.missing_status != 0 {
            continue;
        }
        db.update_file_status(&loc.id, VerifyStatus::Missing, MISSING_STATUS_ROOT_DELETED)?;
        marked += 1;
    }
    Ok(marked)
}
// SENTINEL-N
