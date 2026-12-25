//! 系统存储与运行时媒体工具（`cache.*` / `media.ffmpeg*`）的 DTO。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// 单个缓存分区的运行时占用统计（`cache.stats`）。
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
pub struct CachePartitionStatsDto {
    /// 分区标识：`manga_pages` / `thumbnails` / `player_cache` / `debug_log`。
    pub id: String,
    pub path: String,
    #[ts(type = "number")]
    pub file_count: u64,
    #[ts(type = "number")]
    pub total_bytes: u64,
    #[ts(type = "number")]
    pub max_bytes: u64,
    pub ttl_days: u32,
}

/// `cache.stats` 返回。
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
pub struct CacheStatsResponseDto {
    pub partitions: Vec<CachePartitionStatsDto>,
    #[ts(type = "number")]
    pub total_bytes: u64,
    #[ts(type = "number")]
    pub log_bytes: u64,
}

/// `cache.clean` 参数。
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
pub struct CacheCleanRequestDto {
    /// `"all" | "manga_pages" | "thumbnails" | "player_cache" | "debug_log"`。
    pub partition: String,
}

/// `cache.clean` 返回。
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
pub struct CacheCleanResponseDto {
    #[ts(type = "number")]
    pub deleted_files: u64,
    #[ts(type = "number")]
    pub freed_bytes: u64,
}

/// `media.ffmpegStatus` 返回。
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
pub struct FfmpegStatusDto {
    pub ffmpeg_path: Option<String>,
    /// `env` / `custom` / `bundled` / `system_path` / `missing`。
    pub ffmpeg_source: String,
    pub ffmpeg_version: Option<String>,
    pub ffprobe_path: Option<String>,
    /// `env` / `custom` / `bundled` / `system_path` / `missing`。
    pub ffprobe_source: String,
    pub ffprobe_version: Option<String>,
    /// 当前安装目录内是否存在内置 `external-cli/ffmpeg/bin/ffmpeg.exe`。
    pub bundled_present: bool,
}

/// `media.ffmpegTest` 参数。
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
pub struct FfmpegTestRequestDto {
    pub ffmpeg_path: Option<String>,
    pub ffprobe_path: Option<String>,
}

/// `media.ffmpegTest` 返回。
#[derive(Serialize, Deserialize, TS, Clone, Debug)]
pub struct FfmpegTestResponseDto {
    pub ok: bool,
    pub ffmpeg_version: Option<String>,
    pub ffprobe_version: Option<String>,
    pub resolved_ffmpeg: Option<String>,
    pub resolved_ffprobe: Option<String>,
    pub error: Option<String>,
}
