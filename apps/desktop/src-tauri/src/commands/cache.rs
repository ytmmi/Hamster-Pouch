//! 运行时缓存统计与清理命令桥接（`cache.stats` / `cache.clean`）。

use hp_core::HpError;
use hp_dto::{CacheCleanResponseDto, CacheStatsResponseDto};
use tauri::State;

use crate::AppState;
use crate::commands::shared::{ApiAsync, api_async, api_from_hp};

/// cache.stats：读取各受管缓存分区的文件数、占用字节、上限与 TTL。
#[tauri::command]
pub(crate) async fn cache_stats(state: State<'_, AppState>) -> ApiAsync<CacheStatsResponseDto> {
    let mgr = state.cache_manager.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || Ok(mgr.stats()))
        .await
        .unwrap_or_else(|e| Err(HpError::Io(format!("统计缓存失败: {e}"))));
    api_async(api_from_hp(outcome))
}

/// cache.clean：立即清空指定缓存分区（`"all" | "manga_pages" | "thumbnails" | "player_cache" | "debug_log"`）。
#[tauri::command]
pub(crate) async fn cache_clean(
    partition: String,
    state: State<'_, AppState>,
) -> ApiAsync<CacheCleanResponseDto> {
    let mgr = state.cache_manager.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        mgr.clean(&partition).map_err(HpError::InvalidArgument)
    })
    .await
    .unwrap_or_else(|e| Err(HpError::Io(format!("清理缓存失败: {e}"))));
    api_async(api_from_hp(outcome))
}
