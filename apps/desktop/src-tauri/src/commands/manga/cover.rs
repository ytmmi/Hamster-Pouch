//! 漫画封面提取（`manga.cover`）：第一张图像（或自定义封面覆盖）。

use hp_core::MediaType;
use hp_dto::MangaPageImageView;
use tauri::State;

use crate::AppState;
use crate::commands::manga::pages::resolve_page_image;
use crate::commands::manga::resolve_manga_path;
use crate::commands::shared::{ApiResponse, api_from_hp, with_repo};

/// manga.cover：返回漫画第一张图像的本地路径（供封面卡片 / 档案页使用）。
#[tauri::command]
pub(crate) fn manga_cover(
    repo_id: String,
    file_id: String,
    state: State<AppState>,
    app: tauri::AppHandle,
) -> ApiResponse<Option<MangaPageImageView>> {
    let lookup = with_repo(&state, &repo_id, |db| {
        let (row, abs) = resolve_manga_path(db, &file_id)?;
        let first_key = match row.media_type {
            MediaType::Archive => {
                let probe = hp_manga::probe_archive(&abs)?;
                if probe.encrypted {
                    None
                } else {
                    probe.first_image_key.map(|k| (None, k))
                }
            }
            MediaType::Folder => {
                let probe = hp_manga::probe_folder(&abs)?;
                if let Some(first) = probe.first_image {
                    Some((None, first))
                } else if let Some(ch) = probe.chapters.first() {
                    ch.cover_hint.clone().map(|hint| {
                        let key = if ch.kind == hp_manga::ChapterKind::Folder {
                            hint.split_once('/')
                                .map(|(_, rest)| rest.to_string())
                                .unwrap_or(hint)
                        } else {
                            hint
                        };
                        (Some(ch.key.clone()), key)
                    })
                } else {
                    None
                }
            }
            MediaType::Pdf => {
                let count = hp_manga::probe_pdf_page_count(&abs).unwrap_or(0);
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
            Some((ch_key, page_key)) => {
                resolve_page_image(&app, mt, &file_id, &abs, ch_key.as_deref(), &page_key, 640)
                    .map(Some)
            }
        }
    }))
}
