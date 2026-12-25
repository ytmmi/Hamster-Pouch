//! 媒体播放器视频增强命令族：`player.probeTracks` / `player.openSession` /
//! `player.closeSession` / `player.loadSubtitle` / `player.saveFrame` / `player.captureFrame`。

use std::path::{Path, PathBuf};
use std::time::Duration;

use hp_core::{HpError, HpResult};
use hp_dto::{
    PlayerAudioTrack, PlayerCaptureFrameResult, PlayerChapter, PlayerFontAttachment,
    PlayerMediaTracksResult, PlayerPgsCue, PlayerStreamSessionResult, PlayerSubtitleLoadResult,
    PlayerSubtitleTrack, PlayerVideoTrack,
};
use tauri::State;

use crate::AppState;
use crate::commands::shared::{ApiAsync, api_async, api_from_hp, resolve_file_path, with_repo};
use crate::media_server::should_use_remux;

const PROBE_TIMEOUT: Duration = Duration::from_secs(15);
const SUB_WINDOW_TIMEOUT: Duration = Duration::from_secs(20);
const SUB_FULL_TIMEOUT: Duration = Duration::from_secs(120);
const FONT_TIMEOUT: Duration = Duration::from_secs(30);
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(20);
const MAX_EXTERNAL_SUB_BYTES: usize = 32 * 1024 * 1024;
const TEXT_WINDOW_SECS: f64 = 300.0;
const PGS_WINDOW_SECS: f64 = 180.0;

fn cache_dir_for(_state: &AppState, sub: &str) -> PathBuf {
    let dir = crate::commands::shared::app_data_root()
        .map(|root| root.join("cache").join(sub))
        .unwrap_or_else(|_| PathBuf::from("cache").join(sub));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn cache_key_of(content_hash: Option<&str>, file_id: &str) -> String {
    content_hash
        .filter(|h| !h.trim().is_empty())
        .unwrap_or(file_id)
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect()
}

fn map_tracks(probed: hp_media::ProbedMediaTracks) -> PlayerMediaTracksResult {
    PlayerMediaTracksResult {
        format_name: probed.format_name,
        duration_ms: probed.duration_ms,
        bit_rate: probed.bit_rate,
        video_tracks: probed
            .video_tracks
            .into_iter()
            .map(|v| PlayerVideoTrack {
                stream_index: v.stream_index,
                codec: v.codec,
                profile: v.profile,
                pix_fmt: v.pix_fmt,
                bit_depth: v.bit_depth,
                width: v.width,
                height: v.height,
                fps: v.fps,
                r_frame_rate: v.r_frame_rate,
                avg_frame_rate: v.avg_frame_rate,
                is_vfr: v.is_vfr,
                bit_rate: v.bit_rate,
                color_space: v.color_space,
                color_transfer: v.color_transfer,
                color_primaries: v.color_primaries,
                color_range: v.color_range,
                field_order: v.field_order,
                is_interlaced: v.is_interlaced,
                is_hdr: v.is_hdr,
                is_default: v.is_default,
            })
            .collect(),
        audio_tracks: probed
            .audio_tracks
            .into_iter()
            .map(|a| PlayerAudioTrack {
                stream_index: a.stream_index,
                audio_index: a.audio_index,
                codec: a.codec,
                profile: a.profile,
                channels: a.channels,
                channel_layout: a.channel_layout,
                sample_rate: a.sample_rate,
                bit_rate: a.bit_rate,
                language: a.language,
                title: a.title,
                is_default: a.is_default,
                is_forced: a.is_forced,
            })
            .collect(),
        subtitle_tracks: probed
            .subtitle_tracks
            .into_iter()
            .map(|s| PlayerSubtitleTrack {
                id: s.id,
                source: s.source,
                stream_index: s.stream_index,
                sub_index: s.sub_index,
                codec: s.codec,
                kind: s.kind,
                language: s.language,
                title: s.title,
                is_default: s.is_default,
                is_forced: s.is_forced,
                file_path: s.file_path,
            })
            .collect(),
        font_attachments: probed
            .font_attachments
            .into_iter()
            .map(|f| PlayerFontAttachment {
                stream_index: f.stream_index,
                filename: f.filename,
                mimetype: f.mimetype,
            })
            .collect(),
        chapters: probed
            .chapters
            .into_iter()
            .map(|c| PlayerChapter {
                id: c.id,
                start_ms: c.start_ms,
                end_ms: c.end_ms,
                title: c.title,
            })
            .collect(),
    }
}

fn resolve_video_entry(
    state: &AppState,
    repo_id: &str,
    file_id: &str,
) -> HpResult<(PathBuf, Option<String>)> {
    with_repo(state, repo_id, |db| {
        let file = db
            .get_file(file_id)?
            .ok_or_else(|| HpError::NotFound(format!("文件不存在: {file_id}")))?;
        let path = resolve_file_path(db, &file)?;
        Ok((path, file.content_hash))
    })
}

/// 异步探测视频全部视频轨、音轨、内封/外挂字幕与 MKV 字体附件。
#[tauri::command]
pub(crate) async fn player_probe_tracks(
    repo_id: String,
    file_id: String,
    state: State<'_, AppState>,
) -> ApiAsync<PlayerMediaTracksResult> {
    let st = state.inner().clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let (path, _hash) = resolve_video_entry(&st, &repo_id, &file_id)?;
        let ffprobe = st
            .ffmpeg
            .ffprobe_bin()
            .ok_or_else(|| HpError::Io("未找到可用 ffprobe 可执行文件".into()))?;
        let probed = st
            .media_server
            .probe_tracks_cached(&path, &ffprobe, PROBE_TIMEOUT)?;
        Ok(map_tracks(probed))
    })
    .await
    .map_err(|e| HpError::Io(format!("探测轨道线程异常: {e}")))
    .and_then(|r| r);
    api_async(api_from_hp(outcome))
}

/// 打开或刷新一个本地 HTTP 播放会话，决定直通 Range 或零拷贝 fMP4 转封装模式。
#[tauri::command]
pub(crate) async fn player_open_session(
    repo_id: String,
    file_id: String,
    client_id: String,
    state: State<'_, AppState>,
) -> ApiAsync<PlayerStreamSessionResult> {
    let st = state.inner().clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        if !st.media_server.is_active() {
            return Err(HpError::Io("本地媒体流服务未就绪".into()));
        }
        let (path, _hash) = resolve_video_entry(&st, &repo_id, &file_id)?;
        // 切源先终止同客户端旧的活跃 FFmpeg 进程，防止句柄与磁盘争用。
        st.media_server.kill_client(&client_id);

        let (
            video_codec,
            audio_codecs,
            audio_channels,
            duration_ms,
            is_interlaced,
            is_vfr,
            bit_depth,
        ) = match st.ffmpeg.ffprobe_bin() {
            Some(ffprobe) => {
                match st
                    .media_server
                    .probe_tracks_cached(&path, &ffprobe, PROBE_TIMEOUT)
                {
                    Ok(p) => {
                        let pv = p.video_tracks.first();
                        (
                            pv.map(|v| v.codec.clone()).unwrap_or_default(),
                            p.audio_tracks
                                .iter()
                                .map(|a| a.codec.clone())
                                .collect::<Vec<_>>(),
                            p.audio_tracks
                                .iter()
                                .map(|a| a.channels.unwrap_or(2))
                                .collect::<Vec<_>>(),
                            p.duration_ms,
                            pv.is_some_and(|v| v.is_interlaced),
                            pv.is_some_and(|v| v.is_vfr),
                            pv.and_then(|v| v.bit_depth),
                        )
                    }
                    Err(_) => (
                        String::new(),
                        Vec::new(),
                        Vec::new(),
                        None,
                        false,
                        false,
                        None,
                    ),
                }
            }
            None => (
                String::new(),
                Vec::new(),
                Vec::new(),
                None,
                false,
                false,
                None,
            ),
        };

        let use_remux = should_use_remux(
            &path,
            &video_codec,
            &audio_codecs,
            audio_codecs.len(),
            is_interlaced,
            bit_depth,
        );
        let file_key = st.media_server.register_file(
            path,
            video_codec,
            audio_codecs,
            audio_channels,
            is_interlaced,
            bit_depth,
        );
        let direct_url = st.media_server.direct_url(&file_key);
        let remux_url_template = st.media_server.remux_url_template(&file_key, &client_id);
        let hwaccel_backend = st.media_server.hwaccel_backend().to_string();
        let hw_encoder = st.media_server.hw_encoder_backend().to_string();

        Ok(PlayerStreamSessionResult {
            session_id: file_key,
            base_url: st.media_server.base_url(),
            direct_url,
            remux_url_template,
            playback_mode: if use_remux { "remux" } else { "direct" }.to_string(),
            video_passthrough: true,
            hwaccel_backend,
            hw_encoder,
            is_interlaced,
            is_vfr,
            duration_ms,
        })
    })
    .await
    .map_err(|e| HpError::Io(format!("打开播放会话线程异常: {e}")))
    .and_then(|r| r);
    api_async(api_from_hp(outcome))
}

/// 关闭指定播放客户端的活跃转封装子进程。
#[tauri::command]
pub(crate) async fn player_close_session(
    client_id: String,
    state: State<'_, AppState>,
) -> ApiAsync<()> {
    let st = state.inner().clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        st.media_server.kill_client(&client_id);
        st.media_server.clear_pgs_caches();
        Ok(())
    })
    .await
    .map_err(|e| HpError::Io(format!("关闭播放会话线程异常: {e}")))
    .and_then(|r| r);
    api_async(api_from_hp(outcome))
}

fn ensure_fonts_registered(state: &AppState, video_path: &Path, cache_key: &str) -> Vec<String> {
    let Some(ffmpeg) = state.ffmpeg.ffmpeg_bin() else {
        return Vec::new();
    };
    let font_dir = cache_dir_for(state, "player-fonts").join(cache_key);
    let mut existing = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&font_dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                existing.push(p);
            }
        }
    }
    let fonts = if existing.is_empty() {
        hp_media::extract_font_attachments(video_path, &font_dir, &ffmpeg, FONT_TIMEOUT)
            .unwrap_or_default()
    } else {
        existing
    };
    fonts
        .into_iter()
        .filter_map(|p| state.media_server.register_font(cache_key, p))
        .collect()
}

/// 加载字幕（外挂直接读取；内封文本/ASS/PGS 首窗极速返回 + 后台全量缓存）。
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn player_load_subtitle(
    repo_id: String,
    file_id: String,
    source: String,
    sub_index: Option<u32>,
    kind: String,
    external_path: Option<String>,
    start_sec: Option<f64>,
    state: State<'_, AppState>,
) -> ApiAsync<PlayerSubtitleLoadResult> {
    let st = state.inner().clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let (video_path, content_hash) = resolve_video_entry(&st, &repo_id, &file_id)?;
        let ckey = cache_key_of(content_hash.as_deref(), &file_id);
        let safe_start = start_sec.unwrap_or(0.0).max(0.0);

        if source == "external" {
            let ext_p =
                external_path.ok_or_else(|| HpError::InvalidArgument("缺少外挂字幕路径".into()))?;
            let path = PathBuf::from(&ext_p);
            if !path.is_file() {
                return Err(HpError::NotFound(format!("外挂字幕不存在: {ext_p}")));
            }
            if kind == "pgs" {
                let bytes = std::fs::read(&path)
                    .map_err(|e| HpError::Io(format!("读取外挂 SUP 字幕失败: {e}")))?;
                let frames = hp_media::index_pgs_sup(&bytes);
                let pgs_key = format!("ext_{ckey}");
                let meta: Vec<_> = frames.clone();
                let url_map: std::collections::HashMap<u32, String> = st
                    .media_server
                    .register_pgs_track(&pgs_key, frames)
                    .into_iter()
                    .collect();
                let pgs_cues = meta
                    .into_iter()
                    .filter_map(|f| {
                        let url = url_map.get(&f.id)?.clone();
                        Some(PlayerPgsCue {
                            id: f.id,
                            start_ms: f.start_ms,
                            end_ms: f.end_ms,
                            x: f.x,
                            y: f.y,
                            width: f.width,
                            height: f.height,
                            canvas_width: f.canvas_width,
                            canvas_height: f.canvas_height,
                            image_url: url,
                        })
                    })
                    .collect();
                return Ok(PlayerSubtitleLoadResult {
                    kind: "pgs".to_string(),
                    content: None,
                    font_urls: Vec::new(),
                    pgs_cues,
                    partial: false,
                    complete_url: None,
                });
            }

            let raw = hp_media::read_external_subtitle_text(&path, MAX_EXTERNAL_SUB_BYTES)?;
            let is_ass = kind == "ass"
                || path.extension().and_then(|e| e.to_str()).is_some_and(|e| {
                    e.eq_ignore_ascii_case("ass") || e.eq_ignore_ascii_case("ssa")
                });
            let font_urls = if is_ass {
                ensure_fonts_registered(&st, &video_path, &ckey)
            } else {
                Vec::new()
            };
            let content = if is_ass {
                raw
            } else {
                hp_media::srt_to_webvtt(&raw)
            };
            return Ok(PlayerSubtitleLoadResult {
                kind: if is_ass { "ass" } else { "text" }.to_string(),
                content: Some(content),
                font_urls,
                pgs_cues: Vec::new(),
                partial: false,
                complete_url: None,
            });
        }

        // 内封字幕
        let idx = sub_index
            .ok_or_else(|| HpError::InvalidArgument("缺少内封字幕序号 subIndex".into()))?;
        let ffmpeg = st
            .ffmpeg
            .ffmpeg_bin()
            .ok_or_else(|| HpError::Io("未找到可用 ffmpeg 可执行文件".into()))?;
        let sub_dir = cache_dir_for(&st, "player-subs");

        if kind == "pgs" {
            let full_sup = sub_dir.join(format!("{ckey}_s{idx}.sup"));
            let (sup_path, is_partial) = if full_sup.is_file() {
                (full_sup.clone(), false)
            } else {
                let win_sup = sub_dir.join(format!("{ckey}_s{idx}_win.sup"));
                hp_media::extract_pgs_sup(
                    &video_path,
                    idx,
                    safe_start,
                    Some(PGS_WINDOW_SECS),
                    &win_sup,
                    &ffmpeg,
                    SUB_WINDOW_TIMEOUT,
                )?;
                // 后台全量抽取，供下次切回或拖远时即时命中
                let bg_video = video_path.clone();
                let bg_full = full_sup.clone();
                let bg_ff = ffmpeg.clone();
                std::thread::spawn(move || {
                    let _ = hp_media::extract_pgs_sup(
                        &bg_video,
                        idx,
                        0.0,
                        None,
                        &bg_full,
                        &bg_ff,
                        SUB_FULL_TIMEOUT,
                    );
                });
                (win_sup, true)
            };
            let bytes = std::fs::read(&sup_path)
                .map_err(|e| HpError::Io(format!("读取 PGS 缓存失败: {e}")))?;
            let frames = hp_media::index_pgs_sup(&bytes);
            let meta: Vec<_> = frames.clone();
            let pgs_key = format!("emb_{ckey}_s{idx}_{}", if is_partial { "w" } else { "f" });
            let url_map: std::collections::HashMap<u32, String> = st
                .media_server
                .register_pgs_track(&pgs_key, frames)
                .into_iter()
                .collect();
            let pgs_cues = meta
                .into_iter()
                .filter_map(|f| {
                    let url = url_map.get(&f.id)?.clone();
                    Some(PlayerPgsCue {
                        id: f.id,
                        start_ms: f.start_ms,
                        end_ms: f.end_ms,
                        x: f.x,
                        y: f.y,
                        width: f.width,
                        height: f.height,
                        canvas_width: f.canvas_width,
                        canvas_height: f.canvas_height,
                        image_url: url,
                    })
                })
                .collect();
            return Ok(PlayerSubtitleLoadResult {
                kind: "pgs".to_string(),
                content: None,
                font_urls: Vec::new(),
                pgs_cues,
                partial: is_partial,
                complete_url: None,
            });
        }

        let is_ass = kind == "ass";
        let ext = if is_ass { "ass" } else { "vtt" };
        let full_path = sub_dir.join(format!("{ckey}_s{idx}.{ext}"));
        let font_urls = if is_ass {
            ensure_fonts_registered(&st, &video_path, &ckey)
        } else {
            Vec::new()
        };

        if full_path.is_file() {
            let content = std::fs::read_to_string(&full_path)
                .map_err(|e| HpError::Io(format!("读取字幕缓存失败: {e}")))?;
            let sub_url = st
                .media_server
                .register_subtitle_file(format!("{ckey}_s{idx}.{ext}"), full_path);
            return Ok(PlayerSubtitleLoadResult {
                kind: if is_ass { "ass" } else { "text" }.to_string(),
                content: Some(content),
                font_urls,
                pgs_cues: Vec::new(),
                partial: false,
                complete_url: Some(sub_url),
            });
        }

        // 先快速抽取窗口（12.8 GB MKV 实测 ~375ms）立即返回
        let win_text = hp_media::extract_text_subtitle_window(
            &video_path,
            idx,
            safe_start,
            TEXT_WINDOW_SECS,
            is_ass,
            &ffmpeg,
            SUB_WINDOW_TIMEOUT,
        )?;
        let bg_video = video_path.clone();
        let bg_full = full_path.clone();
        let bg_ff = ffmpeg.clone();
        std::thread::spawn(move || {
            let _ = hp_media::extract_text_subtitle_full(
                &bg_video,
                idx,
                is_ass,
                &bg_full,
                &bg_ff,
                SUB_FULL_TIMEOUT,
            );
        });
        let sub_url = st
            .media_server
            .register_subtitle_file(format!("{ckey}_s{idx}.{ext}"), full_path);
        Ok(PlayerSubtitleLoadResult {
            kind: if is_ass { "ass" } else { "text" }.to_string(),
            content: Some(win_text),
            font_urls,
            pgs_cues: Vec::new(),
            partial: true,
            complete_url: Some(sub_url),
        })
    })
    .await
    .map_err(|e| HpError::Io(format!("加载字幕线程异常: {e}")))
    .and_then(|r| r);
    api_async(api_from_hp(outcome))
}

fn decode_base64(input: &str) -> HpResult<Vec<u8>> {
    let cleaned = input.split_once(',').map(|(_, b)| b).unwrap_or(input);
    let mut out = Vec::with_capacity(cleaned.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    for byte in cleaned.bytes() {
        let val = match byte {
            b'A'..=b'Z' => (byte - b'A') as u32,
            b'a'..=b'z' => (byte - b'a' + 26) as u32,
            b'0'..=b'9' => (byte - b'0' + 52) as u32,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            b' ' | b'\n' | b'\r' | b'\t' => continue,
            _ => return Err(HpError::InvalidArgument("无效的 Base64 数据".into())),
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Ok(out)
}

/// 将前端 Canvas 导出的 PNG 保存到用户选定路径。
#[tauri::command]
pub(crate) async fn player_save_frame(
    png_base64: String,
    save_path: String,
    width: Option<u32>,
    height: Option<u32>,
) -> ApiAsync<PlayerCaptureFrameResult> {
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let target = PathBuf::from(&save_path);
        if let Some(parent) = target.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let bytes = decode_base64(&png_base64)?;
        std::fs::write(&target, &bytes).map_err(|e| HpError::Io(format!("保存截图失败: {e}")))?;
        Ok(PlayerCaptureFrameResult {
            saved_path: save_path,
            width,
            height,
            source: "canvas".to_string(),
        })
    })
    .await
    .map_err(|e| HpError::Io(format!("保存截图线程异常: {e}")))
    .and_then(|r| r);
    api_async(api_from_hp(outcome))
}

/// FFmpeg 截图兜底（当 Canvas 导出失败或无首帧时使用）。
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn player_capture_frame(
    repo_id: String,
    file_id: String,
    time_sec: f64,
    rotation: i32,
    flip_h: bool,
    flip_v: bool,
    save_path: String,
    state: State<'_, AppState>,
) -> ApiAsync<PlayerCaptureFrameResult> {
    let st = state.inner().clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let (path, _hash) = resolve_video_entry(&st, &repo_id, &file_id)?;
        let ffmpeg = st
            .ffmpeg
            .ffmpeg_bin()
            .ok_or_else(|| HpError::Io("未找到可用 ffmpeg 可执行文件".into()))?;
        let out_path = PathBuf::from(&save_path);
        hp_media::capture_video_frame_ffmpeg(
            &path,
            time_sec,
            rotation,
            flip_h,
            flip_v,
            &out_path,
            &ffmpeg,
            CAPTURE_TIMEOUT,
        )?;
        Ok(PlayerCaptureFrameResult {
            saved_path: save_path,
            width: None,
            height: None,
            source: "ffmpeg".to_string(),
        })
    })
    .await
    .map_err(|e| HpError::Io(format!("ffmpeg 截图线程异常: {e}")))
    .and_then(|r| r);
    api_async(api_from_hp(outcome))
}
