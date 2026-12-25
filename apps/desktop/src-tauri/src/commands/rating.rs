//! M4：评分命令桥接（仓库内 0-5 星评分）。
//!
//! **D76 迁移状态：已包装**（批次 `tag`，2026-09；`rating.*` 与 `tag.*` 同属契约
//! 第 3.5 节，一并迁移）。返回 `{ ok, data?, error? }`；前端 `api/rating.ts` 经
//! `unwrapApi` 解包。评分越界由领域层判为 `validation`。

use tauri::State;

use crate::AppState;
use crate::commands::shared::{ApiResponse, api_from_hp, with_repo, with_repo_mut};

/// rating.set：设置文件评分（0-5）。
#[tauri::command]
pub(crate) fn rating_set(
    repo_id: String,
    file_id: String,
    rating: i64,
    state: State<AppState>,
) -> ApiResponse<()> {
    api_from_hp(with_repo_mut(&state, &repo_id, |db| {
        db.upsert_rating(&file_id, rating)?;
        Ok(())
    }))
}

/// rating.get：读取文件评分。
#[tauri::command]
pub(crate) fn rating_get(
    repo_id: String,
    file_id: String,
    state: State<AppState>,
) -> ApiResponse<Option<i64>> {
    api_from_hp(with_repo(&state, &repo_id, |db| {
        Ok(db.get_rating(&file_id)?.map(|r| r.rating))
    }))
}

/// rating.batch：批量读取一组文件的评分（仅返回已评分项）。
#[tauri::command]
pub(crate) fn rating_batch(
    repo_id: String,
    file_ids: Vec<String>,
    state: State<AppState>,
) -> ApiResponse<std::collections::HashMap<String, i64>> {
    api_from_hp(with_repo(&state, &repo_id, |db| {
        db.ratings_for_files(&file_ids)
    }))
}
