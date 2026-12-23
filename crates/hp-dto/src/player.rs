//! `player.*` 域的跨层 DTO（视频多音轨/字幕/流会话/截图）。

use serde::Serialize;
use ts_rs::TS;

/// 视频轨道信息（来自 ffprobe）。
#[derive(Serialize, TS, Clone)]
pub struct PlayerVideoTrack {
    #[ts(type = "number")]
    pub stream_index: i64,
    pub codec: String,
    pub profile: Option<String>,
    pub pix_fmt: Option<String>,
    #[ts(type = "number | null")]
    pub bit_depth: Option<u8>,
    #[ts(type = "number | null")]
    pub width: Option<i64>,
    #[ts(type = "number | null")]
    pub height: Option<i64>,
    pub fps: Option<f64>,
    pub r_frame_rate: Option<f64>,
    pub avg_frame_rate: Option<f64>,
    pub is_vfr: bool,
    #[ts(type = "number | null")]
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

/// 章节信息（来自 ffprobe）。
#[derive(Serialize, TS, Clone)]
pub struct PlayerChapter {
    #[ts(type = "number")]
    pub id: i64,
    #[ts(type = "number")]
    pub start_ms: i64,
    #[ts(type = "number")]
    pub end_ms: i64,
    pub title: Option<String>,
}

/// 音轨信息（来自 ffprobe）。
#[derive(Serialize, TS, Clone)]
pub struct PlayerAudioTrack {
    #[ts(type = "number")]
    pub stream_index: i64,
    /// 0-based 音轨序号（用于 ffmpeg `-map 0:a:<audio_index>`）。
    #[ts(type = "number")]
    pub audio_index: u32,
    pub codec: String,
    pub profile: Option<String>,
    #[ts(type = "number | null")]
    pub channels: Option<i64>,
    pub channel_layout: Option<String>,
    #[ts(type = "number | null")]
    pub sample_rate: Option<i64>,
    #[ts(type = "number | null")]
    pub bit_rate: Option<i64>,
    pub language: Option<String>,
    pub title: Option<String>,
    pub is_default: bool,
    pub is_forced: bool,
}

/// 字幕轨信息（内封与同目录外挂统一形状）。
#[derive(Serialize, TS, Clone)]
pub struct PlayerSubtitleTrack {
    pub id: String,
    /// `"embedded"` | `"external"`
    pub source: String,
    #[ts(type = "number | null")]
    pub stream_index: Option<i64>,
    /// 0-based 字幕轨序号（内封字幕用于 ffmpeg `-map 0:s:<sub_index>`）。
    #[ts(type = "number | null")]
    pub sub_index: Option<u32>,
    pub codec: String,
    /// `"text"` | `"ass"` | `"pgs"`
    pub kind: String,
    pub language: Option<String>,
    pub title: Option<String>,
    pub is_default: bool,
    pub is_forced: bool,
    pub file_path: Option<String>,
}

/// MKV 内封字体附件元信息。
#[derive(Serialize, TS, Clone)]
pub struct PlayerFontAttachment {
    #[ts(type = "number")]
    pub stream_index: i64,
    pub filename: String,
    pub mimetype: Option<String>,
}

/// `player.probeTracks` 返回体。
#[derive(Serialize, TS, Clone)]
pub struct PlayerMediaTracksResult {
    pub format_name: Option<String>,
    #[ts(type = "number | null")]
    pub duration_ms: Option<i64>,
    #[ts(type = "number | null")]
    pub bit_rate: Option<i64>,
    pub video_tracks: Vec<PlayerVideoTrack>,
    pub audio_tracks: Vec<PlayerAudioTrack>,
    pub subtitle_tracks: Vec<PlayerSubtitleTrack>,
    pub font_attachments: Vec<PlayerFontAttachment>,
    pub chapters: Vec<PlayerChapter>,
}

/// `player.openSession` 返回体。
#[derive(Serialize, TS, Clone)]
pub struct PlayerStreamSessionResult {
    pub session_id: String,
    pub base_url: String,
    pub direct_url: String,
    pub remux_url_template: String,
    /// `"direct"` | `"remux"`
    pub playback_mode: String,
    pub video_passthrough: bool,
    pub hwaccel_backend: String,
    pub hw_encoder: String,
    pub is_interlaced: bool,
    pub is_vfr: bool,
    #[ts(type = "number | null")]
    pub duration_ms: Option<i64>,
}

/// PGS/SUP 图形字幕单帧时间轴与位图定位。
#[derive(Serialize, TS, Clone)]
pub struct PlayerPgsCue {
    #[ts(type = "number")]
    pub id: u32,
    #[ts(type = "number")]
    pub start_ms: i64,
    #[ts(type = "number")]
    pub end_ms: i64,
    #[ts(type = "number")]
    pub x: u32,
    #[ts(type = "number")]
    pub y: u32,
    #[ts(type = "number")]
    pub width: u32,
    #[ts(type = "number")]
    pub height: u32,
    #[ts(type = "number")]
    pub canvas_width: u32,
    #[ts(type = "number")]
    pub canvas_height: u32,
    pub image_url: String,
}

/// `player.loadSubtitle` 返回体。
#[derive(Serialize, TS, Clone)]
pub struct PlayerSubtitleLoadResult {
    /// `"text"` | `"ass"` | `"pgs"`
    pub kind: String,
    pub content: Option<String>,
    pub font_urls: Vec<String>,
    pub pgs_cues: Vec<PlayerPgsCue>,
    pub partial: bool,
    pub complete_url: Option<String>,
}

/// `player.captureFrame` 返回体。
#[derive(Serialize, TS, Clone)]
pub struct PlayerCaptureFrameResult {
    pub saved_path: String,
    #[ts(type = "number | null")]
    pub width: Option<u32>,
    #[ts(type = "number | null")]
    pub height: Option<u32>,
    /// `"canvas"` | `"ffmpeg"`
    pub source: String,
}
