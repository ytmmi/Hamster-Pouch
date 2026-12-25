//! 漫画封面提取与自定义封面覆盖（`manga.cover` / `manga.setCover` / `manga.clearCover`）。

use hp_core::{CoverKind, FileCover, HpError, MediaType};
use hp_dto::MangaPageImageView;
use tauri::State;

use crate::AppState;
use crate::commands::book::{copy_cover_image, prune_other_cover_images};
use crate::commands::manga::pages::resolve_page_image;
use crate::commands::manga::resolve_manga_path;
use crate::commands::shared::{
    ApiResponse, api_from_hp, user_covers_dir, with_repo, with_repo_mut,
};

fn cover_image_view(cover: Option<FileCover>) -> Option<MangaPageImageView> {
    let cover = cover?;
    if cover.kind != CoverKind::Image {
        return None;
    }
    let path = user_covers_dir().ok()?.join(&cover.value);
    if !path.exists() {
        return None;
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("jpg")
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        _ => "image/jpeg",
    };
    Some(MangaPageImageView {
        path: path.to_string_lossy().to_string(),
        mime: mime.to_string(),
    })
}

/// manga.cover：返回漫画自定义封面或第一张图像的本地路径（供封面卡片 / 档案页使用）。
#[tauri::command]
pub(crate) fn manga_cover(
    repo_id: String,
    file_id: String,
    state: State<AppState>,
) -> ApiResponse<Option<MangaPageImageView>> {
    let custom = with_repo(&state, &repo_id, |db| {
        Ok(cover_image_view(db.get_file_cover(&file_id)?))
    });
    if let Ok(Some(view)) = custom {
        return api_from_hp(Ok(Some(view)));
    }

    let lookup = with_repo(&state, &repo_id, |db| {
        let (row, abs) = resolve_manga_path(db, &file_id)?;
        let abs_str = abs.to_string_lossy().to_string();
        let first_key = match row.media_type {
            MediaType::Archive => {
                let probe = state.doc_worker.call(
                    "manga.probe_archive",
                    serde_json::json!({ "path": abs_str }),
                )?;
                if probe.get("encrypted").and_then(|v| v.as_bool()) == Some(true) {
                    None
                } else {
                    probe
                        .get("first_image_key")
                        .and_then(|v| v.as_str())
                        .map(|k| (None, k.to_string()))
                }
            }
            MediaType::Folder => {
                let probe = state
                    .doc_worker
                    .call("manga.probe_folder", serde_json::json!({ "path": abs_str }))?;
                if let Some(first) = probe.get("first_image").and_then(|v| v.as_str()) {
                    Some((None, first.to_string()))
                } else if let Some(ch) = probe
                    .get("chapters")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| arr.first())
                {
                    let ch_key = ch
                        .get("key")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let kind = ch.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                    ch.get("cover_hint").and_then(|v| v.as_str()).map(|hint| {
                        let key = if kind == "folder" {
                            hint.split_once('/')
                                .map(|(_, rest)| rest.to_string())
                                .unwrap_or_else(|| hint.to_string())
                        } else {
                            hint.to_string()
                        };
                        (Some(ch_key), key)
                    })
                } else {
                    None
                }
            }
            MediaType::Pdf => {
                let res = state
                    .doc_worker
                    .call(
                        "manga.probe_pdf_page_count",
                        serde_json::json!({ "path": abs_str }),
                    )
                    .unwrap_or(serde_json::Value::Null);
                let count = res.get("count").and_then(|v| v.as_u64()).unwrap_or(0);
                if count > 0 {
                    Some((None, "0".into()))
                } else {
                    None
                }
            }
            _ => None,
        };
        Ok((row.media_type, abs, first_key))
    });

    api_from_hp(lookup.and_then(|(mt, abs, first_key)| {
        match first_key {
            None => Ok(None),
            Some((ch_key, page_key)) => resolve_page_image(
                &state,
                mt,
                &file_id,
                &abs,
                ch_key.as_deref(),
                &page_key,
                640,
            )
            .map(Some),
        }
    }))
}

/// manga.setCover：为漫画设置自定义本地图片封面（复用 `file_covers` 表）。
#[tauri::command]
pub(crate) fn manga_set_cover(
    repo_id: String,
    file_id: String,
    image_path: String,
    state: State<AppState>,
) -> ApiResponse<Option<MangaPageImageView>> {
    api_from_hp(with_repo_mut(&state, &repo_id, |db| {
        if db.get_file(&file_id)?.is_none() {
            return Err(HpError::NotFound(format!("漫画对象不存在: {file_id}")));
        }
        let stored_name = copy_cover_image(&file_id, &image_path)?;
        let cover = db.upsert_file_cover(&file_id, CoverKind::Image, &stored_name)?;
        prune_other_cover_images(&file_id, &cover.value);
        Ok(cover_image_view(Some(cover)))
    }))
}

/// manga.clearCover：清除漫画自定义封面，恢复默认首图。
#[tauri::command]
pub(crate) fn manga_clear_cover(
    repo_id: String,
    file_id: String,
    state: State<AppState>,
) -> ApiResponse<()> {
    api_from_hp(with_repo_mut(&state, &repo_id, |db| {
        let previous = db.get_file_cover(&file_id)?;
        db.delete_file_cover(&file_id)?;
        if let Some(FileCover {
            kind: CoverKind::Image,
            value,
            ..
        }) = previous
            && let Ok(dir) = user_covers_dir()
        {
            let _ = std::fs::remove_file(dir.join(value));
        }
        Ok(())
    }))
}

/// manga.setCoverFromPage：将漫画指定页设为自定义封面（复用 `file_covers` 表）。
#[tauri::command]
pub(crate) fn manga_set_cover_from_page(
    repo_id: String,
    file_id: String,
    chapter_key: Option<String>,
    page_key: String,
    state: State<AppState>,
) -> ApiResponse<Option<MangaPageImageView>> {
    let lookup = with_repo(&state, &repo_id, |db| {
        let (row, abs) = resolve_manga_path(db, &file_id)?;
        Ok((row.media_type, abs))
    });
    let resolved = lookup.and_then(|(mt, abs)| {
        resolve_page_image(
            &state,
            mt,
            &file_id,
            &abs,
            chapter_key.as_deref(),
            &page_key,
            960,
        )
    });
    let Ok(page_img) = resolved else {
        return api_from_hp(resolved.map(Some));
    };
    api_from_hp(with_repo_mut(&state, &repo_id, |db| {
        let stored_name = copy_cover_image(&file_id, &page_img.path)?;
        let cover = db.upsert_file_cover(&file_id, CoverKind::Image, &stored_name)?;
        prune_other_cover_images(&file_id, &cover.value);
        Ok(cover_image_view(Some(cover)))
    }))
}
