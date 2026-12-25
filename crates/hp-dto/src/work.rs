//! 漫画 / 图书作品档案、章节、阅读会话与父子标签 DTO。

use serde::Serialize;
use ts_rs::TS;

/// 作品阅读统计摘要。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WorkReadingStats {
    #[ts(type = "number")]
    pub read_count: u64,
    #[ts(type = "number")]
    pub total_duration_sec: u64,
    pub last_read_at: Option<String>,
    pub last_chapter_key: Option<String>,
    #[ts(type = "number")]
    pub last_page_index: i64,
    #[ts(type = "number | null")]
    pub last_page_count: Option<i64>,
    pub last_progress: f64,
}

/// 作品档案详情（供 `mangaprofile` / `bookprofile` 面板）。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct WorkProfileView {
    pub file_id: String,
    pub source_id: String,
    pub relative_path: String,
    pub media_type: String,
    pub default_title: String,
    pub display_title: Option<String>,
    pub description: Option<String>,
    pub marks: Vec<String>,
    #[ts(type = "number")]
    pub size: i64,
    pub mtime: String,
    #[ts(type = "number | null")]
    pub rating: Option<i64>,
    pub reading: WorkReadingStats,
    pub updated_at: Option<String>,
}

/// 同作者/同系列相关作品推荐项。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RelatedWorkItem {
    pub file_id: String,
    pub display_title: String,
    pub relative_path: String,
    pub media_type: String,
    pub shared_tags: Vec<String>,
}

/// 漫画章节条目。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MangaChapterItem {
    pub key: String,
    pub title: String,
    /// `"folder"` | `"archive"`
    pub kind: String,
    #[ts(type = "number")]
    pub page_count: usize,
    pub cover_hint: Option<String>,
}

/// 漫画元信息（供 `mangapreview` / `mangaprofile` / `mangareader`）。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MangaMetaView {
    pub file_id: String,
    /// `"archive"` | `"folder"` | `"pdf"`
    pub source_kind: String,
    pub encrypted: bool,
    #[ts(type = "number")]
    pub page_count: usize,
    pub first_page_key: Option<String>,
    pub chapters: Vec<MangaChapterItem>,
}

/// 漫画页列表响应。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MangaPageListView {
    pub file_id: String,
    pub chapter_key: Option<String>,
    pub pages: Vec<String>,
}

/// 漫画单页图像路径响应。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MangaPageImageView {
    pub path: String,
    pub mime: String,
}

/// 阅读会话行 DTO。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ReadingSessionItem {
    pub id: String,
    pub file_id: String,
    pub kind: String,
    pub chapter_key: Option<String>,
    #[ts(type = "number")]
    pub page_index: i64,
    #[ts(type = "number | null")]
    pub page_count: Option<i64>,
    pub progress: f64,
    #[ts(type = "number")]
    pub duration_sec: i64,
    pub started_at: String,
    pub ended_at: String,
}

/// `tag.fileWithParents` 返回的单条标签（含父标签名称列表）。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TagWithParentsItem {
    pub tag_id: String,
    pub name: String,
    pub parent_names: Vec<String>,
    /// `"user"` | `"auto"`
    pub source: String,
}

/// `tag.addParentChild` 返回结果。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ParentChildTagResult {
    pub parent_tag_id: String,
    pub parent_name: String,
    pub child_tag_ids: Vec<String>,
    pub child_names: Vec<String>,
}

/// `book.search` 全书检索单条命中。
#[derive(Serialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BookSearchHit {
    pub cursor: String,
    pub excerpt: String,
    pub chapter_title: Option<String>,
}
