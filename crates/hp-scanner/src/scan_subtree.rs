//! **按需扫描某个程序目录的内部**（D263 / 用户口径：「扫描媒体」/「扫描文档」/「扫描全量」）。
//!
//! ## 为什么单独成模块
//!
//! 它是扫描器的**第二个入口**，与"整源扫描"在语义上差得很远（见下面那张表），
//! 而整源扫描那个函数已经接近单文件行数上限（1200 行硬门禁）。
//! 把按需扫描拆出来之后，两条路各自能读懂，不必在一条 1500 行的函数里找差别。
//!
//! ## 它与整源扫描的**根本差别**
//!
//! | | 整源扫描（`scan_source`） | 按需扫描（`scan_program_subtree`） |
//! | --- | --- | --- |
//! | 遍历范围 | 整个源 | **一个目录子树** |
//! | 缺失检测 | 全源做（两步行） | **完全不做** |
//! | 行删除 | 磁盘上没了 ⇒ 两轮后真删 | **一行都不删** |
//! | 候选剪枝 | 生效 | **不生效**（用户点名要扫这里） |
//!
//! ### 为什么**完全不做缺失检测**
//!
//! 缺失检测的判据是"**索引里有、这次没遍历到**"——它隐含一个前提：
//! **这一轮遍历覆盖了整个源**，因此"没遍历到"才等价于"磁盘上没了"。
//!
//! 按需扫描只遍历**一个子树**，源里其它地方的文件**根本没被遍历到**——
//! 用同一套判据会把它们全部误判成"消失了"，于是删掉源里**其它目录**的成千上万行。
//! 那不是"清理"，是**数据损坏**。
//!
//! ⇒ 因此按需扫描**不做任何行删除**。被过滤掉的文件（媒体类型不在范围内）
//! **已有的行原样保留**——这是需求里点名要守住的规则。
//!
//! ## 候选剪枝为什么不生效
//!
//! 用户**点名**了这个目录，因此"它像不像程序"与本次扫描无关：
//! 一个程序目录里**套着**另一个游戏目录（很常见的"整合包"形态）是完全正常的，
//! 用户要的就是把它整个扫一遍。因此按需扫描**不剪任何东西**。
//!
//! ## 进度与取消
//!
//! 与整源扫描**同一套**（`ScanProgress` / `ScanOutcome`）：
//! 遍历阶段固定间隔上报、索引阶段逐文件上报、取消在**文件粒度**检查。

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use hp_core::{HpError, HpResult, MediaType, ProgramScanScope, Source, ThumbStatus};
use hp_repo::{RepoDb, ScanPrepareRow};
use walkdir::WalkDir;

use crate::media_type::detect_media_type;
use crate::scan_compute;
use crate::scan_pool;
use crate::scan_task::{DERIVATION_VERSION, Prepared, compute, pixel_cost};
use crate::scanner::{
    ScanOptions, ScanOutcome, ScanPhase, ScanProgress, Scanner, WALK_REPORT_INTERVAL,
    palette_locked,
};
use crate::walk_data::{PrepareMeta, WalkedFile, entry_stat};

impl Scanner {
    /// **按需扫描某个程序目录的内部**（D263 / 用户口径：「扫描媒体」/「扫描文档」/「扫描全量」）。
    ///
    /// ## 这是什么
    ///
    /// 用户在源面板右键一个**已登记的程序**，选「扫描媒体」/「扫描文档」/「扫描全量」，
    /// 就走这条入口：扫**这一个目录子树**，按用户选的**内容范围**过滤，
    /// 把命中的文件建成索引行。
    ///
    /// ## 与整源扫描的**根本差别**（这是本方法最容易搞错的地方）
    ///
    /// | | 整源扫描（`scan_source`） | 本方法（`scan_program_subtree`） |
    /// | --- | --- | --- |
    /// | 遍历范围 | 整个源 | **一个目录子树** |
    /// | 缺失检测 | 全源做（两步行） | **完全不做** |
    /// | 行删除 | 磁盘上没了 ⇒ 两轮后真删 | **一行都不删** |
    /// | 候选剪枝 | 生效 | **不生效**（用户点名要扫这里） |
    ///
    /// ### 为什么**完全不做缺失检测**
    ///
    /// 缺失检测的判据是"**索引里有、这次没遍历到**"——它隐含一个前提：
    /// **这一轮遍历覆盖了整个源**，因此"没遍历到"才等价于"磁盘上没了"。
    ///
    /// 本方法只遍历**一个子树**，源里其它地方的文件**根本没被遍历到**——
    /// 用同一套判据会把它们全部误判成"消失了"，于是删掉源里**其它目录**的成千上万行。
    /// 那不是"清理"，是**数据损坏**。
    ///
    /// ⇒ 因此本方法**不做任何行删除**。被过滤掉的文件（媒体类型不在范围内）
    /// **已有的行原样保留**——这是需求里点名要守住的规则。
    ///
    /// ## 候选剪枝为什么不生效
    ///
    /// 用户**点名**了这个目录，因此"它像不像程序"与本次扫描无关：
    /// 一个程序目录里**套着**另一个游戏目录（很常见的"整合包"形态）是完全正常的，
    /// 用户要的就是把它整个扫一遍。因此本方法**不剪任何东西**。
    ///
    /// ## 进度与取消
    ///
    /// 与整源扫描**同一套**（[`ScanProgress`] / [`ScanOutcome`]）：
    /// 遍历阶段固定间隔上报、索引阶段逐文件上报、取消在**文件粒度**检查。
    pub fn scan_program_subtree(
        &self,
        db: &mut RepoDb,
        source: &Source,
        dir_relative_path: &str,
        scope: ProgramScanScope,
        options: &ScanOptions,
        on_progress: &mut dyn FnMut(&ScanProgress),
    ) -> HpResult<ScanOutcome> {
        self.scan_program_subtree_with_cancel(
            None,
            db,
            source,
            dir_relative_path,
            scope,
            options,
            on_progress,
        )
    }

    /// [`Scanner::scan_program_subtree`] 的**外部取消标志**版本（长任务按 `task_id` 登记）。
    ///
    /// 参数比整源扫描多两个（目录 + 范围），因此按项目既有惯例定向豁免
    /// `too_many_arguments`（`scanner.rs` 的 `build_row` / `write_unreadable` 同款）。
    #[allow(clippy::too_many_arguments)]
    pub fn scan_program_subtree_with_cancel(
        &self,
        extra_cancel: Option<&AtomicBool>,
        db: &mut RepoDb,
        source: &Source,
        dir_relative_path: &str,
        scope: ProgramScanScope,
        options: &ScanOptions,
        on_progress: &mut dyn FnMut(&ScanProgress),
    ) -> HpResult<ScanOutcome> {
        self.reset();
        let mut outcome = ScanOutcome::default();
        let root = Path::new(&source.local_path);
        let dir_rel = dir_relative_path
            .trim()
            .trim_matches('/')
            .replace('\\', "/");
        if dir_rel.is_empty() {
            return Err(HpError::InvalidArgument(
                "按需扫描必须指定一个程序目录（不能是源根）".into(),
            ));
        }
        let scan_root = root.join(&dir_rel);
        if !scan_root.is_dir() {
            return Err(HpError::NotFound(format!("程序目录不存在: {dir_rel}")));
        }
        if scope == ProgramScanScope::None {
            // 范围 `none` = 不索引内部。这不是错误，但**什么都不做**也不对：
            // 调用方应当直接改那一列（`set_program_scan_scope`），不必起一次扫描。
            // 这里如实返回"什么都没做"而不是报错，免得调用方把它当成失败。
            return Ok(outcome);
        }

        // ── 1. 遍历（**只**这个子树） ──
        let mut entries: Vec<WalkedFile> = Vec::new();
        let mut last_walk_report = Instant::now();
        // **不剪任何东西**：用户点名了这棵子树，"它像不像程序"与本次扫描无关
        // （一个程序目录里套着另一个游戏目录是常见的"整合包"形态）。
        // 因此这里用 `for` 而不是 `while let` ——整源扫描那条路要 `skip_current_dir()`
        // （必须手拿 walker），这条路不需要。
        for entry in WalkDir::new(&scan_root).follow_links(false).into_iter() {
            if !self.wait_if_paused(extra_cancel)? {
                outcome.cancelled = true;
                return Ok(outcome);
            }
            match entry {
                Ok(e) if e.file_type().is_file() => {
                    let stat = entry_stat(&e);
                    entries.push(WalkedFile {
                        path: e.into_path(),
                        stat,
                        // **整个子树都受同一个范围约束**（用户点名了这棵子树）。
                        scope: Some(scope),
                    });
                    let discovered = entries.len() as u64;
                    if discovered == 1 || last_walk_report.elapsed() >= WALK_REPORT_INTERVAL {
                        last_walk_report = Instant::now();
                        on_progress(&ScanProgress {
                            processed: discovered,
                            total: 0,
                            phase: ScanPhase::Walking,
                            current: Some(dir_rel.clone()),
                        });
                    }
                }
                Ok(_) => {}
                Err(_) => continue,
            }
        }
        let total = entries.len() as u64;
        on_progress(&ScanProgress {
            processed: total,
            total: 0,
            phase: ScanPhase::Walking,
            current: None,
        });
        on_progress(&ScanProgress {
            processed: 0,
            total,
            phase: ScanPhase::Indexing,
            current: None,
        });

        let source_id = source.id.as_str();

        // ── 2. 串行准备 ──
        // 既有行**只取这棵子树里的那些**（不是全源）：整源快照在按需扫描里是纯浪费
        // （一个源几万行，按需扫一个程序目录却要把全源拉进内存）。
        let mut existing_rows: HashMap<String, ScanPrepareRow> = db
            .list_files_for_scan_in_subtree(source_id, &dir_rel)?
            .into_iter()
            .map(|row| (row.relative_path.clone(), row))
            .collect();
        let stored_derivation_version = db.derivation_version(source_id)?;
        let reuse_derivations = stored_derivation_version == Some(DERIVATION_VERSION);

        let mut prepared_list: Vec<Prepared> = Vec::with_capacity(entries.len());
        let prepare_chunk = (scan_pool::worker_count() * 32).clamp(1, 2048);
        for chunk in entries.chunks(prepare_chunk) {
            if !self.wait_if_paused(extra_cancel)? {
                outcome.cancelled = true;
                return Ok(outcome);
            }
            let metas = scan_pool::map_bounded(
                chunk,
                |_f: &WalkedFile| 1,
                |f: &WalkedFile| PrepareMeta {
                    media_type: detect_media_type(&f.path),
                },
            );
            for (found, meta) in chunk.iter().zip(metas) {
                let path = found.path.as_path();
                let relative = match path.strip_prefix(root) {
                    Ok(r) => r,
                    Err(_) => continue,
                };
                let relative_path = relative.to_string_lossy().replace('\\', "/");
                let media_type = match meta.media_type {
                    Some(mt) => mt,
                    None => {
                        outcome.skipped += 1;
                        continue;
                    }
                };
                // **范围过滤**：媒体类型不在范围内的文件**不建行**，
                // 但它**已有的行不删**（本方法完全不做行删除，见上面的说明）。
                if !scope.allows(media_type) {
                    continue;
                }
                let (size, mtime) = match found.stat.clone() {
                    Some(v) => v,
                    None => {
                        outcome.skipped += 1;
                        continue;
                    }
                };
                // **按需扫描不做"仅索引"**：被排除的子树是"照常索引、只是隐藏"，
                // 而这里是"用户点名要扫的子树"，两者不是一回事。
                let excluded = false;
                let existing = existing_rows.remove(&relative_path);
                let unchanged = match &existing {
                    Some(row) => {
                        !(options.full || row.size != size || row.mtime != mtime)
                            && row.index_only == excluded
                            && row.missing_status == 0
                    }
                    None => false,
                };
                let needs_audio_upgrade = media_type == MediaType::Audio
                    && existing
                        .as_ref()
                        .is_some_and(|row| row.content_hash.is_none());
                let unchanged = unchanged && !needs_audio_upgrade;
                let want_palette = matches!(media_type, MediaType::Image | MediaType::Video)
                    && !unchanged
                    && !palette_locked(existing.as_ref().and_then(|row| row.color_json.as_deref()));
                let image_probe = (media_type == MediaType::Image && !unchanged)
                    .then(|| scan_compute::probe_image(path));
                let existing_content_hash =
                    existing.as_ref().and_then(|row| row.content_hash.clone());
                let existing_perceptual_hash = existing
                    .as_ref()
                    .and_then(|row| row.perceptual_hash.clone());
                let existing_perceptual_hash_algo_version = existing
                    .as_ref()
                    .and_then(|row| row.perceptual_hash_algo_version);
                let existing_thumb_status = existing
                    .as_ref()
                    .map(|row| row.thumb_status)
                    .unwrap_or(ThumbStatus::NotGenerated);
                let existing_color_json = existing.as_ref().and_then(|row| row.color_json.clone());
                let existing_index_only = existing.as_ref().is_some_and(|row| row.index_only);
                prepared_list.push(Prepared {
                    path: path.to_path_buf(),
                    relative_path,
                    media_type,
                    size,
                    mtime,
                    unchanged,
                    existing_id: existing.as_ref().map(|row| row.id.clone()),
                    existing_marks: existing.map(|row| row.marks).unwrap_or_default(),
                    existing_content_hash,
                    existing_perceptual_hash,
                    existing_perceptual_hash_algo_version,
                    existing_thumb_status,
                    existing_color_json,
                    reuse_derivations,
                    existing_index_only,
                    want_palette,
                    image_probe,
                    excluded,
                });
            }
        }

        // ── 3. 并行计算 → 串行写库（与整源扫描同一套） ──
        const WRITE_COMMIT_ROWS: usize = 256;
        let compute_chunk = (scan_pool::worker_count() * 8).clamp(1, 4096);
        let mut processed: u64 = 0;
        let mut uncommitted: usize = 0;
        let mut in_tx = false;
        for chunk in prepared_list.chunks(compute_chunk) {
            if !self.wait_if_paused(extra_cancel)? {
                if in_tx {
                    db.commit_write_batch()?;
                }
                outcome.cancelled = true;
                return Ok(outcome);
            }
            if let Some(first) = chunk.first() {
                on_progress(&ScanProgress {
                    processed,
                    total,
                    phase: ScanPhase::Indexing,
                    current: Some(first.relative_path.clone()),
                });
            }
            let compute_options = options.clone();
            let computed = scan_pool::map_bounded(chunk, pixel_cost, move |p: &Prepared| {
                compute(p, &compute_options)
            });
            for (prep, comp) in chunk.iter().zip(computed) {
                if !self.wait_if_paused(extra_cancel)? {
                    if in_tx {
                        db.commit_write_batch()?;
                    }
                    outcome.cancelled = true;
                    return Ok(outcome);
                }
                on_progress(&ScanProgress {
                    processed,
                    total,
                    phase: ScanPhase::Indexing,
                    current: Some(prep.relative_path.clone()),
                });
                if !in_tx {
                    db.begin_write_batch()?;
                    in_tx = true;
                }
                if let Err(e) = self.write_one(db, source, prep, comp, &mut outcome) {
                    let _ = db.rollback_write_batch();
                    return Err(e);
                }
                processed += 1;
                uncommitted += 1;
                if uncommitted >= WRITE_COMMIT_ROWS {
                    db.commit_write_batch()?;
                    in_tx = false;
                    uncommitted = 0;
                }
            }
        }
        if in_tx {
            db.commit_write_batch()?;
        }
        on_progress(&ScanProgress {
            processed: total,
            total,
            phase: ScanPhase::Indexing,
            current: None,
        });

        // ── 4. **不做缺失检测、不删任何行** ──
        //
        // 理由见本方法的文档：这一轮**没有遍历整个源**，
        // "没遍历到"不等价于"磁盘上没了"，用它删行会删掉源里其它目录的成千上万行。
        //
        // 被范围过滤掉的文件**已有的行原样保留**（用户改了范围不等于要删旧数据）。
        Ok(outcome)
    }
}
