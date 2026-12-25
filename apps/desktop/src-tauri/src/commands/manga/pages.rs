//! 漫画页列表与单页图像提取/缓存（`manga.pages` / `manga.pageImage`）。
//!
//! 预览压缩分级（用户裁定 2026-12）：
//! - **封面 / 缩略图档（`max_side_px <= 640`）**：缓存键带 `.thumb.webp` 档位后缀，由
//!   `hp-doc-worker` 缩放并压缩为 WebP（回退 JPEG）；
//! - **阅读器原页（`max_side_px > 640`）**：保留原始格式与原始分辨率，不做重压，
//!   仅依赖 `cache.mangaMaxMB` LRU 总量上限控制磁盘占用。

use std::path::{Path, PathBuf};
use std::time::Duration;

use hp_core::{HpError, HpResult, MediaType};
use hp_dto::{MangaPageImageView, MangaPageListView};
use serde_json::json;
use sha2::{Digest, Sha256};
use tauri::State;

use crate::AppState;
use crate::commands::manga::resolve_manga_path;
use crate::commands::shared::{ApiResponse, api_from_hp, app_data_root, with_repo};
use crate::doc_worker::{DocWorkerClient, is_manga_archive_path, resolve_chapter_path};

const THUMB_TIER_MAX_SIDE: u32 = 640;
const TOUCH_INTERVAL: Duration = Duration::from_secs(600);

fn mime_for_ext(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        "tif" | "tiff" => "image/tiff",
        _ => "image/jpeg",
    }
}

fn cache_file_path(cache_key: &str, ext: &str, is_thumb: bool) -> HpResult<PathBuf> {
    let root = app_data_root().map_err(HpError::Io)?;
    let dir = root.join("manga-pages");
    std::fs::create_dir_all(&dir).map_err(|e| HpError::Io(format!("创建漫画缓存目录失败: {e}")))?;
    let mut hasher = Sha256::new();
    hasher.update(cache_key.as_bytes());
    let digest = format!("{:x}", hasher.finalize());
    if is_thumb {
        return Ok(dir.join(format!("{}.thumb.webp", &digest[..32])));
    }
    let safe_ext = ext
        .trim_start_matches('.')
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect::<String>();
    let final_ext = if safe_ext.is_empty() {
        "jpg"
    } else {
        &safe_ext
    };
    Ok(dir.join(format!("{}.{final_ext}", &digest[..32])))
}

fn extract_str_vec(val: &serde_json::Value, key: &str) -> Vec<String> {
    val.get(key)
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default()
}

/// 解析某个漫画对象（及可选章节）的图像键列表（经 `hp-doc-worker`）。
pub(crate) fn list_pages_for(
    worker: &DocWorkerClient,
    row_type: MediaType,
    abs: &Path,
    chapter_key: Option<&str>,
) -> HpResult<Vec<String>> {
    let abs_str = abs.to_string_lossy().to_string();
    match row_type {
        MediaType::Archive => {
            let res = worker.call("manga.list_archive_images", json!({ "path": abs_str }))?;
            Ok(extract_str_vec(&res, "pages"))
        }
        MediaType::Pdf => {
            let res = worker.call("manga.probe_pdf_page_count", json!({ "path": abs_str }))?;
            let count = res.get("count").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
            Ok((0..count).map(|i| i.to_string()).collect())
        }
        MediaType::Folder => {
            if let Some(ch_key) = chapter_key.filter(|k| !k.trim().is_empty()) {
                let ch_path = resolve_chapter_path(abs, ch_key)?;
                let ch_str = ch_path.to_string_lossy().to_string();
                if ch_path.is_dir() {
                    let res = worker.call("manga.list_folder_images", json!({ "path": ch_str }))?;
                    Ok(extract_str_vec(&res, "pages"))
                } else if ch_path.is_file() && is_manga_archive_path(&ch_path) {
                    let res =
                        worker.call("manga.list_archive_images", json!({ "path": ch_str }))?;
                    Ok(extract_str_vec(&res, "pages"))
                } else {
                    Err(HpError::NotFound(format!("章节不存在: {ch_key}")))
                }
            } else {
                let res = worker.call("manga.list_folder_images", json!({ "path": abs_str }))?;
                let direct = extract_str_vec(&res, "pages");
                if !direct.is_empty() {
                    return Ok(direct);
                }
                let ch_res =
                    worker.call("manga.list_folder_chapters", json!({ "path": abs_str }))?;
                if let Some(first_key) = ch_res
                    .get("chapters")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| arr.first())
                    .and_then(|c| c.get("key"))
                    .and_then(|v| v.as_str())
                {
                    return list_pages_for(worker, MediaType::Folder, abs, Some(first_key));
                }
                Ok(Vec::new())
            }
        }
        _ => Err(HpError::InvalidArgument("不支持的漫画来源".into())),
    }
}

/// 解析并返回单页图像路径（封面/缩略图档压缩为 `.thumb.webp`，阅读器原页保留原格式与原分辨率）。
pub(crate) fn resolve_page_image(
    state: &AppState,
    row_type: MediaType,
    file_id: &str,
    abs: &Path,
    chapter_key: Option<&str>,
    page_key: &str,
    max_side_px: u32,
) -> HpResult<MangaPageImageView> {
    if page_key.contains("..") {
        return Err(HpError::InvalidArgument("非法的页面路径".into()));
    }
    let is_thumb = max_side_px <= THUMB_TIER_MAX_SIDE;

    match row_type {
        MediaType::Archive => {
            let ext = Path::new(page_key)
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("jpg");
            let key = if is_thumb {
                format!("archive:{file_id}:{page_key}:thumb:{max_side_px}")
            } else {
                format!("archive:{file_id}:{page_key}")
            };
            let cached = cache_file_path(&key, ext, is_thumb)?;
            let fallback_jpg = if is_thumb {
                Some(cached.with_extension("jpg"))
            } else {
                None
            };
            if cached.exists() {
                hp_media::touch_mtime_throttled(&cached, TOUCH_INTERVAL);
                return Ok(MangaPageImageView {
                    path: cached.to_string_lossy().to_string(),
                    mime: if is_thumb {
                        "image/webp".into()
                    } else {
                        mime_for_ext(ext).into()
                    },
                });
            }
            if let Some(ref jpg) = fallback_jpg
                && jpg.exists()
            {
                hp_media::touch_mtime_throttled(jpg, TOUCH_INTERVAL);
                return Ok(MangaPageImageView {
                    path: jpg.to_string_lossy().to_string(),
                    mime: "image/jpeg".into(),
                });
            }

            let res = state.doc_worker.call(
                "manga.extract_archive_page",
                json!({
                    "archive_path": abs.to_string_lossy().to_string(),
                    "page_key": page_key,
                    "out_path": cached.to_string_lossy().to_string(),
                    "max_side_px": max_side_px,
                    "thumb_max_side": THUMB_TIER_MAX_SIDE,
                }),
            )?;
            let written = res
                .get("bytes_written")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            state.cache_manager.record_write(written);
            let actual_path = res
                .get("out_path")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| cached.to_string_lossy().to_string());
            let mime = res
                .get("mime")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| {
                    if is_thumb {
                        "image/webp".into()
                    } else {
                        mime_for_ext(ext).into()
                    }
                });
            Ok(MangaPageImageView {
                path: actual_path,
                mime,
            })
        }
        MediaType::Pdf => {
            let idx: usize = page_key
                .parse()
                .map_err(|_| HpError::InvalidArgument("PDF 页码必须为非负整数".into()))?;
            let key = format!("pdf:{file_id}:{idx}:{max_side_px}");
            let cached = cache_file_path(&key, "jpg", false)?;
            if cached.exists() {
                hp_media::touch_mtime_throttled(&cached, TOUCH_INTERVAL);
                return Ok(MangaPageImageView {
                    path: cached.to_string_lossy().to_string(),
                    mime: "image/jpeg".into(),
                });
            }
            let res = state.doc_worker.call(
                "manga.render_pdf_page",
                json!({
                    "pdf_path": abs.to_string_lossy().to_string(),
                    "page_index": idx,
                    "out_path": cached.to_string_lossy().to_string(),
                    "max_side_px": max_side_px,
                }),
            )?;
            let written = res
                .get("bytes_written")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            state.cache_manager.record_write(written);
            Ok(MangaPageImageView {
                path: cached.to_string_lossy().to_string(),
                mime: "image/jpeg".into(),
            })
        }
        MediaType::Folder => {
            if let Some(ch_key) = chapter_key.filter(|k| !k.trim().is_empty()) {
                let ch_path = resolve_chapter_path(abs, ch_key)?;
                if ch_path.is_dir() {
                    let img_path = resolve_chapter_path(&ch_path, page_key)?;
                    if !img_path.is_file() {
                        return Err(HpError::NotFound(format!("页面不存在: {page_key}")));
                    }
                    if is_thumb {
                        return resolve_folder_thumb(
                            state,
                            &format!("folder:{file_id}:{ch_key}:{page_key}:thumb:{max_side_px}"),
                            &img_path,
                            max_side_px,
                        );
                    }
                    let ext = img_path
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or("jpg");
                    Ok(MangaPageImageView {
                        path: img_path.to_string_lossy().to_string(),
                        mime: mime_for_ext(ext).into(),
                    })
                } else if ch_path.is_file() && is_manga_archive_path(&ch_path) {
                    let ext = Path::new(page_key)
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or("jpg");
                    let key = if is_thumb {
                        format!("chapter:{file_id}:{ch_key}:{page_key}:thumb:{max_side_px}")
                    } else {
                        format!("chapter:{file_id}:{ch_key}:{page_key}")
                    };
                    let cached = cache_file_path(&key, ext, is_thumb)?;
                    let fallback_jpg = if is_thumb {
                        Some(cached.with_extension("jpg"))
                    } else {
                        None
                    };
                    if cached.exists() {
                        hp_media::touch_mtime_throttled(&cached, TOUCH_INTERVAL);
                        return Ok(MangaPageImageView {
                            path: cached.to_string_lossy().to_string(),
                            mime: if is_thumb {
                                "image/webp".into()
                            } else {
                                mime_for_ext(ext).into()
                            },
                        });
                    }
                    if let Some(ref jpg) = fallback_jpg
                        && jpg.exists()
                    {
                        hp_media::touch_mtime_throttled(jpg, TOUCH_INTERVAL);
                        return Ok(MangaPageImageView {
                            path: jpg.to_string_lossy().to_string(),
                            mime: "image/jpeg".into(),
                        });
                    }
                    let res = state.doc_worker.call(
                        "manga.extract_archive_page",
                        json!({
                            "archive_path": ch_path.to_string_lossy().to_string(),
                            "page_key": page_key,
                            "out_path": cached.to_string_lossy().to_string(),
                            "max_side_px": max_side_px,
                            "thumb_max_side": THUMB_TIER_MAX_SIDE,
                        }),
                    )?;
                    let written = res
                        .get("bytes_written")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                    state.cache_manager.record_write(written);
                    let actual_path = res
                        .get("out_path")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| cached.to_string_lossy().to_string());
                    let mime = res
                        .get("mime")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| {
                            if is_thumb {
                                "image/webp".into()
                            } else {
                                mime_for_ext(ext).into()
                            }
                        });
                    Ok(MangaPageImageView {
                        path: actual_path,
                        mime,
                    })
                } else {
                    Err(HpError::NotFound(format!("章节不存在: {ch_key}")))
                }
            } else {
                let direct_path = resolve_chapter_path(abs, page_key)?;
                if direct_path.is_file() {
                    if is_thumb {
                        return resolve_folder_thumb(
                            state,
                            &format!("folder:{file_id}:{page_key}:thumb:{max_side_px}"),
                            &direct_path,
                            max_side_px,
                        );
                    }
                    let ext = direct_path
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or("jpg");
                    return Ok(MangaPageImageView {
                        path: direct_path.to_string_lossy().to_string(),
                        mime: mime_for_ext(ext).into(),
                    });
                }
                if let Some((ch, rest)) = page_key.split_once('/') {
                    return resolve_page_image(
                        state,
                        row_type,
                        file_id,
                        abs,
                        Some(ch),
                        rest,
                        max_side_px,
                    );
                }
                Err(HpError::NotFound(format!("页面不存在: {page_key}")))
            }
        }
        _ => Err(HpError::InvalidArgument("不支持的漫画来源".into())),
    }
}

fn resolve_folder_thumb(
    state: &AppState,
    cache_key: &str,
    src_path: &Path,
    max_side_px: u32,
) -> HpResult<MangaPageImageView> {
    let cached = cache_file_path(cache_key, "webp", true)?;
    let fallback_jpg = cached.with_extension("jpg");
    if cached.exists() {
        hp_media::touch_mtime_throttled(&cached, TOUCH_INTERVAL);
        return Ok(MangaPageImageView {
            path: cached.to_string_lossy().to_string(),
            mime: "image/webp".into(),
        });
    }
    if fallback_jpg.exists() {
        hp_media::touch_mtime_throttled(&fallback_jpg, TOUCH_INTERVAL);
        return Ok(MangaPageImageView {
            path: fallback_jpg.to_string_lossy().to_string(),
            mime: "image/jpeg".into(),
        });
    }
    let res = state.doc_worker.call(
        "compress_thumb_file",
        json!({
            "src_path": src_path.to_string_lossy().to_string(),
            "out_path": cached.to_string_lossy().to_string(),
            "max_side_px": max_side_px,
        }),
    )?;
    let written = res
        .get("bytes_written")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    state.cache_manager.record_write(written);
    let actual_path = res
        .get("out_path")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| cached.to_string_lossy().to_string());
    let mime = res
        .get("mime")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| "image/webp".into());
    Ok(MangaPageImageView {
        path: actual_path,
        mime,
    })
}

/// manga.pages：获取某漫画（及可选章节）的自然排序页键列表。
#[tauri::command]
pub(crate) fn manga_pages(
    repo_id: String,
    file_id: String,
    chapter_key: Option<String>,
    state: State<AppState>,
) -> ApiResponse<MangaPageListView> {
    api_from_hp(with_repo(&state, &repo_id, |db| {
        let (row, abs) = resolve_manga_path(db, &file_id)?;
        let pages = list_pages_for(
            &state.doc_worker,
            row.media_type,
            &abs,
            chapter_key.as_deref(),
        )?;
        Ok(MangaPageListView {
            file_id,
            chapter_key,
            pages,
        })
    }))
}

/// manga.pageImage：提取/定位漫画单页图像路径。
#[tauri::command]
pub(crate) fn manga_page_image(
    repo_id: String,
    file_id: String,
    chapter_key: Option<String>,
    page_key: String,
    max_side_px: Option<u32>,
    state: State<AppState>,
) -> ApiResponse<MangaPageImageView> {
    let resolved = with_repo(&state, &repo_id, |db| resolve_manga_path(db, &file_id));
    api_from_hp(resolved.and_then(|(row, abs)| {
        resolve_page_image(
            &state,
            row.media_type,
            &file_id,
            &abs,
            chapter_key.as_deref(),
            &page_key,
            max_side_px.unwrap_or(1600),
        )
    }))
}
