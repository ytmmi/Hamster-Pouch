//! 音乐预览与收藏命令桥接（`music.*`）。
//!
//! 职责：
//! - 收藏读写（`file_favorites`，迁移 0024）：单条 / 批量 / 全量列表；
//! - 批量元数据读取（`music.metaBatch`）：直接解析 `files.media_info_json` + `file_covers`
//!   + `file_favorites` + **已缓存**封面，零 `ffmpeg` / `ffprobe` 子进程；
//! - 按需封面解析（`music.cover`）：`file_covers` 覆盖 → 内嵌封面（按内容哈希缓存）
//!   → 同目录同名图片；
//! - 自定义封面覆盖（`music.setCover` / `music.clearCover`）：复用 `book` 域的
//!   `file_covers` 落库与 `data/user/covers/` 原子拷贝/清理逻辑。

use std::path::{Path, PathBuf};

use hp_core::{CoverKind, FileCover, HpError, MediaType};
use hp_dto::{MusicCoverResult, MusicFavoriteResult, MusicTrackMetaItem};
use tauri::State;

use crate::AppState;
use crate::commands::book::{copy_cover_image, prune_other_cover_images};
use crate::commands::player::resolve_cover;
use crate::commands::shared::{
    ApiAsync, api_async, api_from_hp, resolve_file_path, user_covers_dir, with_repo, with_repo_mut,
};

/// 将 `file_covers` 覆盖解析为 `(cover_path, cover_color, has_override)`。
/// 若覆盖的是图片但磁盘文件缺失，则视为无覆盖（回落默认封面）。
pub(crate) fn resolve_cover_override(
    cover: Option<&FileCover>,
) -> (Option<PathBuf>, Option<String>, bool) {
    let Some(cover) = cover else {
        return (None, None, false);
    };
    match cover.kind {
        CoverKind::Color => (None, Some(cover.value.clone()), true),
        CoverKind::Image => {
            let path = user_covers_dir()
                .ok()
                .map(|dir| dir.join(&cover.value))
                .filter(|p| p.exists());
            match path {
                Some(p) => (Some(p), None, true),
                None => (None, None, false),
            }
        }
    }
}

/// 不起子进程地检查已缓存的内嵌封面或同名图片兜底。
fn resolve_cached_cover_only(
    src_path: &Path,
    content_hash: Option<&str>,
    cache: &hp_media::ThumbnailCache,
) -> Option<PathBuf> {
    if let Some(hash) = content_hash {
        let cached = cache.path_for_audio_cover(hash);
        if std::fs::metadata(&cached)
            .map(|m| m.len() > 0)
            .unwrap_or(false)
        {
            return Some(cached);
        }
        let missing = cache.path_for_audio_cover_missing(hash);
        if missing.is_file() {
            return hp_media::find_sibling_cover(src_path);
        }
        return None;
    }
    hp_media::find_sibling_cover(src_path)
}

/// `music.favorites`：列出当前仓库全部已收藏的文件 ID。
#[tauri::command]
pub(crate) async fn music_favorites(
    repo_id: String,
    state: State<'_, AppState>,
) -> ApiAsync<Vec<String>> {
    let outcome = with_repo(&state, &repo_id, |db| db.list_favorite_file_ids());
    api_async(api_from_hp(outcome))
}

/// `music.setFavorite`：设置单个文件的收藏状态。
#[tauri::command]
pub(crate) async fn music_set_favorite(
    repo_id: String,
    file_id: String,
    favorited: bool,
    state: State<'_, AppState>,
) -> ApiAsync<MusicFavoriteResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        let final_state = db.set_file_favorite(&file_id, favorited)?;
        Ok(MusicFavoriteResult {
            file_id,
            favorited: final_state,
        })
    });
    api_async(api_from_hp(outcome))
}

/// `music.setFavoritesBatch`：批量设置或取消收藏，返回实际变更条数。
#[tauri::command]
pub(crate) async fn music_set_favorites_batch(
    repo_id: String,
    file_ids: Vec<String>,
    favorited: bool,
    state: State<'_, AppState>,
) -> ApiAsync<usize> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        db.set_files_favorite_batch(&file_ids, favorited)
    });
    api_async(api_from_hp(outcome))
}

/// `music.metaBatch`：零子进程批量读取音频元数据、收藏态与已缓存/覆盖封面。
#[tauri::command]
pub(crate) async fn music_meta_batch(
    repo_id: String,
    file_ids: Vec<String>,
    state: State<'_, AppState>,
) -> ApiAsync<Vec<MusicTrackMetaItem>> {
    let outcome = with_repo(&state, &repo_id, |db| {
        if file_ids.is_empty() {
            return Ok(Vec::new());
        }
        let covers = db.covers_for_files(&file_ids)?;
        let favorites = db.favorite_file_ids_in(&file_ids)?;
        let cache = (*state.thumb_cache).clone();
        let mut out = Vec::with_capacity(file_ids.len());
        for file_id in file_ids {
            let Some(file) = db.get_file(&file_id)? else {
                continue;
            };
            if file.media_type != MediaType::Audio {
                continue;
            }
            let (tags, duration_ms) = file
                .media_info_json
                .as_deref()
                .map(hp_media::parse_tags_from_probe_json)
                .unwrap_or_default();
            let (override_path, cover_color, has_override) =
                resolve_cover_override(covers.get(&file_id));
            let cover_path = if has_override {
                override_path.map(|p| p.to_string_lossy().to_string())
            } else {
                resolve_file_path(db, &file)
                    .ok()
                    .and_then(|src| {
                        resolve_cached_cover_only(&src, file.content_hash.as_deref(), &cache)
                    })
                    .map(|p| p.to_string_lossy().to_string())
            };
            out.push(MusicTrackMetaItem {
                favorited: favorites.contains(&file_id),
                file_id,
                title: tags.title,
                artist: tags.artist,
                album: tags.album,
                duration_ms,
                cover_path,
                cover_color,
                has_cover_override: has_override,
            });
        }
        Ok(out)
    });
    api_async(api_from_hp(outcome))
}

/// `music.cover`：按需解析单首音频的封面（覆盖 → 内嵌提取缓存 → 同目录同名图）。
#[tauri::command]
pub(crate) async fn music_cover(
    repo_id: String,
    file_id: String,
    state: State<'_, AppState>,
) -> ApiAsync<MusicCoverResult> {
    let outcome = async {
        let (src_path, content_hash, cover_override, cache, ffmpeg) =
            with_repo(&state, &repo_id, |db| {
                let file = db
                    .get_file(&file_id)?
                    .ok_or_else(|| HpError::NotFound(format!("文件不存在: {file_id}")))?;
                if file.media_type != MediaType::Audio {
                    return Ok((None, None, None, (*state.thumb_cache).clone(), None));
                }
                let src = resolve_file_path(db, &file)?;
                let cov = db.get_file_cover(&file_id)?;
                Ok((
                    Some(src),
                    file.content_hash,
                    cov,
                    (*state.thumb_cache).clone(),
                    (*state.ffmpeg_bin).clone(),
                ))
            })?;

        let (override_path, cover_color, has_override) =
            resolve_cover_override(cover_override.as_ref());
        if has_override {
            return Ok(MusicCoverResult {
                file_id,
                cover_path: override_path.map(|p| p.to_string_lossy().to_string()),
                cover_color,
                has_cover_override: true,
            });
        }
        let Some(src_path) = src_path else {
            return Ok(MusicCoverResult {
                file_id,
                cover_path: None,
                cover_color: None,
                has_cover_override: false,
            });
        };
        let fid = file_id.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let cover = resolve_cover(
                &src_path,
                content_hash.as_deref(),
                &cache,
                ffmpeg.as_deref(),
            );
            Ok::<MusicCoverResult, HpError>(MusicCoverResult {
                file_id: fid,
                cover_path: cover.map(|p| p.to_string_lossy().to_string()),
                cover_color: None,
                has_cover_override: false,
            })
        })
        .await
        .map_err(|e| HpError::Io(format!("音频封面解析线程异常: {e}")))?
    }
    .await;
    api_async(api_from_hp(outcome))
}

/// `music.setCover`：为音频设置自定义封面（`color` = `#rrggbb`，`image` = 本地图片路径）。
#[tauri::command]
pub(crate) async fn music_set_cover(
    repo_id: String,
    file_id: String,
    kind: String,
    value: String,
    state: State<'_, AppState>,
) -> ApiAsync<MusicCoverResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        let cover_kind = CoverKind::from_str(&kind)
            .ok_or_else(|| HpError::InvalidArgument(format!("未知的封面种类: {kind}")))?;
        let stored_value = match cover_kind {
            CoverKind::Color => value,
            CoverKind::Image => copy_cover_image(&file_id, &value)?,
        };
        if db.get_file(&file_id)?.is_none() {
            return Err(HpError::NotFound(format!("文件不存在: {file_id}")));
        }
        let cover = db.upsert_file_cover(&file_id, cover_kind, &stored_value)?;
        if matches!(cover_kind, CoverKind::Image) {
            prune_other_cover_images(&file_id, &cover.value);
        }
        let (cover_path, cover_color, has_override) = resolve_cover_override(Some(&cover));
        Ok(MusicCoverResult {
            file_id,
            cover_path: cover_path.map(|p| p.to_string_lossy().to_string()),
            cover_color,
            has_cover_override: has_override,
        })
    });
    api_async(api_from_hp(outcome))
}

/// `music.clearCover`：清除音频自定义封面覆盖，返回回退后的默认封面。
#[tauri::command]
pub(crate) async fn music_clear_cover(
    repo_id: String,
    file_id: String,
    state: State<'_, AppState>,
) -> ApiAsync<MusicCoverResult> {
    let outcome = async {
        let (src_path, content_hash, cache, ffmpeg) = with_repo_mut(&state, &repo_id, |db| {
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
            let file = db.get_file(&file_id)?;
            let Some(file) = file else {
                return Ok((None, None, (*state.thumb_cache).clone(), None));
            };
            let src = resolve_file_path(db, &file).ok();
            Ok((
                src,
                file.content_hash,
                (*state.thumb_cache).clone(),
                (*state.ffmpeg_bin).clone(),
            ))
        })?;

        let Some(src_path) = src_path else {
            return Ok(MusicCoverResult {
                file_id,
                cover_path: None,
                cover_color: None,
                has_cover_override: false,
            });
        };
        let fid = file_id.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let cover = resolve_cover(
                &src_path,
                content_hash.as_deref(),
                &cache,
                ffmpeg.as_deref(),
            );
            Ok::<MusicCoverResult, HpError>(MusicCoverResult {
                file_id: fid,
                cover_path: cover.map(|p| p.to_string_lossy().to_string()),
                cover_color: None,
                has_cover_override: false,
            })
        })
        .await
        .map_err(|e| HpError::Io(format!("音频封面回退线程异常: {e}")))?
    }
    .await;
    api_async(api_from_hp(outcome))
}
