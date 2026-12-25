//! FFmpeg 状态查询与路径探测命令桥接（`media.ffmpegStatus` / `media.ffmpegTest`）。

use hp_core::HpError;
use hp_dto::{FfmpegStatusDto, FfmpegTestResponseDto};
use tauri::State;

use crate::AppState;
use crate::commands::shared::{ApiAsync, api_async, api_from_hp};
use crate::ffmpeg_resolver::probe_version;

/// media.ffmpegStatus：返回当前生效的 FFmpeg / FFprobe 路径、来源与版本号。
#[tauri::command]
pub(crate) async fn media_ffmpeg_status(state: State<'_, AppState>) -> ApiAsync<FfmpegStatusDto> {
    let runtime = state.ffmpeg.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let snap = runtime.snapshot();
        let ffmpeg_version = snap
            .ffmpeg
            .path
            .as_deref()
            .and_then(|p| probe_version(p).ok());
        let ffprobe_version = snap
            .ffprobe
            .path
            .as_deref()
            .and_then(|p| probe_version(p).ok());
        Ok(FfmpegStatusDto {
            ffmpeg_path: snap.ffmpeg.path.map(|p| p.to_string_lossy().to_string()),
            ffmpeg_source: snap.ffmpeg.source.as_str().into(),
            ffmpeg_version,
            ffprobe_path: snap.ffprobe.path.map(|p| p.to_string_lossy().to_string()),
            ffprobe_source: snap.ffprobe.source.as_str().into(),
            ffprobe_version,
            bundled_present: snap.bundled_present,
        })
    })
    .await
    .unwrap_or_else(|e| Err(HpError::Io(format!("查询 FFmpeg 状态失败: {e}"))));
    api_async(api_from_hp(outcome))
}

/// media.ffmpegTest：测试候选 FFmpeg / FFprobe 路径是否可执行并返回版本信息。
#[tauri::command]
pub(crate) async fn media_ffmpeg_test(
    ffmpeg_path: Option<String>,
    ffprobe_path: Option<String>,
    state: State<'_, AppState>,
) -> ApiAsync<FfmpegTestResponseDto> {
    let runtime = state.ffmpeg.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let ff_raw = ffmpeg_path.unwrap_or_default();
        let fp_raw = ffprobe_path.unwrap_or_default();
        let snap = runtime.preview(&ff_raw, &fp_raw);

        let mut err_parts = Vec::new();
        let ffmpeg_version = match snap.ffmpeg.path.as_deref() {
            Some(p) => match probe_version(p) {
                Ok(v) => Some(v),
                Err(e) => {
                    err_parts.push(format!("ffmpeg: {e}"));
                    None
                }
            },
            None => {
                err_parts.push("未找到可用的 ffmpeg".into());
                None
            }
        };
        let ffprobe_version = match snap.ffprobe.path.as_deref() {
            Some(p) => match probe_version(p) {
                Ok(v) => Some(v),
                Err(e) => {
                    err_parts.push(format!("ffprobe: {e}"));
                    None
                }
            },
            None => None,
        };

        let ok = ffmpeg_version.is_some();
        Ok(FfmpegTestResponseDto {
            ok,
            ffmpeg_version,
            ffprobe_version,
            resolved_ffmpeg: snap.ffmpeg.path.map(|p| p.to_string_lossy().to_string()),
            resolved_ffprobe: snap.ffprobe.path.map(|p| p.to_string_lossy().to_string()),
            error: if err_parts.is_empty() {
                None
            } else {
                Some(err_parts.join("；"))
            },
        })
    })
    .await
    .unwrap_or_else(|e| Err(HpError::Io(format!("测试 FFmpeg 失败: {e}"))));
    api_async(api_from_hp(outcome))
}
