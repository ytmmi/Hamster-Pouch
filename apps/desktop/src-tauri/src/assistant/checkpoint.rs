//! 沙箱检查点与撤销回退引擎：永久保留 Turn 0（初始仓库状态）+ 滚动保留最新 10 回合。

use hp_repo::{
    AlbumMemberSnapshotRow, AlbumSnapshotRow, BlueprintSnapshotRow, FileTagSnapshotRow,
    RatingSnapshotRow, RepoStateData, TagSnapshotRow,
};
use serde::{Deserialize, Serialize};
use tauri::Manager;

use crate::AppState;
use crate::commands::shared::{
    EmitHp, ensure_global, global, global_guard, global_mut, with_repo, with_repo_mut,
};

pub(crate) type LayoutPresetSnapshotRow = (String, String, String, String, String, String);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct RepoStateSnapshot {
    pub(crate) repo_id: String,
    pub(crate) tags: Vec<TagSnapshotRow>,
    pub(crate) file_tags: Vec<FileTagSnapshotRow>,
    pub(crate) ratings: Vec<RatingSnapshotRow>,
    pub(crate) albums: Vec<AlbumSnapshotRow>,
    pub(crate) album_member: Vec<AlbumMemberSnapshotRow>,
    pub(crate) blueprints: Vec<BlueprintSnapshotRow>,
    /// 全局库中与当前仓库及应用预设相关的布局快照
    pub(crate) layout_binding_preset_id: Option<String>,
    pub(crate) layout_default_preset_id: Option<String>,
    pub(crate) layout_presets: Vec<LayoutPresetSnapshotRow>,
    /// 本回合产生的提示性警告（如物理文件移入回收站不可自动还原）
    #[serde(default)]
    pub(crate) irreversible_notes: Vec<String>,
}

pub(crate) fn capture_repo_snapshot(
    app: &tauri::AppHandle,
    repo_id: &str,
    irreversible_notes: Vec<String>,
) -> Result<RepoStateSnapshot, String> {
    let state = app.state::<AppState>();
    let repo_data = with_repo(&state, repo_id, |repo: &hp_repo::RepoDb| {
        repo.capture_ai_checkpoint_data()
    })
    .map_err(|e| e.to_string())?;

    ensure_global(&state).map_err(|e| e.to_string())?;
    let guard = global_guard(&state).map_err(|e| e.to_string())?;
    let g = global(&guard).map_err(|e| e.to_string())?;
    let layout_presets = g
        .list_layout_presets()
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|p| {
            let layers_json = serde_json::to_string(&p.layers).unwrap_or_else(|_| "{}".into());
            let bp_json = serde_json::to_string(&p.blueprint_ids).unwrap_or_else(|_| "[]".into());
            (p.id, p.name, layers_json, bp_json, p.origin, p.updated_at)
        })
        .collect();
    let layout_binding_preset_id = g.layout_binding_name(repo_id).map_err(|e| e.to_string())?;
    let layout_default_preset_id = g.default_layout_id().map_err(|e| e.to_string())?;

    Ok(RepoStateSnapshot {
        repo_id: repo_id.to_string(),
        tags: repo_data.tags,
        file_tags: repo_data.file_tags,
        ratings: repo_data.ratings,
        albums: repo_data.albums,
        album_member: repo_data.album_member,
        blueprints: repo_data.blueprints,
        layout_binding_preset_id,
        layout_default_preset_id,
        layout_presets,
        irreversible_notes,
    })
}

pub(crate) fn restore_repo_snapshot(
    app: &tauri::AppHandle,
    snapshot: &RepoStateSnapshot,
) -> Result<(), String> {
    let state = app.state::<AppState>();

    let repo_data = RepoStateData {
        tags: snapshot.tags.clone(),
        file_tags: snapshot.file_tags.clone(),
        ratings: snapshot.ratings.clone(),
        albums: snapshot.albums.clone(),
        album_member: snapshot.album_member.clone(),
        blueprints: snapshot.blueprints.clone(),
    };
    with_repo_mut(&state, &snapshot.repo_id, |repo: &mut hp_repo::RepoDb| {
        repo.restore_ai_checkpoint_data(&repo_data)
    })
    .map_err(|e| e.to_string())?;

    ensure_global(&state).map_err(|e| e.to_string())?;
    let mut guard = global_guard(&state).map_err(|e| e.to_string())?;
    let g = global_mut(&mut guard).map_err(|e| e.to_string())?;
    for (_id, name, layers_json, bp_json, _origin, _updated_at) in &snapshot.layout_presets {
        let bp_ids: Vec<String> = serde_json::from_str(bp_json).unwrap_or_default();
        if let Ok(layers) =
            serde_json::from_str::<serde_json::Map<String, serde_json::Value>>(layers_json)
        {
            for (layer_key, layout_val) in layers {
                let l_str = serde_json::to_string(&layout_val).unwrap_or_else(|_| "{}".into());
                let _ = g.save_layout_layer(name, &l_str, &layer_key);
            }
        }
        let _ = g.set_layout_blueprints(name, &bp_ids);
    }
    if let Some(ref default_id) = snapshot.layout_default_preset_id {
        let _ = g.set_setting("layout.default", default_id);
    }
    if let Some(ref bound_name) = snapshot.layout_binding_preset_id {
        let _ = g.bind_layout_repo(&snapshot.repo_id, Some(bound_name));
    } else {
        let _ = g.bind_layout_repo(&snapshot.repo_id, None);
    }

    app.emit_hp(
        "blueprint.changed",
        serde_json::json!({ "source": "ai_rollback" }),
    );
    app.emit_hp(
        "layout.changed",
        serde_json::json!({ "source": "ai_rollback" }),
    );
    app.emit_hp(
        "repo.changed",
        serde_json::json!({ "source": "ai_rollback" }),
    );
    Ok(())
}
