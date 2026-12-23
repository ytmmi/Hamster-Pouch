//! 媒体轨道与同目录外挂字幕探测（ffprobe JSON 解析 + 智能后缀匹配）。

use std::path::{Path, PathBuf};
use std::time::Duration;

use hp_core::{HpError, HpResult};

use crate::process::{hidden_command, run_with_timeout};

/// 常见外挂字幕扩展名。
pub const SUBTITLE_EXTS: &[&str] = &["ass", "ssa", "srt", "vtt", "sup"];

/// 常见压制/编码后缀，用于剥离后匹配同目录外挂字幕
/// （例如 `movie_av1.mkv` ↔ `movie-@shenghuo2.ass`）。
const RELEASE_SUFFIXES: &[&str] = &[
    "_av1", "_hevc", "_h265", "_x265", "_h264", "_x264", "_10bit", "_8bit", "-av1", "-hevc",
    "-h265", "-x265", "-h264", "-x264", "-10bit", "-8bit",
];

/// 解析 `"num/den"` 帧率字符串为 `f64`。
fn parse_ratio(s: &str) -> Option<f64> {
    let mut parts = s.split('/');
    let num = parts.next()?.parse::<f64>().ok()?;
    let den = parts.next().unwrap_or("1").parse::<f64>().ok()?;
    if den == 0.0 || !num.is_finite() || !den.is_finite() {
        None
    } else {
        Some(num / den)
    }
}

/// 从 `pix_fmt` 推导色深（如 `yuv420p10le` → `10`，`yuv420p` → `8`）。
pub fn bit_depth_of_pix_fmt(pix_fmt: Option<&str>) -> Option<u8> {
    let fmt = pix_fmt?.to_ascii_lowercase();
    if fmt.contains("p16") || fmt.contains("16le") || fmt.contains("16be") {
        Some(16)
    } else if fmt.contains("p12") || fmt.contains("12le") || fmt.contains("12be") {
        Some(12)
    } else if fmt.contains("p10") || fmt.contains("10le") || fmt.contains("10be") {
        Some(10)
    } else if fmt.contains("p09") || fmt.contains("9le") || fmt.contains("9be") {
        Some(9)
    } else {
        Some(8)
    }
}

/// 将字幕编码名归一为前端渲染种类：`"text" | "ass" | "pgs"`。
pub fn subtitle_kind_of_codec(codec: &str) -> &'static str {
    match codec.to_ascii_lowercase().as_str() {
        "ass" | "ssa" => "ass",
        "hdmv_pgs_subtitle" | "pgssub" | "sup" | "dvd_subtitle" | "vobsub" => "pgs",
        _ => "text",
    }
}

/// 剥离视频文件名末尾常见的编码后缀，得到用于模糊匹配外挂字幕的基准词干。
fn strip_release_suffix(stem: &str) -> &str {
    let lower = stem.to_ascii_lowercase();
    for suffix in RELEASE_SUFFIXES {
        if lower.ends_with(suffix) && stem.len() > suffix.len() {
            return &stem[..stem.len() - suffix.len()];
        }
    }
    stem
}

fn is_font_attachment(stream: &serde_json::Value) -> Option<(String, Option<String>)> {
    if stream.get("codec_type").and_then(|v| v.as_str()) != Some("attachment") {
        return None;
    }
    let tags = stream.get("tags");
    let filename = tags
        .and_then(|t| t.get("filename").or_else(|| t.get("FILENAME")))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())?;
    let mimetype = tags
        .and_then(|t| t.get("mimetype").or_else(|| t.get("MIMETYPE")))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let lower_name = filename.to_ascii_lowercase();
    let lower_mime = mimetype.as_deref().unwrap_or("").to_ascii_lowercase();
    let looks_like_font = lower_mime.contains("font")
        || lower_mime.contains("truetype")
        || lower_mime.contains("opentype")
        || lower_name.ends_with(".ttf")
        || lower_name.ends_with(".otf")
        || lower_name.ends_with(".ttc")
        || lower_name.ends_with(".woff")
        || lower_name.ends_with(".woff2");
    looks_like_font.then_some((filename, mimetype))
}

#[derive(Debug, Clone)]
pub struct ProbedVideoTrack {
    pub stream_index: i64,
    pub codec: String,
    pub profile: Option<String>,
    pub pix_fmt: Option<String>,
    pub bit_depth: Option<u8>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub fps: Option<f64>,
    pub r_frame_rate: Option<f64>,
    pub avg_frame_rate: Option<f64>,
    pub is_vfr: bool,
    pub bit_rate: Option<i64>,
    pub color_space: Option<String>,
    pub color_transfer: Option<String>,
    pub color_primaries: Option<String>,
    pub color_range: Option<String>,
    pub field_order: Option<String>,
    pub is_interlaced: bool,
    pub is_hdr: bool,
    pub is_default: bool,
}

#[derive(Debug, Clone)]
pub struct ProbedChapter {
    pub id: i64,
    pub start_ms: i64,
    pub end_ms: i64,
    pub title: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ProbedAudioTrack {
    pub stream_index: i64,
    pub audio_index: u32,
    pub codec: String,
    pub profile: Option<String>,
    pub channels: Option<i64>,
    pub channel_layout: Option<String>,
    pub sample_rate: Option<i64>,
    pub bit_rate: Option<i64>,
    pub language: Option<String>,
    pub title: Option<String>,
    pub is_default: bool,
    pub is_forced: bool,
}

#[derive(Debug, Clone)]
pub struct ProbedSubtitleTrack {
    pub id: String,
    pub source: String,
    pub stream_index: Option<i64>,
    pub sub_index: Option<u32>,
    pub codec: String,
    pub kind: String,
    pub language: Option<String>,
    pub title: Option<String>,
    pub is_default: bool,
    pub is_forced: bool,
    pub file_path: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ProbedFontAttachment {
    pub stream_index: i64,
    pub filename: String,
    pub mimetype: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct ProbedMediaTracks {
    pub format_name: Option<String>,
    pub duration_ms: Option<i64>,
    pub bit_rate: Option<i64>,
    pub video_tracks: Vec<ProbedVideoTrack>,
    pub audio_tracks: Vec<ProbedAudioTrack>,
    pub subtitle_tracks: Vec<ProbedSubtitleTrack>,
    pub font_attachments: Vec<ProbedFontAttachment>,
    pub chapters: Vec<ProbedChapter>,
}

fn tag_str(stream: &serde_json::Value, key: &str) -> Option<String> {
    let tags = stream.get("tags")?;
    let val = tags
        .get(key)
        .or_else(|| tags.get(key.to_ascii_uppercase()))?;
    let s = val.as_str()?.trim();
    if s.is_empty() || s.eq_ignore_ascii_case("und") {
        None
    } else {
        Some(s.to_string())
    }
}

fn disp_flag(stream: &serde_json::Value, key: &str) -> bool {
    stream
        .get("disposition")
        .and_then(|d| d.get(key))
        .and_then(|v| v.as_i64())
        .unwrap_or(0)
        != 0
}

fn parse_i64_str(val: Option<&serde_json::Value>) -> Option<i64> {
    let v = val?;
    v.as_i64()
        .or_else(|| v.as_str().and_then(|s| s.parse::<i64>().ok()))
}

/// 纯函数：把 ffprobe JSON 输出解析为结构化轨道与字体附件列表。
pub fn parse_tracks_json(json_bytes: &[u8]) -> HpResult<ProbedMediaTracks> {
    let value: serde_json::Value = serde_json::from_slice(json_bytes)
        .map_err(|e| HpError::Io(format!("解析 ffprobe JSON 失败: {e}")))?;

    let format_name = value
        .pointer("/format/format_name")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let duration_ms = value
        .pointer("/format/duration")
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|secs| secs.is_finite() && *secs > 0.0)
        .map(|secs| (secs * 1000.0).round() as i64);
    let bit_rate = parse_i64_str(value.pointer("/format/bit_rate"));

    let mut video_tracks = Vec::new();
    let mut audio_tracks = Vec::new();
    let mut subtitle_tracks = Vec::new();
    let mut font_attachments = Vec::new();
    let mut audio_idx: u32 = 0;
    let mut sub_idx: u32 = 0;

    if let Some(streams) = value.get("streams").and_then(|s| s.as_array()) {
        for s in streams {
            let stream_index = s.get("index").and_then(|v| v.as_i64()).unwrap_or(0);
            let codec_type = s.get("codec_type").and_then(|v| v.as_str()).unwrap_or("");
            let codec = s
                .get("codec_name")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown")
                .to_string();

            match codec_type {
                "video" => {
                    if disp_flag(s, "attached_pic") {
                        continue;
                    }
                    let pix_fmt = s
                        .get("pix_fmt")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    let bit_depth = bit_depth_of_pix_fmt(pix_fmt.as_deref());
                    let r_frame_rate = s
                        .get("r_frame_rate")
                        .and_then(|v| v.as_str())
                        .and_then(parse_ratio)
                        .filter(|r| *r > 0.0);
                    let avg_frame_rate = s
                        .get("avg_frame_rate")
                        .and_then(|v| v.as_str())
                        .and_then(parse_ratio)
                        .filter(|r| *r > 0.0);
                    let fps = avg_frame_rate.or(r_frame_rate);
                    let is_vfr = match (r_frame_rate, avg_frame_rate) {
                        (Some(rf), Some(af)) => {
                            let mx = rf.max(af);
                            mx > 0.0 && ((rf - af).abs() / mx) > 0.03
                        }
                        _ => false,
                    };
                    let color_transfer = s
                        .get("color_transfer")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    let color_primaries = s
                        .get("color_primaries")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    let color_range = s
                        .get("color_range")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_ascii_lowercase());
                    let field_order = s
                        .get("field_order")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_ascii_lowercase());
                    let is_interlaced =
                        matches!(field_order.as_deref(), Some("tt" | "bb" | "tb" | "bt"));
                    let is_hdr = matches!(
                        color_transfer
                            .as_deref()
                            .map(|t| t.to_ascii_lowercase())
                            .as_deref(),
                        Some("smpte2084" | "arib-std-b67")
                    ) || color_primaries
                        .as_deref()
                        .is_some_and(|p| p.eq_ignore_ascii_case("bt2020"));
                    video_tracks.push(ProbedVideoTrack {
                        stream_index,
                        codec,
                        profile: s
                            .get("profile")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string()),
                        pix_fmt,
                        bit_depth,
                        width: s.get("width").and_then(|v| v.as_i64()),
                        height: s.get("height").and_then(|v| v.as_i64()),
                        fps,
                        r_frame_rate,
                        avg_frame_rate,
                        is_vfr,
                        bit_rate: parse_i64_str(s.get("bit_rate")),
                        color_space: s
                            .get("color_space")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string()),
                        color_transfer,
                        color_primaries,
                        color_range,
                        field_order,
                        is_interlaced,
                        is_hdr,
                        is_default: disp_flag(s, "default"),
                    });
                }
                "audio" => {
                    audio_tracks.push(ProbedAudioTrack {
                        stream_index,
                        audio_index: audio_idx,
                        codec,
                        profile: s
                            .get("profile")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string()),
                        channels: s.get("channels").and_then(|v| v.as_i64()),
                        channel_layout: s
                            .get("channel_layout")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string()),
                        sample_rate: parse_i64_str(s.get("sample_rate")),
                        bit_rate: parse_i64_str(s.get("bit_rate")),
                        language: tag_str(s, "language"),
                        title: tag_str(s, "title"),
                        is_default: disp_flag(s, "default"),
                        is_forced: disp_flag(s, "forced"),
                    });
                    audio_idx += 1;
                }
                "subtitle" => {
                    let kind = subtitle_kind_of_codec(&codec).to_string();
                    subtitle_tracks.push(ProbedSubtitleTrack {
                        id: format!("emb:{sub_idx}"),
                        source: "embedded".to_string(),
                        stream_index: Some(stream_index),
                        sub_index: Some(sub_idx),
                        codec,
                        kind,
                        language: tag_str(s, "language"),
                        title: tag_str(s, "title"),
                        is_default: disp_flag(s, "default"),
                        is_forced: disp_flag(s, "forced"),
                        file_path: None,
                    });
                    sub_idx += 1;
                }
                "attachment" => {
                    if let Some((filename, mimetype)) = is_font_attachment(s) {
                        font_attachments.push(ProbedFontAttachment {
                            stream_index,
                            filename,
                            mimetype,
                        });
                    }
                }
                _ => {}
            }
        }
    }

    let mut chapters = Vec::new();
    if let Some(ch_arr) = value.get("chapters").and_then(|c| c.as_array()) {
        for (idx, c) in ch_arr.iter().enumerate() {
            let id = c.get("id").and_then(|v| v.as_i64()).unwrap_or(idx as i64);
            let start_ms = c
                .get("start_time")
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<f64>().ok())
                .filter(|v| v.is_finite() && *v >= 0.0)
                .map(|s| (s * 1000.0).round() as i64)
                .unwrap_or(0);
            let end_ms = c
                .get("end_time")
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<f64>().ok())
                .filter(|v| v.is_finite() && *v >= 0.0)
                .map(|s| (s * 1000.0).round() as i64)
                .unwrap_or(start_ms);
            let title = tag_str(c, "title");
            chapters.push(ProbedChapter {
                id,
                start_ms,
                end_ms,
                title,
            });
        }
    }

    Ok(ProbedMediaTracks {
        format_name,
        duration_ms,
        bit_rate,
        video_tracks,
        audio_tracks,
        subtitle_tracks,
        font_attachments,
        chapters,
    })
}

/// 扫描同目录匹配的外挂字幕文件（精确同名/带语言后缀 + 剥离压制后缀的前缀匹配）。
pub fn find_sibling_subtitles(video_path: &Path) -> Vec<ProbedSubtitleTrack> {
    let Some(dir) = video_path.parent() else {
        return Vec::new();
    };
    let Some(stem) = video_path.file_stem().and_then(|s| s.to_str()) else {
        return Vec::new();
    };
    let base_stem = strip_release_suffix(stem);
    let stem_lower = stem.to_ascii_lowercase();
    let base_lower = base_stem.to_ascii_lowercase();

    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };

    let mut matched: Vec<(u8, String, PathBuf, String)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
            continue;
        };
        let ext_lower = ext.to_ascii_lowercase();
        if !SUBTITLE_EXTS.contains(&ext_lower.as_str()) {
            continue;
        }
        let Some(file_stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let sub_lower = file_stem.to_ascii_lowercase();

        // 优先级 0: 完全同名；1: 同名 + 分隔符后缀；2: 剥离编码后缀后相同或带分隔符后缀
        let priority = if sub_lower == stem_lower {
            Some(0)
        } else if sub_lower.starts_with(&stem_lower)
            && matches!(
                sub_lower.as_bytes().get(stem_lower.len()),
                Some(b'.' | b'-' | b'_' | b' ' | b'[')
            )
        {
            Some(1)
        } else if base_lower.len() >= 4
            && (sub_lower == base_lower
                || (sub_lower.starts_with(&base_lower)
                    && matches!(
                        sub_lower.as_bytes().get(base_lower.len()),
                        Some(b'.' | b'-' | b'_' | b' ' | b'[')
                    )))
        {
            Some(2)
        } else {
            None
        };

        if let Some(p) = priority {
            let label = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or(file_stem)
                .to_string();
            matched.push((p, label, path, ext_lower));
        }
    }

    matched.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));

    matched
        .into_iter()
        .enumerate()
        .map(|(idx, (_prio, label, path, ext))| {
            let kind = subtitle_kind_of_codec(&ext).to_string();
            ProbedSubtitleTrack {
                id: format!("ext:{idx}:{label}"),
                source: "external".to_string(),
                stream_index: None,
                sub_index: None,
                codec: ext,
                kind,
                language: None,
                title: Some(label),
                is_default: false,
                is_forced: false,
                file_path: Some(path.to_string_lossy().to_string()),
            }
        })
        .collect()
}

/// 探测视频全部轨道、内封字幕、字体附件及同目录外挂字幕。
pub fn probe_media_tracks(
    video_path: &Path,
    ffprobe_bin: &Path,
    timeout: Duration,
) -> HpResult<ProbedMediaTracks> {
    let mut cmd = hidden_command(ffprobe_bin);
    cmd.args([
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        "-show_chapters",
    ])
    .arg(video_path);

    let output = run_with_timeout(&mut cmd, timeout)?;
    if !output.status.success() {
        return Err(HpError::Io(format!(
            "ffprobe 轨道探测失败: {}",
            String::from_utf8_lossy(&output.stderr)
        )));
    }

    let mut result = parse_tracks_json(&output.stdout)?;
    let mut externals = find_sibling_subtitles(video_path);
    // 外挂字幕排在内封前面，便于用户优先看到校对过的外挂字幕。
    externals.append(&mut result.subtitle_tracks);
    result.subtitle_tracks = externals;
    Ok(result)
}

/// 轻量化探测 `target_sec` 附近前一个视频关键帧的真实 PTS（秒），
/// 用于 `remux copy` 模式下校准前端 `streamOffsetSec` 与字幕时钟。
pub fn probe_keyframe_pts_sec(
    video_path: &Path,
    target_sec: f64,
    ffprobe_bin: &Path,
    timeout: Duration,
) -> Option<f64> {
    if !target_sec.is_finite() || target_sec <= 0.0 {
        return Some(0.0);
    }
    let window_start = (target_sec - 12.0).max(0.0);
    let mut cmd = hidden_command(ffprobe_bin);
    cmd.args([
        "-v",
        "error",
        "-read_intervals",
        &format!("{window_start:.3}%{target_sec:.3}"),
        "-select_streams",
        "v:0",
        "-skip_frame",
        "nokey",
        "-show_entries",
        "packet=pts_time,flags",
        "-of",
        "csv=p=0",
    ])
    .arg(video_path);

    let output = run_with_timeout(&mut cmd, timeout).ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let mut best: Option<f64> = None;
    for line in text.lines() {
        let mut cols = line.split(',');
        let pts = cols.next()?.trim().parse::<f64>().ok()?;
        let flags = cols.next().unwrap_or("");
        if !pts.is_finite() || pts < 0.0 {
            continue;
        }
        if !flags.contains('K') {
            continue;
        }
        if pts <= target_sec + 0.05 && best.is_none_or(|b| pts > b) {
            best = Some(pts);
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_video_audio_subtitles_and_fonts() {
        let sample = br#"{
            "format": { "format_name": "matroska,webm", "duration": "6320.12", "bit_rate": "3731000" },
            "streams": [
                {
                    "index": 0, "codec_type": "video", "codec_name": "av1",
                    "profile": "Main", "pix_fmt": "yuv420p10le",
                    "width": 3840, "height": 2160, "r_frame_rate": "24000/1001",
                    "disposition": { "default": 1 }
                },
                {
                    "index": 1, "codec_type": "audio", "codec_name": "opus",
                    "channels": 6, "channel_layout": "5.1", "sample_rate": "48000",
                    "tags": { "language": "jpn", "title": "Japanese 6ch" },
                    "disposition": { "default": 1 }
                },
                {
                    "index": 2, "codec_type": "subtitle", "codec_name": "hdmv_pgs_subtitle",
                    "tags": { "language": "jpn" },
                    "disposition": { "default": 0 }
                },
                {
                    "index": 3, "codec_type": "attachment",
                    "tags": { "filename": "NotoSans.otf", "mimetype": "font/otf" }
                }
            ]
        }"#;
        let tracks = parse_tracks_json(sample).expect("parse should succeed");
        assert_eq!(tracks.duration_ms, Some(6_320_120));
        assert_eq!(tracks.video_tracks.len(), 1);
        assert_eq!(tracks.video_tracks[0].bit_depth, Some(10));
        assert_eq!(tracks.audio_tracks.len(), 1);
        assert_eq!(tracks.audio_tracks[0].audio_index, 0);
        assert_eq!(tracks.audio_tracks[0].language.as_deref(), Some("jpn"));
        assert_eq!(tracks.subtitle_tracks.len(), 1);
        assert_eq!(tracks.subtitle_tracks[0].kind, "pgs");
        assert_eq!(tracks.font_attachments.len(), 1);
        assert_eq!(tracks.font_attachments[0].filename, "NotoSans.otf");
    }

    #[test]
    fn detects_vfr_interlaced_hdr_color_range_and_chapters() {
        let sample = br#"{
            "format": { "format_name": "mpegts", "duration": "120.0", "bit_rate": "8000000" },
            "streams": [
                {
                    "index": 0, "codec_type": "video", "codec_name": "hevc",
                    "pix_fmt": "yuv420p10le", "width": 1920, "height": 1080,
                    "r_frame_rate": "30000/1001", "avg_frame_rate": "24000/1001",
                    "color_range": "TV", "color_transfer": "smpte2084",
                    "color_primaries": "bt2020", "field_order": "TT",
                    "disposition": { "default": 1 }
                }
            ],
            "chapters": [
                { "id": 1, "start_time": "0.0", "end_time": "60.5", "tags": { "title": "Intro" } }
            ]
        }"#;
        let tracks = parse_tracks_json(sample).expect("parse should succeed");
        let v = &tracks.video_tracks[0];
        assert_eq!(v.color_range.as_deref(), Some("tv"));
        assert_eq!(v.field_order.as_deref(), Some("tt"));
        assert!(v.is_interlaced);
        assert!(v.is_vfr);
        assert!(v.is_hdr);
        assert_eq!(tracks.chapters.len(), 1);
        assert_eq!(tracks.chapters[0].title.as_deref(), Some("Intro"));
        assert_eq!(tracks.chapters[0].end_ms, 60_500);
    }

    #[test]
    fn matches_external_subtitles_with_release_suffix() {
        let dir = tempfile::tempdir().expect("tempdir");
        let video = dir
            .path()
            .join("Cosmic.Princess.Kaguya.2026.H.264-VARYG_av1.mkv");
        let ass = dir
            .path()
            .join("Cosmic.Princess.Kaguya.2026.H.264-VARYG-@shenghuo2.ass");
        let unrelated = dir.path().join("other.srt");
        std::fs::write(&video, b"").unwrap();
        std::fs::write(&ass, b"[Script Info]").unwrap();
        std::fs::write(&unrelated, b"1").unwrap();

        let found = find_sibling_subtitles(&video);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].kind, "ass");
        assert!(
            found[0]
                .title
                .as_deref()
                .unwrap_or("")
                .contains("@shenghuo2")
        );
    }
}
