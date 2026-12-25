//! `music.*` 域的跨层 DTO（音乐预览元数据、封面与收藏）。

use serde::Serialize;
use ts_rs::TS;

/// `music.metaBatch` 返回元素。
#[derive(Serialize, TS, Clone)]
pub struct MusicTrackMetaItem {
    pub file_id: String,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    #[ts(type = "number | null")]
    pub duration_ms: Option<i64>,
    pub cover_path: Option<String>,
    pub cover_color: Option<String>,
    pub has_cover_override: bool,
    pub favorited: bool,
}

/// `music.cover` / `music.setCover` / `music.clearCover` 返回体。
#[derive(Serialize, TS, Clone)]
pub struct MusicCoverResult {
    pub file_id: String,
    pub cover_path: Option<String>,
    pub cover_color: Option<String>,
    pub has_cover_override: bool,
}

/// `music.setFavorite` 返回体。
#[derive(Serialize, TS, Clone)]
pub struct MusicFavoriteResult {
    pub file_id: String,
    pub favorited: bool,
}
