//! 作品档案与阅读会话命令族（`work.*`）：供 `mangaprofile` / `bookprofile` / 阅读器共用。

use std::path::Path;

use hp_core::{FileIndexRow, HpError, MediaType};
use hp_dto::{ReadingSessionItem, WorkProfileView, WorkReadingStats};
use hp_repo::{NewReadingSession, ReadingSessionRow, ReadingStatsSummary};
use tauri::State;

use crate::AppState;
use crate::commands::shared::{ApiResponse, api_from_hp, with_repo, with_repo_mut};

fn default_title_for(row: &FileIndexRow) -> String {
    let base = row
        .relative_path
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(&row.relative_path);
    if row.media_type == MediaType::Folder {
        return base.to_string();
    }
    Path::new(base)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(base)
        .to_string()
}

fn stats_to_dto(s: ReadingStatsSummary) -> WorkReadingStats {
    WorkReadingStats {
        read_count: s.read_count,
        total_duration_sec: s.total_duration_sec,
        last_read_at: s.last_read_at,
        last_chapter_key: s.last_chapter_key,
        last_page_index: s.last_page_index,
        last_page_count: s.last_page_count,
        last_progress: s.last_progress,
    }
}

fn session_to_dto(r: ReadingSessionRow) -> ReadingSessionItem {
    ReadingSessionItem {
        id: r.id,
        file_id: r.file_id,
        kind: r.kind,
        chapter_key: r.chapter_key,
        page_index: r.page_index,
        page_count: r.page_count,
        progress: r.progress,
        duration_sec: r.duration_sec,
        started_at: r.started_at,
        ended_at: r.ended_at,
    }
}

fn build_profile_view(db: &hp_repo::RepoDb, file_id: &str) -> hp_core::HpResult<WorkProfileView> {
    let row = db
        .get_file(file_id)?
        .ok_or_else(|| HpError::NotFound(format!("作品不存在: {file_id}")))?;
    let profile = db.get_work_profile(file_id)?;
    let reading = db.get_reading_stats(file_id)?;
    Ok(WorkProfileView {
        file_id: row.id.as_str().to_string(),
        source_id: row.source_id.as_str().to_string(),
        default_title: default_title_for(&row),
        relative_path: row.relative_path,
        media_type: row.media_type.as_str().to_string(),
        display_title: profile.as_ref().and_then(|p| p.display_title.clone()),
        description: profile.as_ref().and_then(|p| p.description.clone()),
        marks: row
            .marks
            .into_iter()
            .map(|m| m.as_str().to_string())
            .collect(),
        reading: stats_to_dto(reading),
        updated_at: profile.map(|p| p.updated_at),
    })
}

/// work.profile：获取作品档案详情（标题、简介、标记、阅读统计）。
#[tauri::command]
pub(crate) fn work_profile(
    repo_id: String,
    file_id: String,
    state: State<AppState>,
) -> ApiResponse<WorkProfileView> {
    api_from_hp(with_repo(&state, &repo_id, |db| {
        build_profile_view(db, &file_id)
    }))
}

/// work.updateProfile：更新作品显示名和/或简介。
#[tauri::command]
pub(crate) fn work_update_profile(
    repo_id: String,
    file_id: String,
    display_title: Option<String>,
    description: Option<String>,
    state: State<AppState>,
) -> ApiResponse<WorkProfileView> {
    api_from_hp(with_repo_mut(&state, &repo_id, |db| {
        if db.get_file(&file_id)?.is_none() {
            return Err(HpError::NotFound(format!("作品不存在: {file_id}")));
        }
        db.upsert_work_profile(&file_id, display_title.as_deref(), description.as_deref())?;
        build_profile_view(db, &file_id)
    }))
}

/// work.recordReading：记录一次阅读会话或进度快照。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) fn work_record_reading(
    repo_id: String,
    file_id: String,
    kind: String,
    chapter_key: Option<String>,
    page_index: i64,
    page_count: Option<i64>,
    progress: f64,
    duration_sec: i64,
    state: State<AppState>,
) -> ApiResponse<ReadingSessionItem> {
    api_from_hp(with_repo_mut(&state, &repo_id, |db| {
        if db.get_file(&file_id)?.is_none() {
            return Err(HpError::NotFound(format!("作品不存在: {file_id}")));
        }
        let saved = db.record_reading_session(&NewReadingSession {
            file_id,
            kind,
            chapter_key,
            page_index,
            page_count,
            progress,
            duration_sec,
            started_at: None,
            ended_at: None,
        })?;
        Ok(session_to_dto(saved))
    }))
}

/// work.readingStatsBatch：批量获取一组作品的阅读统计摘要。
#[tauri::command]
pub(crate) fn work_reading_stats_batch(
    repo_id: String,
    file_ids: Vec<String>,
    state: State<AppState>,
) -> ApiResponse<std::collections::HashMap<String, WorkReadingStats>> {
    api_from_hp(with_repo(&state, &repo_id, |db| {
        let map = db.get_reading_stats_batch(&file_ids)?;
        Ok(map.into_iter().map(|(k, v)| (k, stats_to_dto(v))).collect())
    }))
}

/// work.readingSessions：列出作品的最近阅读会话。
#[tauri::command]
pub(crate) fn work_reading_sessions(
    repo_id: String,
    file_id: String,
    limit: Option<i64>,
    state: State<AppState>,
) -> ApiResponse<Vec<ReadingSessionItem>> {
    api_from_hp(with_repo(&state, &repo_id, |db| {
        let rows = db.list_reading_sessions(&file_id, limit.unwrap_or(20))?;
        Ok(rows.into_iter().map(session_to_dto).collect())
    }))
}
