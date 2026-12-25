//! AI 助手命令桥接（assistant.*）：供应商加密配置、会话管理、流式对话、沙箱审批与回合回退。

use serde::Serialize;
use tauri::State;

use crate::AppState;
use crate::assistant::dpapi::{decrypt_secret, encrypt_secret};
use crate::assistant::llm_client::{
    ProviderEndpoint, ProviderProtocol, fetch_models, test_connection,
};
use crate::assistant::{
    ApprovalDecision, ProviderConfigPayload, rollback_to_checkpoint, spawn_turn,
};
use crate::commands::shared::{
    ApiError, ApiResponse, EmitHp, api_err, api_from_hp, api_ok, current_repo_id, diag_log,
    ensure_global, global, global_guard, global_mut,
};

fn err<T>(code: &str, msg: impl Into<String>) -> ApiResponse<T> {
    api_err(ApiError::new(code, msg))
}

#[derive(Serialize)]
pub(crate) struct AssistantProviderItem {
    id: String,
    name: String,
    protocol: String,
    base_url: String,
    model: String,
    summary_model: Option<String>,
    is_default: bool,
    has_key: bool,
    key_hint: String,
    created_at: String,
}

#[derive(Serialize)]
pub(crate) struct AssistantTestResult {
    ok: bool,
    latency_ms: u64,
    reply_preview: String,
}

#[derive(Serialize)]
pub(crate) struct AssistantSessionItem {
    id: String,
    repo_id: String,
    title: String,
    anchor_json: String,
    lumisona_tree_json: String,
    active_provider_id: Option<String>,
    created_at: String,
    updated_at: String,
}

#[derive(Serialize)]
pub(crate) struct AssistantMessageItem {
    id: String,
    seq: i64,
    turn_index: i64,
    role: String,
    content: String,
    tool_calls_json: Option<String>,
    tool_call_id: Option<String>,
    tool_name: Option<String>,
    token_estimate: i64,
    is_masked: bool,
    masked_summary: Option<String>,
    is_compacted: bool,
    created_at: String,
}

#[derive(Serialize)]
pub(crate) struct AssistantCheckpointItem {
    id: String,
    turn_index: i64,
    is_initial: bool,
    label: String,
    irreversible_notes: Vec<String>,
    created_at: String,
}

#[derive(Serialize)]
pub(crate) struct AssistantSessionDetail {
    session: AssistantSessionItem,
    messages: Vec<AssistantMessageItem>,
    checkpoints: Vec<AssistantCheckpointItem>,
}

fn mask_key(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() <= 8 {
        return "****".to_string();
    }
    format!("{}****{}", &trimmed[..4], &trimmed[trimmed.len() - 4..])
}

#[tauri::command]
pub(crate) fn assistant_provider_list(
    state: State<AppState>,
) -> ApiResponse<Vec<AssistantProviderItem>> {
    let outcome = (|| -> hp_core::HpResult<Vec<AssistantProviderItem>> {
        ensure_global(&state)?;
        let guard = global_guard(&state)?;
        let g = global(&guard)?;
        let rows = g.list_ai_provider_configs()?;
        let mut out = Vec::new();
        for c in rows {
            let Ok(payload) = serde_json::from_str::<ProviderConfigPayload>(&c.config_json) else {
                continue;
            };
            let secret = g.get_ai_provider_secret(c.id.as_str())?;
            let (has_key, key_hint) = match secret {
                Some(enc) if !enc.is_empty() => {
                    let hint = decrypt_secret(&enc)
                        .map(|p| mask_key(&p))
                        .unwrap_or_else(|_| "****".to_string());
                    (true, hint)
                }
                _ => (false, String::new()),
            };
            out.push(AssistantProviderItem {
                id: c.id.as_str().to_string(),
                name: payload.name,
                protocol: payload.protocol,
                base_url: payload.base_url,
                model: payload.model,
                summary_model: payload.summary_model,
                is_default: payload.is_default,
                has_key,
                key_hint,
                created_at: c.created_at,
            });
        }
        Ok(out)
    })();
    api_from_hp(outcome)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) fn assistant_provider_save(
    id: Option<String>,
    name: String,
    protocol: String,
    base_url: String,
    model: String,
    summary_model: Option<String>,
    api_key: Option<String>,
    is_default: bool,
    app: tauri::AppHandle,
    state: State<AppState>,
) -> ApiResponse<String> {
    if let Err(e) = ProviderProtocol::parse(&protocol) {
        return err("validation", e);
    }
    if base_url.trim().is_empty() || model.trim().is_empty() || name.trim().is_empty() {
        return err("validation", "名称、base_url 与模型名不能为空");
    }
    let payload = ProviderConfigPayload {
        name: name.trim().to_string(),
        protocol: protocol.trim().to_ascii_lowercase(),
        base_url: base_url.trim().to_string(),
        model: model.trim().to_string(),
        summary_model: summary_model
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        is_default,
    };
    let config_json = match serde_json::to_string(&payload) {
        Ok(j) => j,
        Err(e) => return err("internal", e.to_string()),
    };

    if let Err(e) = ensure_global(&state) {
        return err("store", e.to_string());
    }
    let mut guard = match global_guard(&state) {
        Ok(g) => g,
        Err(e) => return err("store", e.to_string()),
    };
    let g = match global_mut(&mut guard) {
        Ok(g) => g,
        Err(e) => return err("store", e.to_string()),
    };

    let saved_id = match id.filter(|s| !s.trim().is_empty()) {
        Some(existing_id) => {
            if let Err(e) = g.update_ai_provider_config(
                &existing_id,
                &payload.protocol,
                Some(&payload.model),
                &config_json,
            ) {
                return err("store", e.to_string());
            }
            existing_id
        }
        None => {
            match g.create_ai_provider_config(&payload.protocol, Some(&payload.model), &config_json)
            {
                Ok(c) => c.id.as_str().to_string(),
                Err(e) => return err("store", e.to_string()),
            }
        }
    };

    if let Some(raw_key) = api_key.filter(|k| !k.trim().is_empty()) {
        let enc = match encrypt_secret(raw_key.trim()) {
            Ok(v) => v,
            Err(e) => return err("internal", e),
        };
        if let Err(e) = g.upsert_ai_provider_secret(&saved_id, &enc) {
            return err("store", e.to_string());
        }
    }

    if is_default {
        let _ = g.set_setting("ai.defaultProviderId", &saved_id);
    }
    app.emit_hp("assistant.providersChanged", serde_json::json!({}));
    api_ok(saved_id)
}

#[tauri::command]
pub(crate) fn assistant_provider_remove(
    provider_id: String,
    app: tauri::AppHandle,
    state: State<AppState>,
) -> ApiResponse<()> {
    let outcome = (|| -> hp_core::HpResult<()> {
        ensure_global(&state)?;
        let mut guard = global_guard(&state)?;
        let g = global_mut(&mut guard)?;
        g.remove_ai_provider_config(&provider_id)?;
        Ok(())
    })();
    if outcome.is_ok() {
        app.emit_hp("assistant.providersChanged", serde_json::json!({}));
    }
    api_from_hp(outcome)
}

#[tauri::command]
pub(crate) async fn assistant_provider_test(
    provider_id: Option<String>,
    protocol: Option<String>,
    base_url: Option<String>,
    api_key: Option<String>,
    model: Option<String>,
    app: tauri::AppHandle,
) -> crate::commands::shared::ApiAsync<AssistantTestResult> {
    let endpoint = if let (Some(proto), Some(url), Some(mdl)) = (protocol, base_url, model) {
        let parsed_proto = match ProviderProtocol::parse(&proto) {
            Ok(p) => p,
            Err(e) => return crate::commands::shared::api_async(err("validation", e)),
        };
        let resolved_key = if let Some(k) = api_key.filter(|s| !s.trim().is_empty()) {
            k.trim().to_string()
        } else if let Some(pid) = provider_id.as_deref() {
            match crate::assistant::load_provider_endpoint(&app, Some(pid), false) {
                Ok(ep) => ep.api_key,
                Err(e) => return crate::commands::shared::api_async(err("validation", e)),
            }
        } else {
            return crate::commands::shared::api_async(err("validation", "请填写 API Key"));
        };
        ProviderEndpoint {
            protocol: parsed_proto,
            base_url: url,
            api_key: resolved_key,
            model: mdl,
        }
    } else {
        match crate::assistant::load_provider_endpoint(&app, provider_id.as_deref(), false) {
            Ok(ep) => ep,
            Err(e) => return crate::commands::shared::api_async(err("validation", e)),
        }
    };

    let result = tauri::async_runtime::spawn_blocking(move || test_connection(&endpoint))
        .await
        .map_err(|e| format!("测试连接线程异常: {e}"))
        .and_then(|r| r);
    crate::commands::shared::api_async(match result {
        Ok((latency_ms, reply_preview)) => api_ok(AssistantTestResult {
            ok: true,
            latency_ms,
            reply_preview,
        }),
        Err(e) => {
            diag_log(&format!("[assistant] test 失败: {e}"));
            err("io", e)
        }
    })
}

#[tauri::command]
pub(crate) async fn assistant_provider_models(
    provider_id: Option<String>,
    protocol: String,
    base_url: String,
    api_key: Option<String>,
    app: tauri::AppHandle,
) -> crate::commands::shared::ApiAsync<Vec<String>> {
    let parsed_proto = match ProviderProtocol::parse(&protocol) {
        Ok(p) => p,
        Err(e) => return crate::commands::shared::api_async(err("validation", e)),
    };
    if base_url.trim().is_empty() {
        return crate::commands::shared::api_async(err("validation", "请先填写 Base URL"));
    }
    let resolved_key = if let Some(k) = api_key.filter(|s| !s.trim().is_empty()) {
        k.trim().to_string()
    } else if let Some(pid) = provider_id.as_deref() {
        match crate::assistant::load_provider_endpoint(&app, Some(pid), false) {
            Ok(ep) => ep.api_key,
            Err(e) => return crate::commands::shared::api_async(err("validation", e)),
        }
    } else {
        return crate::commands::shared::api_async(err("validation", "请先填写 API Key"));
    };

    let result = tauri::async_runtime::spawn_blocking(move || {
        fetch_models(parsed_proto, &base_url, &resolved_key)
    })
    .await
    .map_err(|e| format!("获取模型线程异常: {e}"))
    .and_then(|r| r);
    crate::commands::shared::api_async(match result {
        Ok(models) => api_ok(models),
        Err(e) => {
            diag_log(&format!("[assistant] fetch_models 失败: {e}"));
            err("io", e)
        }
    })
}

#[tauri::command]
pub(crate) fn assistant_session_list(
    state: State<AppState>,
) -> ApiResponse<Vec<AssistantSessionItem>> {
    let Some(repo_id) = current_repo_id(&state) else {
        return api_ok(Vec::new());
    };
    let outcome = (|| -> hp_core::HpResult<Vec<AssistantSessionItem>> {
        ensure_global(&state)?;
        let guard = global_guard(&state)?;
        let g = global(&guard)?;
        let rows = g.list_ai_sessions(&repo_id)?;
        Ok(rows
            .into_iter()
            .map(|r| AssistantSessionItem {
                id: r.id,
                repo_id: r.repo_id,
                title: r.title,
                anchor_json: r.anchor_json,
                lumisona_tree_json: r.lumisona_tree_json,
                active_provider_id: r.active_provider_id,
                created_at: r.created_at,
                updated_at: r.updated_at,
            })
            .collect())
    })();
    api_from_hp(outcome)
}

#[tauri::command]
pub(crate) fn assistant_session_create(
    title: Option<String>,
    provider_id: Option<String>,
    state: State<AppState>,
) -> ApiResponse<AssistantSessionItem> {
    let Some(repo_id) = current_repo_id(&state) else {
        return err("validation", "请先打开一个仓库");
    };
    let title = title
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "新对话".to_string());
    let outcome = (|| -> hp_core::HpResult<AssistantSessionItem> {
        ensure_global(&state)?;
        let mut guard = global_guard(&state)?;
        let g = global_mut(&mut guard)?;
        let r = g.create_ai_session(&repo_id, &title, provider_id.as_deref())?;
        Ok(AssistantSessionItem {
            id: r.id,
            repo_id: r.repo_id,
            title: r.title,
            anchor_json: r.anchor_json,
            lumisona_tree_json: r.lumisona_tree_json,
            active_provider_id: r.active_provider_id,
            created_at: r.created_at,
            updated_at: r.updated_at,
        })
    })();
    api_from_hp(outcome)
}

#[tauri::command]
pub(crate) fn assistant_session_delete(
    session_id: String,
    state: State<AppState>,
) -> ApiResponse<()> {
    let outcome = (|| -> hp_core::HpResult<()> {
        ensure_global(&state)?;
        let mut guard = global_guard(&state)?;
        let g = global_mut(&mut guard)?;
        g.delete_ai_session(&session_id)
    })();
    api_from_hp(outcome)
}

#[tauri::command]
pub(crate) fn assistant_message_list(
    session_id: String,
    state: State<AppState>,
) -> ApiResponse<AssistantSessionDetail> {
    let outcome = (|| -> hp_core::HpResult<AssistantSessionDetail> {
        ensure_global(&state)?;
        let guard = global_guard(&state)?;
        let g = global(&guard)?;
        let s = g
            .get_ai_session(&session_id)?
            .ok_or_else(|| hp_core::HpError::NotFound("会话不存在".to_string()))?;
        let msgs = g.list_ai_messages(&session_id)?;
        let cps = g.list_ai_checkpoints(&session_id)?;
        Ok(AssistantSessionDetail {
            session: AssistantSessionItem {
                id: s.id,
                repo_id: s.repo_id,
                title: s.title,
                anchor_json: s.anchor_json,
                lumisona_tree_json: s.lumisona_tree_json,
                active_provider_id: s.active_provider_id,
                created_at: s.created_at,
                updated_at: s.updated_at,
            },
            messages: msgs
                .into_iter()
                .map(|m| AssistantMessageItem {
                    id: m.id,
                    seq: m.seq,
                    turn_index: m.turn_index,
                    role: m.role,
                    content: m.content,
                    tool_calls_json: m.tool_calls_json,
                    tool_call_id: m.tool_call_id,
                    tool_name: m.tool_name,
                    token_estimate: m.token_estimate,
                    is_masked: m.is_masked,
                    masked_summary: m.masked_summary,
                    is_compacted: m.is_compacted,
                    created_at: m.created_at,
                })
                .collect(),
            checkpoints: cps
                .into_iter()
                .map(|c| {
                    let notes = serde_json::from_str::<
                        crate::assistant::checkpoint::RepoStateSnapshot,
                    >(&c.snapshot_json)
                    .map(|sn| sn.irreversible_notes)
                    .unwrap_or_default();
                    AssistantCheckpointItem {
                        id: c.id,
                        turn_index: c.turn_index,
                        is_initial: c.is_initial,
                        label: c.label,
                        irreversible_notes: notes,
                        created_at: c.created_at,
                    }
                })
                .collect(),
        })
    })();
    api_from_hp(outcome)
}

#[tauri::command]
pub(crate) fn assistant_send(
    session_id: String,
    message: String,
    provider_id: Option<String>,
    app: tauri::AppHandle,
) -> ApiResponse<i64> {
    if message.trim().is_empty() {
        return err("validation", "消息内容不能为空");
    }
    match spawn_turn(app, session_id, message, provider_id) {
        Ok(turn) => api_ok(turn),
        Err(e) => {
            diag_log(&format!("[assistant] send 失败: {e}"));
            err("validation", e)
        }
    }
}

#[tauri::command]
pub(crate) fn assistant_cancel(session_id: String, state: State<AppState>) -> ApiResponse<()> {
    state.assistant.cancel_session(&session_id);
    api_ok(())
}

#[tauri::command]
pub(crate) fn assistant_approve(
    approval_id: String,
    decision: String,
    state: State<AppState>,
) -> ApiResponse<()> {
    let parsed = match decision.as_str() {
        "approve_once" => ApprovalDecision::ApproveOnce,
        "approve_session_safe" => ApprovalDecision::ApproveSessionSafe,
        _ => ApprovalDecision::Reject,
    };
    match state.assistant.resolve_approval(&approval_id, parsed) {
        Ok(()) => api_ok(()),
        Err(e) => err("validation", e),
    }
}

#[tauri::command]
pub(crate) fn assistant_rollback(
    session_id: String,
    checkpoint_id: String,
    app: tauri::AppHandle,
) -> ApiResponse<Vec<String>> {
    match rollback_to_checkpoint(&app, &session_id, &checkpoint_id) {
        Ok(notes) => api_ok(notes),
        Err(e) => err("store", e),
    }
}
