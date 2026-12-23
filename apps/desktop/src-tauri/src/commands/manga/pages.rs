//! 漫画页列表与单页图像提取/缓存（`manga.pages` / `manga.pageImage`）。

use std::path::{Path, PathBuf};

use hp_core::{HpError, HpResult, MediaType};
use hp_dto::{MangaPageImageView, MangaPageListView};
use sha2::{Digest, Sha256};
use tauri::State;

use crate::AppState;
use crate::commands::manga::resolve_manga_path;
use crate::commands::shared::{ApiResponse, api_from_hp, app_data_root, with_repo};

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

fn cache_file_path(_app: &tauri::AppHandle, cache_key: &str, ext: &str) -> HpResult<PathBuf> {
    let root = app_data_root().map_err(HpError::Io)?;
    let dir = root.join("manga-pages");
    std::fs::create_dir_all(&dir).map_err(|e| HpError::Io(format!("创建漫画缓存目录失败: {e}")))?;
    let mut hasher = Sha256::new();
    hasher.update(cache_key.as_bytes());
    let digest = format!("{:x}", hasher.finalize());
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

fn write_atomic(target: &Path, bytes: &[u8]) -> HpResult<()> {
    let tmp = target.with_extension("tmp");
    std::fs::write(&tmp, bytes).map_err(|e| HpError::Io(format!("写入漫画缓存失败: {e}")))?;
    std::fs::rename(&tmp, target).map_err(|e| HpError::Io(format!("提交漫画缓存失败: {e}")))?;
    Ok(())
}

/// 解析某个漫画对象（及可选章节）的图像键列表。
pub(crate) fn list_pages_for(
    row_type: MediaType,
    abs: &Path,
    chapter_key: Option<&str>,
) -> HpResult<Vec<String>> {
    match row_type {
        MediaType::Archive => hp_manga::list_archive_images(abs),
        MediaType::Pdf => {
            let count = hp_manga::probe_pdf_page_count(abs)?;
            Ok((0..count).map(|i| i.to_string()).collect())
        }
        MediaType::Folder => {
            if let Some(ch_key) = chapter_key.filter(|k| !k.trim().is_empty()) {
                let ch_path = hp_manga::resolve_chapter_path(abs, ch_key)?;
                if ch_path.is_dir() {
                    hp_manga::list_folder_images(&ch_path)
                } else if ch_path.is_file() && hp_manga::is_manga_archive_path(&ch_path) {
                    hp_manga::list_archive_images(&ch_path)
                } else {
                    Err(HpError::NotFound(format!("章节不存在: {ch_key}")))
                }
            } else {
                let direct = hp_manga::list_folder_images(abs)?;
                if !direct.is_empty() {
                    return Ok(direct);
                }
                let chapters = hp_manga::list_folder_chapters(abs)?;
                if let Some(first) = chapters.first() {
                    return list_pages_for(MediaType::Folder, abs, Some(&first.key));
                }
                Ok(Vec::new())
            }
        }
        _ => Err(HpError::InvalidArgument("不支持的漫画来源".into())),
    }
}

/// 解析并返回单页图像路径（文件夹直接返回原路径，压缩包/PDF 解压或栅格化后缓存）。
pub(crate) fn resolve_page_image(
    app: &tauri::AppHandle,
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
    match row_type {
        MediaType::Archive => {
            let ext = Path::new(page_key)
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("jpg");
            let key = format!("archive:{file_id}:{page_key}");
            let cached = cache_file_path(app, &key, ext)?;
            if !cached.exists() {
                let bytes = hp_manga::read_archive_image(abs, page_key)?;
                write_atomic(&cached, &bytes)?;
            }
            Ok(MangaPageImageView {
                path: cached.to_string_lossy().to_string(),
                mime: mime_for_ext(ext).into(),
            })
        }
        MediaType::Pdf => {
            let idx: usize = page_key
                .parse()
                .map_err(|_| HpError::InvalidArgument("PDF 页码必须为非负整数".into()))?;
            let key = format!("pdf:{file_id}:{idx}:{max_side_px}");
            let cached = cache_file_path(app, &key, "jpg")?;
            if !cached.exists() {
                let bytes = hp_manga::render_pdf_page_jpeg(abs, idx, max_side_px)?;
                write_atomic(&cached, &bytes)?;
            }
            Ok(MangaPageImageView {
                path: cached.to_string_lossy().to_string(),
                mime: "image/jpeg".into(),
            })
        }
        MediaType::Folder => {
            if let Some(ch_key) = chapter_key.filter(|k| !k.trim().is_empty()) {
                let ch_path = hp_manga::resolve_chapter_path(abs, ch_key)?;
                if ch_path.is_dir() {
                    let img_path = hp_manga::resolve_chapter_path(&ch_path, page_key)?;
                    if !img_path.is_file() {
                        return Err(HpError::NotFound(format!("页面不存在: {page_key}")));
                    }
                    let ext = img_path
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or("jpg");
                    Ok(MangaPageImageView {
                        path: img_path.to_string_lossy().to_string(),
                        mime: mime_for_ext(ext).into(),
                    })
                } else if ch_path.is_file() && hp_manga::is_manga_archive_path(&ch_path) {
                    let ext = Path::new(page_key)
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or("jpg");
                    let key = format!("chapter:{file_id}:{ch_key}:{page_key}");
                    let cached = cache_file_path(app, &key, ext)?;
                    if !cached.exists() {
                        let bytes = hp_manga::read_archive_image(&ch_path, page_key)?;
                        write_atomic(&cached, &bytes)?;
                    }
                    Ok(MangaPageImageView {
                        path: cached.to_string_lossy().to_string(),
                        mime: mime_for_ext(ext).into(),
                    })
                } else {
                    Err(HpError::NotFound(format!("章节不存在: {ch_key}")))
                }
            } else {
                // page_key 可能是直接子图 "01.jpg"，也可能是 cover_hint "Ch1/01.jpg"
                let direct_path = hp_manga::resolve_chapter_path(abs, page_key)?;
                if direct_path.is_file() {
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
                        app,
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
        let pages = list_pages_for(row.media_type, &abs, chapter_key.as_deref())?;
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
    app: tauri::AppHandle,
) -> ApiResponse<MangaPageImageView> {
    let resolved = with_repo(&state, &repo_id, |db| resolve_manga_path(db, &file_id));
    api_from_hp(resolved.and_then(|(row, abs)| {
        resolve_page_image(
            &app,
            row.media_type,
            &file_id,
            &abs,
            chapter_key.as_deref(),
            &page_key,
            max_side_px.unwrap_or(1600),
        )
    }))
}
