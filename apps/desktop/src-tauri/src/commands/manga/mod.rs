//! 漫画命令族（`manga.*`）：列表、元信息、页列表、单页图像与封面。

pub(crate) mod cover;
pub(crate) mod pages;

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use hp_core::{FileIndexRow, HpError, HpResult, MediaType};
use hp_dto::{MangaChapterItem, MangaMetaView};
use hp_repo::FileQueryFilter;
use serde::Serialize;
use tauri::State;

use crate::AppState;
use crate::commands::shared::{ApiResponse, api_from_hp, with_repo};

/// `manga.list` 返回的单条漫画项。
#[derive(Serialize, Clone)]
pub(crate) struct MangaListItem {
    pub(crate) id: String,
    pub(crate) source_id: String,
    pub(crate) relative_path: String,
    pub(crate) media_type: String,
    pub(crate) display_name: String,
    pub(crate) marks: Vec<String>,
    pub(crate) size: i64,
    pub(crate) mtime: String,
}

/// 解析文件绝对路径与源记录。
pub(crate) fn resolve_manga_path(
    db: &hp_repo::RepoDb,
    file_id: &str,
) -> HpResult<(FileIndexRow, PathBuf)> {
    let row = db
        .get_file(file_id)?
        .ok_or_else(|| HpError::NotFound(format!("漫画对象不存在: {file_id}")))?;
    let source = db
        .get_source(row.source_id.as_str())?
        .ok_or_else(|| HpError::NotFound(format!("媒体源不存在: {}", row.source_id.as_str())))?;
    let abs = Path::new(&source.local_path).join(&row.relative_path);
    Ok((row, abs))
}

fn default_display_name(row: &FileIndexRow) -> String {
    let base = row
        .relative_path
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(&row.relative_path);
    if row.media_type == MediaType::Folder {
        return base.to_string();
    }
    Path::new(base)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(base)
        .to_string()
}

/// 按 A2 裁决折叠祖先目录：若父文件夹被标记为 `manga`，其子目录/压缩包在漫画预览中收起。
fn fold_ancestor_manga_children(rows: Vec<FileIndexRow>) -> Vec<FileIndexRow> {
    let marked_folders: HashSet<(String, String)> = rows
        .iter()
        .filter(|r| r.media_type == MediaType::Folder)
        .map(|r| {
            (
                r.source_id.as_str().to_string(),
                r.relative_path
                    .replace('\\', "/")
                    .trim_matches('/')
                    .to_string(),
            )
        })
        .collect();

    rows.into_iter()
        .filter(|r| {
            let norm = r.relative_path.replace('\\', "/");
            let norm = norm.trim_matches('/');
            let src = r.source_id.as_str().to_string();
            let mut cursor = norm;
            while let Some((parent, _)) = cursor.rsplit_once('/') {
                if marked_folders.contains(&(src.clone(), parent.to_string())) {
                    return false;
                }
                cursor = parent;
            }
            true
        })
        .collect()
}

/// manga.list：列出仓库内带 `manga` 标记的对象（含 A2 祖先目录折叠）。
#[tauri::command]
pub(crate) fn manga_list(
    repo_id: String,
    source_id: Option<String>,
    dir_prefix: Option<String>,
    state: State<AppState>,
) -> ApiResponse<Vec<MangaListItem>> {
    api_from_hp(with_repo(&state, &repo_id, |db| {
        let mut collected = Vec::new();
        let mut cursor = None;
        let filter = FileQueryFilter {
            media_types: &[],
            source_id: source_id.as_deref(),
            dir_prefix: dir_prefix.as_deref(),
        };
        loop {
            let (page, next) = db.query_files(&repo_id, &filter, cursor.as_ref(), 1000)?;
            for row in page {
                if row.marks.iter().any(|m| m.as_str() == "manga") {
                    collected.push(row);
                }
            }
            if next.is_none() || collected.len() >= 10_000 {
                break;
            }
            cursor = next;
        }
        let folded = fold_ancestor_manga_children(collected);
        let items = folded
            .into_iter()
            .map(|r| MangaListItem {
                id: r.id.as_str().to_string(),
                source_id: r.source_id.as_str().to_string(),
                display_name: default_display_name(&r),
                relative_path: r.relative_path,
                media_type: r.media_type.as_str().to_string(),
                marks: r
                    .marks
                    .into_iter()
                    .map(|m| m.as_str().to_string())
                    .collect(),
                size: r.size,
                mtime: r.mtime,
            })
            .collect();
        Ok(items)
    }))
}

/// manga.meta：探测漫画的源类型、加密状态、页数与章节列表。
#[tauri::command]
pub(crate) fn manga_meta(
    repo_id: String,
    file_id: String,
    state: State<AppState>,
) -> ApiResponse<MangaMetaView> {
    api_from_hp(with_repo(&state, &repo_id, |db| {
        let (row, abs) = resolve_manga_path(db, &file_id)?;
        let abs_str = abs.to_string_lossy().to_string();
        match row.media_type {
            MediaType::Archive => {
                let probe = state.doc_worker.call(
                    "manga.probe_archive",
                    serde_json::json!({ "path": abs_str }),
                )?;
                Ok(MangaMetaView {
                    file_id,
                    source_kind: "archive".into(),
                    encrypted: probe
                        .get("encrypted")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false),
                    page_count: probe
                        .get("image_count")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0) as usize,
                    first_page_key: probe
                        .get("first_image_key")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string()),
                    chapters: Vec::new(),
                })
            }
            MediaType::Folder => {
                let probe = state
                    .doc_worker
                    .call("manga.probe_folder", serde_json::json!({ "path": abs_str }))?;
                let chapters: Vec<MangaChapterItem> = probe
                    .get("chapters")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .map(|c| MangaChapterItem {
                                key: c
                                    .get("key")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string(),
                                title: c
                                    .get("title")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("")
                                    .to_string(),
                                kind: c
                                    .get("kind")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("folder")
                                    .to_string(),
                                page_count: c
                                    .get("page_count")
                                    .and_then(|v| v.as_u64())
                                    .unwrap_or(0)
                                    as usize,
                                cover_hint: c
                                    .get("cover_hint")
                                    .and_then(|v| v.as_str())
                                    .map(|s| s.to_string()),
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                let direct_count = probe
                    .get("direct_image_count")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0) as usize;
                let total_pages = if direct_count > 0 {
                    direct_count
                } else {
                    chapters.iter().map(|c| c.page_count).sum()
                };
                let first_page_key = probe
                    .get("first_image")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .or_else(|| chapters.first().and_then(|c| c.cover_hint.clone()));
                Ok(MangaMetaView {
                    file_id,
                    source_kind: "folder".into(),
                    encrypted: false,
                    page_count: total_pages,
                    first_page_key,
                    chapters,
                })
            }
            MediaType::Pdf => {
                let res = state
                    .doc_worker
                    .call(
                        "manga.probe_pdf_page_count",
                        serde_json::json!({ "path": abs_str }),
                    )
                    .unwrap_or(serde_json::Value::Null);
                let count = res.get("count").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                Ok(MangaMetaView {
                    file_id,
                    source_kind: "pdf".into(),
                    encrypted: count == 0,
                    page_count: count,
                    first_page_key: if count > 0 { Some("0".into()) } else { None },
                    chapters: Vec::new(),
                })
            }
            _ => Err(HpError::InvalidArgument(format!(
                "对象不是支持的漫画来源: {}",
                row.media_type.as_str()
            ))),
        }
    }))
}
