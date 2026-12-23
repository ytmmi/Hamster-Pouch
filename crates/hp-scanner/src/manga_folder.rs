//! 扫描期直接含图目录的 `media_type = 'folder'` 登记与默认 `manga` 打标（A2 裁决，不剪枝）。

use std::collections::HashSet;

use hp_core::{
    FileId, FileIndexRow, FileMark, HpResult, MediaType, Source, SourceId, ThumbStatus,
    VerifyStatus, time::now_iso,
};
use hp_hash::{ContentHash, PerceptualHash};
use hp_repo::RepoDb;

use crate::scan_task::Prepared;
use crate::scanner::ScanOutcome;

/// 收集并登记所有非根、非排除的直接含图目录，返回其相对路径清单（供 `walked` 防误判缺失）。
pub(crate) fn record_direct_image_folders(
    db: &mut RepoDb,
    source_id: &str,
    prepared_list: &[Prepared],
    outcome: &mut ScanOutcome,
) -> HpResult<Vec<String>> {
    let mut dirs: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for prep in prepared_list {
        if prep.excluded || prep.media_type != MediaType::Image {
            continue;
        }
        if let Some((parent, _)) = prep.relative_path.rsplit_once('/')
            && !parent.is_empty()
            && seen.insert(parent.to_string())
        {
            dirs.push(parent.to_string());
        }
    }

    for rel_dir in &dirs {
        let folder_id = match db.get_file_by_path(source_id, rel_dir)? {
            Some(row) => row.id.as_str().to_string(),
            None => {
                let id = FileId::generate();
                let now = now_iso();
                db.upsert_file(&FileIndexRow {
                    id: id.clone(),
                    source_id: SourceId::from_raw(source_id),
                    relative_path: rel_dir.clone(),
                    media_type: MediaType::Folder,
                    content_hash: None,
                    content_hash_algo: None,
                    content_hash_algo_version: None,
                    perceptual_hash: None,
                    perceptual_hash_algo: None,
                    perceptual_hash_algo_version: None,
                    size: 0,
                    mtime: now.clone(),
                    scan_time: now,
                    verify_status: VerifyStatus::Ok,
                    thumb_status: ThumbStatus::NotGenerated,
                    missing_status: 0,
                    media_info_json: None,
                    width: None,
                    height: None,
                    marks: Vec::new(),
                })?;
                outcome.indexed += 1;
                id.as_str().to_string()
            }
        };
        if !db.is_mark_dismissed(&folder_id, "manga")? {
            db.add_file_mark(&folder_id, "manga")?;
        }
    }
    Ok(dirs)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_file_row(
    id: FileId,
    source: &Source,
    relative_path: &str,
    media_type: MediaType,
    marks: Vec<FileMark>,
    size: i64,
    mtime: &str,
    content: Option<ContentHash>,
    perceptual: Option<PerceptualHash>,
    verify_status: VerifyStatus,
    thumb_status: ThumbStatus,
    media_info_json: Option<String>,
    dims: Option<(u32, u32)>,
) -> FileIndexRow {
    FileIndexRow {
        id,
        source_id: source.id.clone(),
        relative_path: relative_path.to_string(),
        media_type,
        marks,
        content_hash: content.as_ref().map(|c| c.value.clone()),
        content_hash_algo: content.as_ref().map(|c| c.algo.clone()),
        content_hash_algo_version: content.as_ref().map(|c| c.algo_version),
        perceptual_hash: perceptual.as_ref().map(|p| p.value.clone()),
        perceptual_hash_algo: perceptual.as_ref().map(|p| p.algo.clone()),
        perceptual_hash_algo_version: perceptual.as_ref().map(|p| p.algo_version),
        size,
        mtime: mtime.to_string(),
        width: dims.map(|(w, _)| w),
        height: dims.map(|(_, h)| h),
        scan_time: now_iso(),
        verify_status,
        thumb_status,
        missing_status: 0,
        media_info_json,
    }
}
