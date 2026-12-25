//! 作品档案与阅读会话命令族（`work.*`）：供 `mangaprofile` / `bookprofile` / 阅读器共用。

use std::path::Path;

use hp_core::{FileIndexRow, HpError, MediaType};
use hp_dto::{ReadingSessionItem, RelatedWorkItem, WorkProfileView, WorkReadingStats};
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
    let rating = db.get_rating(file_id)?.map(|r| r.rating);
    Ok(WorkProfileView {
        file_id: row.id.as_str().to_string(),
        source_id: row.source_id.as_str().to_string(),
        default_title: default_title_for(&row),
        size: row.size,
        mtime: row.mtime,
        rating,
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

/// work.related：基于共享标签推荐同作者 / 同系列作品。
#[tauri::command]
pub(crate) fn work_related(
    repo_id: String,
    file_id: String,
    kind: String,
    limit: Option<usize>,
    state: State<AppState>,
) -> ApiResponse<Vec<RelatedWorkItem>> {
    let cap = limit.unwrap_or(10).clamp(1, 30);
    api_from_hp(with_repo(&state, &repo_id, |db| {
        let my_tags = db.list_tags_for_file(&file_id)?;
        if my_tags.is_empty() {
            return Ok(Vec::new());
        }
        let mut candidates: std::collections::HashMap<String, Vec<String>> =
            std::collections::HashMap::new();
        for tag in &my_tags {
            if let Ok(file_ids) = db.list_files_by_tag(tag.id.as_str()) {
                for other_fid in file_ids {
                    let other_id = other_fid.as_str().to_string();
                    if other_id == file_id {
                        continue;
                    }
                    candidates
                        .entry(other_id)
                        .or_default()
                        .push(tag.name.clone());
                }
            }
        }
        let mut items: Vec<RelatedWorkItem> = Vec::new();
        for (other_id, shared) in candidates {
            let Some(row) = db.get_file(&other_id)? else {
                continue;
            };
            let matches_kind = if kind == "manga" {
                row.marks.iter().any(|m| m.as_str() == "manga")
            } else {
                row.media_type == MediaType::Text || row.media_type == MediaType::Pdf
            };
            if !matches_kind {
                continue;
            }
            let profile = db.get_work_profile(&other_id)?;
            let display_title = profile
                .and_then(|p| p.display_title)
                .unwrap_or_else(|| default_title_for(&row));
            items.push(RelatedWorkItem {
                file_id: other_id,
                display_title,
                relative_path: row.relative_path,
                media_type: row.media_type.as_str().to_string(),
                shared_tags: shared,
            });
        }
        items.sort_by(|a, b| {
            b.shared_tags
                .len()
                .cmp(&a.shared_tags.len())
                .then_with(|| a.display_title.cmp(&b.display_title))
        });
        items.truncate(cap);
        Ok(items)
    }))
}

#[cfg(any(target_os = "windows", test))]
fn format_windows_select_arg(abs: &std::path::Path) -> String {
    let win_path = abs.to_string_lossy().replace('/', "\\");
    format!("/select,{win_path}")
}

/// work.reveal：在系统资源管理器中定位作品文件或目录。
#[tauri::command]
pub(crate) fn work_reveal(
    repo_id: String,
    file_id: String,
    state: State<AppState>,
) -> ApiResponse<()> {
    let resolved = with_repo(&state, &repo_id, |db| {
        let (_, abs) = crate::commands::manga::resolve_manga_path(db, &file_id)?;
        Ok(abs)
    });
    api_from_hp(resolved.and_then(|abs| {
        if !abs.exists() {
            return Err(HpError::NotFound(format!("文件不存在: {}", abs.display())));
        }
        #[cfg(target_os = "windows")]
        {
            hp_media::hidden_command("explorer")
                .arg(format_windows_select_arg(&abs))
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .map_err(|e| HpError::Io(format!("打开资源管理器失败: {e}")))?;
        }
        #[cfg(not(target_os = "windows"))]
        {
            let parent = abs.parent().unwrap_or(&abs);
            hp_media::hidden_command("xdg-open")
                .arg(parent)
                .spawn()
                .map_err(|e| HpError::Io(format!("打开文件管理器失败: {e}")))?;
        }
        Ok(())
    }))
}

#[cfg(test)]
mod tests {
    use super::format_windows_select_arg;
    use std::path::Path;

    #[test]
    fn windows_select_arg_uses_single_token_and_backslashes() {
        let arg = format_windows_select_arg(Path::new(r"E:\books/sub/novel.epub"));
        assert_eq!(arg, r"/select,E:\books\sub\novel.epub");
    }
}
