//! M4：色彩参考命令桥接（仅图片，D18）。
//!
//! **D76 迁移状态：已包装**（批次 `color`，2026-09）。三条命令返回
//! `{ ok, data?, error? }`；`color.extract` 是异步命令，用 [`ApiAsync`]。

use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Duration;

use hp_core::{HpError, HpResult, MediaType};
use hp_media::{encode_palette_json, extract_palette, extract_thumbnail};
use tauri::State;

use crate::AppState;
use crate::commands::shared::EmitHp;
use crate::commands::shared::{
    ApiAsync, ApiResponse, api_async, api_from_hp, parse_palette_colors, resolve_file_path,
    with_repo, with_repo_mut,
};

/// color.get：读取文件色彩参考。
#[tauri::command]
pub(crate) fn color_get(
    repo_id: String,
    file_id: String,
    state: State<AppState>,
) -> ApiResponse<Option<String>> {
    let outcome = with_repo(&state, &repo_id, |db| {
        Ok(db.get_color_ref(&file_id)?.map(|c| c.color_json))
    });
    api_from_hp(outcome)
}

/// color.set：手动调整/锁定色彩参考（覆盖自动结果，仅图片）。
#[tauri::command]
pub(crate) fn color_set(
    repo_id: String,
    file_id: String,
    color_json: String,
    state: State<AppState>,
) -> ApiResponse<()> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        db.upsert_color_ref(&file_id, &color_json)?;
        Ok(())
    });
    api_from_hp(outcome)
}

/// color.extract：按需提取图片调色板并缓存（仅图片），后台运行并发事件。
#[tauri::command]
pub(crate) async fn color_extract(
    repo_id: String,
    file_id: String,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> ApiAsync<String> {
    let task_id = uuid::Uuid::new_v4().to_string();
    let st = state.inner().clone();
    let app_handle = app.clone();
    let emit_task_id = task_id.clone();
    let emit_file_id = file_id.clone();

    tauri::async_runtime::spawn_blocking(move || {
        match run_color_extract(&st, &repo_id, &file_id) {
            Ok(palette) => {
                app_handle.emit_hp(
                    "color.extracted",
                    ColorExtractedEvent {
                        task_id: emit_task_id.clone(),
                        file_id: emit_file_id.clone(),
                        palette: palette.colors.clone(),
                    },
                );
            }
            Err(_) => {
                app_handle.emit_hp(
                    "color.extracted",
                    ColorExtractedEvent {
                        task_id: emit_task_id.clone(),
                        file_id: emit_file_id.clone(),
                        palette: Vec::new(),
                    },
                );
            }
        }
    });

    api_async(api_from_hp(Ok(task_id)))
}

/// 在后台提取图片调色板并写入色彩参考（仅图片）。
fn run_color_extract(
    state: &AppState,
    repo_id: &str,
    file_id: &str,
) -> HpResult<hp_media::Palette> {
    with_repo_mut(state, repo_id, |db| {
        let file = db
            .get_file(file_id)?
            .ok_or_else(|| HpError::NotFound(format!("文件不存在: {file_id}")))?;
        if file.media_type != MediaType::Image {
            return Err(HpError::InvalidArgument("色彩参考仅支持图片".into()));
        }
        let path = resolve_file_path(db, &file)?;
        let ff_bin = state.ffmpeg.ffmpeg_bin();
        let palette = extract_palette(
            &path,
            0,
            ff_bin.as_deref(),
            std::time::Duration::from_secs(30),
        )?;
        // JSON 形态只有一份实现（`hp_media::encode_palette_json`）：`version` 必须写进去
        // ——它是**缓存自愈**的开关，`PALETTE_FORMAT_VERSION` 变化后前端会把旧缓存当作
        // "未提取"并自动重算（色板规模 6 → 8 就是一次这样的变化）。`locked:false` 的语义不变：
        // 手动锁定的色值由 `color.set` 写入且 `locked:true`，本命令不覆盖它的判定权。
        //
        // **注意**：本命令（`color.extract`）自 2026-09 起**已无界面调用方**——调色板改由
        // "全面分析"（源扫描 / 源全量重扫 / `file.reanalyze`）顺带提取，见
        // `hp_scanner::Scanner::write_palette`。命令与契约保留（能力仍在，插件/将来的入口可用）。
        db.upsert_color_ref(file_id, &encode_palette_json(&palette.colors))?;
        Ok(palette)
    })
}

// 事件载荷的权威定义在 `hp-dto`（见 `docs/spec/shared-types.md`）。
use hp_dto::ColorExtractedPayload as ColorExtractedEvent;

/// color.ensureBatch：批量补齐图片与视频的调色板缓存（供媒体预览面板「色彩」筛选使用）。
///
/// 优先从已缓存的缩略图（图片/视频首帧）提取调色板，不命中时再回退原文件/ffmpeg 抽帧；
/// 解码与提取在仓库锁外执行，不阻塞其它界面操作。
#[tauri::command]
pub(crate) async fn color_ensure_batch(
    repo_id: String,
    file_ids: Vec<String>,
    state: State<'_, AppState>,
) -> ApiAsync<HashMap<String, Vec<String>>> {
    let st = state.inner().clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        run_color_ensure_batch(&st, &repo_id, &file_ids)
    })
    .await
    .unwrap_or_else(|e| Err(HpError::Io(format!("色彩提取线程异常: {e}"))));
    api_async(api_from_hp(outcome))
}

struct PendingPaletteItem {
    file_id: String,
    media_type: MediaType,
    content_hash: Option<String>,
    abs_path: PathBuf,
}

fn run_color_ensure_batch(
    state: &AppState,
    repo_id: &str,
    file_ids: &[String],
) -> HpResult<HashMap<String, Vec<String>>> {
    if file_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let mut result: HashMap<String, Vec<String>> = HashMap::new();
    let mut pending: Vec<PendingPaletteItem> = Vec::new();

    with_repo(state, repo_id, |db| {
        let id_refs: Vec<&str> = file_ids.iter().map(String::as_str).collect();
        let existing_refs = db.list_color_refs_for_files(&id_refs)?;
        for id in file_ids {
            if let Some(json) = existing_refs.get(id) {
                let colors = parse_palette_colors(json);
                if !colors.is_empty() {
                    result.insert(id.clone(), colors);
                    continue;
                }
            }
            let Some(file) = db.get_file(id)? else {
                continue;
            };
            if !matches!(file.media_type, MediaType::Image | MediaType::Video) {
                continue;
            }
            let Ok(abs_path) = resolve_file_path(db, &file) else {
                continue;
            };
            pending.push(PendingPaletteItem {
                file_id: id.clone(),
                media_type: file.media_type,
                content_hash: file.content_hash.clone(),
                abs_path,
            });
        }
        Ok(())
    })?;

    if pending.is_empty() {
        return Ok(result);
    }

    let timeout = Duration::from_secs(15);
    let mut extracted: Vec<(String, Vec<String>)> = Vec::new();

    for item in pending {
        let colors = match item.media_type {
            MediaType::Image => {
                let thumb = item
                    .content_hash
                    .as_deref()
                    .map(|h| state.thumb_cache.path_for_image(h))
                    .filter(|p| p.exists());
                let target = thumb.as_deref().unwrap_or(&item.abs_path);
                let ff_bin = state.ffmpeg.ffmpeg_bin();
                extract_palette(target, 0, ff_bin.as_deref(), timeout)
                    .ok()
                    .map(|p| p.colors)
            }
            MediaType::Video => {
                let thumb_path = item
                    .content_hash
                    .as_deref()
                    .map(|h| state.thumb_cache.path_for_video(h));
                let existing_thumb = thumb_path.as_ref().filter(|p| p.exists());
                let ff_bin = state.ffmpeg.ffmpeg_bin();
                if let Some(tp) = existing_thumb {
                    extract_palette(tp, 0, None, timeout).ok().map(|p| p.colors)
                } else if let (Some(ffmpeg), Some(tp)) = (ff_bin.as_deref(), thumb_path.as_ref()) {
                    if let Some(parent) = tp.parent() {
                        let _ = std::fs::create_dir_all(parent);
                    }
                    if extract_thumbnail(&item.abs_path, tp, ffmpeg, timeout).is_ok() {
                        extract_palette(tp, 0, None, timeout).ok().map(|p| p.colors)
                    } else {
                        None
                    }
                } else {
                    None
                }
            }
            _ => None,
        };
        if let Some(c) = colors
            && !c.is_empty()
        {
            extracted.push((item.file_id, c));
        }
    }

    if !extracted.is_empty() {
        with_repo_mut(state, repo_id, |db| {
            for (file_id, colors) in &extracted {
                let _ = db.upsert_color_ref(file_id, &encode_palette_json(colors));
            }
            Ok(())
        })?;
        for (file_id, colors) in extracted {
            result.insert(file_id, colors);
        }
    }

    Ok(result)
}
