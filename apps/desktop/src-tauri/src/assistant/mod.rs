//! AI 助手运行时核心：流式对话、工具调度、沙箱审批阻塞、上下文压缩与回合检查点。

pub(crate) mod blueprint_guide;
pub(crate) mod checkpoint;
pub(crate) mod compression;
pub(crate) mod dpapi;
pub(crate) mod llm_client;
pub(crate) mod tools;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};

use hp_global::NewAiMessage;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::Manager;

use crate::AppState;
use crate::commands::shared::{
    EmitHp, current_repo_id, ensure_global, global, global_guard, global_mut,
};

use self::checkpoint::{capture_repo_snapshot, restore_repo_snapshot};
use self::compression::{
    CompressionStrategy, StateAnchor, build_prompt_messages, compute_observation_masks,
    estimate_tokens, run_anchored_compaction, run_lumisona_compaction,
};
use self::llm_client::{ProviderEndpoint, ProviderProtocol, chat_stream};
use self::tools::{
    PermissionLevel, PermissionMode, all_tool_specs, build_sandbox_preview, execute_tool,
    permission_level_of,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ApprovalDecision {
    ApproveOnce,
    ApproveSessionSafe,
    Reject,
}

struct PendingApproval {
    decision: Option<ApprovalDecision>,
}

type ApprovalWaiter = Arc<(Mutex<PendingApproval>, Condvar)>;

pub(crate) struct AssistantRuntime {
    cancel_flags: Mutex<HashMap<String, Arc<AtomicBool>>>,
    approvals: Mutex<HashMap<String, ApprovalWaiter>>,
    session_auto_safe: Mutex<HashSet<String>>,
}

impl AssistantRuntime {
    pub(crate) fn new() -> Self {
        Self {
            cancel_flags: Mutex::new(HashMap::new()),
            approvals: Mutex::new(HashMap::new()),
            session_auto_safe: Mutex::new(HashSet::new()),
        }
    }

    pub(crate) fn cancel_session(&self, session_id: &str) {
        if let Ok(map) = self.cancel_flags.lock()
            && let Some(flag) = map.get(session_id)
        {
            flag.store(true, Ordering::Relaxed);
        }
        // 同时唤醒可能阻塞在审批上的请求
        self.reject_all_for_session();
    }

    fn reject_all_for_session(&self) {
        if let Ok(map) = self.approvals.lock() {
            for entry in map.values() {
                let (lock, cvar) = &**entry;
                if let Ok(mut pending) = lock.lock()
                    && pending.decision.is_none()
                {
                    pending.decision = Some(ApprovalDecision::Reject);
                    cvar.notify_all();
                }
            }
        }
    }

    pub(crate) fn resolve_approval(
        &self,
        approval_id: &str,
        decision: ApprovalDecision,
    ) -> Result<(), String> {
        let entry = {
            let map = self.approvals.lock().map_err(|e| e.to_string())?;
            map.get(approval_id).cloned()
        };
        let Some(entry) = entry else {
            return Err("审批请求不存在或已过期".to_string());
        };
        let (lock, cvar) = &*entry;
        let mut guard = lock.lock().map_err(|e| e.to_string())?;
        guard.decision = Some(decision);
        cvar.notify_all();
        Ok(())
    }

    fn wait_for_approval(
        &self,
        app: &tauri::AppHandle,
        session_id: &str,
        tool_name: &str,
        level: PermissionLevel,
        preview: &str,
        cancel: &Arc<AtomicBool>,
    ) -> Result<ApprovalDecision, String> {
        let approval_id = format!("appr_{}", uuid::Uuid::new_v4());
        let pair = Arc::new((
            Mutex::new(PendingApproval { decision: None }),
            Condvar::new(),
        ));
        {
            let mut map = self.approvals.lock().map_err(|e| e.to_string())?;
            map.insert(approval_id.clone(), pair.clone());
        }

        app.emit_hp(
            "assistant.approvalRequired",
            json!({
                "session_id": session_id,
                "approval_id": approval_id,
                "tool_name": tool_name,
                "level": level,
                "preview": preview,
            }),
        );

        let (lock, cvar) = &*pair;
        let mut guard = lock.lock().map_err(|e| e.to_string())?;
        while guard.decision.is_none() {
            if cancel.load(Ordering::Relaxed) {
                return Ok(ApprovalDecision::Reject);
            }
            let (g, _) = cvar
                .wait_timeout(guard, std::time::Duration::from_millis(300))
                .map_err(|e| e.to_string())?;
            guard = g;
        }
        let decision = guard.decision.unwrap_or(ApprovalDecision::Reject);
        if let Ok(mut map) = self.approvals.lock() {
            map.remove(&approval_id);
        }
        Ok(decision)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct ProviderConfigPayload {
    pub(crate) name: String,
    pub(crate) protocol: String,
    pub(crate) base_url: String,
    pub(crate) model: String,
    pub(crate) summary_model: Option<String>,
    pub(crate) is_default: bool,
}

pub(crate) fn load_provider_endpoint(
    app: &tauri::AppHandle,
    provider_id: Option<&str>,
    use_summary_model: bool,
) -> Result<ProviderEndpoint, String> {
    let state = app.state::<AppState>();
    ensure_global(&state).map_err(|e| e.to_string())?;
    let guard = global_guard(&state).map_err(|e| e.to_string())?;
    let g = global(&guard).map_err(|e| e.to_string())?;
    let configs = g.list_ai_provider_configs().map_err(|e| e.to_string())?;
    if configs.is_empty() {
        return Err("尚未配置 AI 供应商，请先在「设置 → AI」中添加供应商。".to_string());
    }

    let picked = if let Some(pid) = provider_id {
        configs.iter().find(|c| c.id.as_str() == pid).cloned()
    } else {
        let default_id = g.get_setting("ai.defaultProviderId").ok().flatten();
        default_id
            .and_then(|did| configs.iter().find(|c| c.id.as_str() == did).cloned())
            .or_else(|| {
                configs
                    .iter()
                    .find(|c| {
                        serde_json::from_str::<ProviderConfigPayload>(&c.config_json)
                            .map(|p| p.is_default)
                            .unwrap_or(false)
                    })
                    .cloned()
            })
            .or_else(|| configs.first().cloned())
    }
    .ok_or_else(|| "找不到指定的 AI 供应商配置".to_string())?;

    let payload: ProviderConfigPayload = serde_json::from_str(&picked.config_json)
        .map_err(|e| format!("供应商配置 JSON 无效: {e}"))?;
    let enc_key = g
        .get_ai_provider_secret(picked.id.as_str())
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "该供应商尚未保存 API Key".to_string())?;
    let api_key = dpapi::decrypt_secret(&enc_key)?;
    if api_key.trim().is_empty() {
        return Err("API Key 为空".to_string());
    }
    let protocol = ProviderProtocol::parse(&payload.protocol)?;
    let model = if use_summary_model {
        payload
            .summary_model
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(payload.model)
    } else {
        payload.model
    };
    Ok(ProviderEndpoint {
        protocol,
        base_url: payload.base_url,
        api_key,
        model,
    })
}

fn read_ai_settings(app: &tauri::AppHandle) -> (CompressionStrategy, i64, usize, PermissionMode) {
    let state = app.state::<AppState>();
    let read = |k: &str| -> Option<String> {
        ensure_global(&state).ok()?;
        let guard = global_guard(&state).ok()?;
        let g = global(&guard).ok()?;
        g.get_setting(k).ok().flatten()
    };
    let strategy = CompressionStrategy::parse(
        read("ai.compressionStrategy")
            .as_deref()
            .unwrap_or("hybrid"),
    );
    let trigger = read("ai.compressionTriggerTokens")
        .and_then(|v| v.trim().parse::<i64>().ok())
        .filter(|&n| n >= 2048)
        .unwrap_or(8192);
    let undo_limit = read("ai.undoTurnLimit")
        .and_then(|v| v.trim().parse::<usize>().ok())
        .filter(|&n| n >= 1)
        .unwrap_or(10);
    let perm_mode = PermissionMode::parse(
        read("ai.permissionMode")
            .as_deref()
            .unwrap_or("confirm_writes"),
    );
    (strategy, trigger, undo_limit, perm_mode)
}

pub(crate) fn spawn_turn(
    app: tauri::AppHandle,
    session_id: String,
    user_text: String,
    provider_id: Option<String>,
) -> Result<i64, String> {
    let state = app.state::<AppState>();
    let repo_id = current_repo_id(&state).ok_or_else(|| "请先打开一个仓库".to_string())?;

    ensure_global(&state).map_err(|e| e.to_string())?;
    let turn_index = {
        let mut guard = global_guard(&state).map_err(|e| e.to_string())?;
        let g = global_mut(&mut guard).map_err(|e| e.to_string())?;
        let session = g
            .get_ai_session(&session_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "会话不存在".to_string())?;
        if session.repo_id != repo_id {
            return Err("会话不属于当前仓库".to_string());
        }
        let msgs = g.list_ai_messages(&session_id).map_err(|e| e.to_string())?;
        let next_turn = msgs.iter().map(|m| m.turn_index).max().unwrap_or(0) + 1;

        // 首次写入前确保 Turn 0 初始仓库状态检查点存在
        let checkpoints = g
            .list_ai_checkpoints(&session_id)
            .map_err(|e| e.to_string())?;
        if !checkpoints.iter().any(|c| c.is_initial) {
            drop(guard);
            let snap = capture_repo_snapshot(&app, &repo_id, Vec::new())?;
            let snap_json = serde_json::to_string(&snap).map_err(|e| e.to_string())?;
            let mut guard2 = global_guard(&state).map_err(|e| e.to_string())?;
            let g2 = global_mut(&mut guard2).map_err(|e| e.to_string())?;
            let _ = g2.save_ai_checkpoint(
                &session_id,
                &repo_id,
                0,
                true,
                "初始仓库状态",
                &snap_json,
                10,
            );
            let _ = g2.append_ai_message(NewAiMessage {
                session_id: &session_id,
                turn_index: next_turn,
                role: "user",
                content: &user_text,
                tool_calls_json: None,
                tool_call_id: None,
                tool_name: None,
                token_estimate: estimate_tokens(&user_text),
                json_shell: None,
            });
        } else {
            g.append_ai_message(NewAiMessage {
                session_id: &session_id,
                turn_index: next_turn,
                role: "user",
                content: &user_text,
                tool_calls_json: None,
                tool_call_id: None,
                tool_name: None,
                token_estimate: estimate_tokens(&user_text),
                json_shell: None,
            })
            .map_err(|e| e.to_string())?;
        }
        next_turn
    };

    let cancel = Arc::new(AtomicBool::new(false));
    if let Ok(mut map) = state.assistant.cancel_flags.lock() {
        map.insert(session_id.clone(), cancel.clone());
    }

    std::thread::spawn(move || {
        let res = run_turn_loop(
            &app,
            &session_id,
            &repo_id,
            turn_index,
            provider_id.as_deref(),
            &cancel,
        );
        if let Err(err) = res {
            app.emit_hp(
                "assistant.error",
                json!({ "session_id": session_id, "error": err }),
            );
        }
        let st = app.state::<AppState>();
        if let Ok(mut map) = st.assistant.cancel_flags.lock() {
            map.remove(&session_id);
        }
    });

    Ok(turn_index)
}

fn run_turn_loop(
    app: &tauri::AppHandle,
    session_id: &str,
    repo_id: &str,
    turn_index: i64,
    provider_id: Option<&str>,
    cancel: &Arc<AtomicBool>,
) -> Result<(), String> {
    let state = app.state::<AppState>();
    let chat_ep = load_provider_endpoint(app, provider_id, false)?;
    let sum_ep = load_provider_endpoint(app, provider_id, true).unwrap_or_else(|_| chat_ep.clone());
    let (strategy, trigger_tokens, undo_limit, perm_mode) = read_ai_settings(app);
    let tools = all_tool_specs();
    let system_prompt = format!(
        "你是「仓鼠颊（Hamster Pouch）」的 AI 助手，负责当前仓库（repo_id={repo_id}）的素材整理、布局预设管理与蓝图管理。\n\
         规则：\n\
         1. 修改蓝图前必须先调用 blueprint_validate 校验，若有 errors 必须修正后才可保存。\n\
         2. 仅使用工具返回的真实 ID 与路径，严禁臆造。\n\
         3. 回答简洁清晰，使用用户当前语言。\n\
         {}",
        self::blueprint_guide::BLUEPRINT_LINKAGE_GUIDE
    );

    let mut had_writes = false;
    let mut irreversible_notes: Vec<String> = Vec::new();

    for _step in 0..12 {
        if cancel.load(Ordering::Relaxed) {
            break;
        }

        // 1. 加载会话与消息 + 第一层 Observation Masking + 第二层压缩检查
        let (prompt_msgs, total_tokens) = {
            let mut guard = global_guard(&state).map_err(|e| e.to_string())?;
            let g = global_mut(&mut guard).map_err(|e| e.to_string())?;
            let session = g
                .get_ai_session(session_id)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| "会话不存在".to_string())?;
            let mut msgs = g.list_ai_messages(session_id).map_err(|e| e.to_string())?;

            // 第一层：Observation Masking（保留最近 4 轮）
            let masks = compute_observation_masks(&msgs, turn_index, 4);
            if !masks.is_empty() {
                let refs: Vec<(&str, &str)> = masks
                    .iter()
                    .map(|(id, s)| (id.as_str(), s.as_str()))
                    .collect();
                g.mark_ai_messages_masked(&refs)
                    .map_err(|e| e.to_string())?;
                msgs = g.list_ai_messages(session_id).map_err(|e| e.to_string())?;
            }

            let mut anchor: StateAnchor =
                serde_json::from_str(&session.anchor_json).unwrap_or_default();
            let mut lumisona_nodes: Vec<String> =
                serde_json::from_str(&session.lumisona_tree_json).unwrap_or_default();

            let (built, est_tokens) =
                build_prompt_messages(&system_prompt, &anchor, &lumisona_nodes, &msgs);

            if est_tokens >= trigger_tokens && strategy != CompressionStrategy::ObservationMasking {
                let active: Vec<_> = msgs.iter().filter(|m| !m.is_compacted).cloned().collect();
                drop(guard);
                let compacted_ids = match strategy {
                    CompressionStrategy::Hybrid => {
                        let (next_anchor, ids) =
                            run_anchored_compaction(&sum_ep, &anchor, &active, 2048)?;
                        anchor = next_anchor;
                        ids
                    }
                    CompressionStrategy::Lumisona => {
                        let (next_nodes, ids) =
                            run_lumisona_compaction(&sum_ep, &lumisona_nodes, &active, 1024, 7168)?;
                        lumisona_nodes = next_nodes;
                        ids
                    }
                    CompressionStrategy::ObservationMasking => Vec::new(),
                };
                if !compacted_ids.is_empty() {
                    let mut guard2 = global_guard(&state).map_err(|e| e.to_string())?;
                    let g2 = global_mut(&mut guard2).map_err(|e| e.to_string())?;
                    let id_refs: Vec<&str> = compacted_ids.iter().map(|s| s.as_str()).collect();
                    g2.mark_ai_messages_compacted(&id_refs)
                        .map_err(|e| e.to_string())?;
                    let a_json = serde_json::to_string(&anchor).unwrap_or_else(|_| "{}".into());
                    let l_json =
                        serde_json::to_string(&lumisona_nodes).unwrap_or_else(|_| "[]".into());
                    g2.update_ai_session_state(
                        session_id,
                        None,
                        Some(&a_json),
                        Some(&l_json),
                        None,
                    )
                    .map_err(|e| e.to_string())?;
                    let msgs2 = g2.list_ai_messages(session_id).map_err(|e| e.to_string())?;
                    let (rebuilt, new_est) =
                        build_prompt_messages(&system_prompt, &anchor, &lumisona_nodes, &msgs2);
                    app.emit_hp(
                        "assistant.compressed",
                        json!({
                            "session_id": session_id,
                            "before_tokens": est_tokens,
                            "after_tokens": new_est,
                            "strategy": strategy,
                        }),
                    );
                    (rebuilt, new_est)
                } else {
                    (built, est_tokens)
                }
            } else {
                (built, est_tokens)
            }
        };

        app.emit_hp(
            "assistant.contextStats",
            json!({
                "session_id": session_id,
                "tokens": total_tokens,
                "trigger_tokens": trigger_tokens,
            }),
        );

        // 2. 流式调用 LLM
        let resp = chat_stream(&chat_ep, &prompt_msgs, &tools, Some(cancel), |delta| {
            app.emit_hp(
                "assistant.delta",
                json!({ "session_id": session_id, "turn_index": turn_index, "delta": delta }),
            );
        })?;

        let tc_json = if resp.tool_calls.is_empty() {
            None
        } else {
            serde_json::to_string(&resp.tool_calls).ok()
        };

        {
            let mut guard = global_guard(&state).map_err(|e| e.to_string())?;
            let g = global_mut(&mut guard).map_err(|e| e.to_string())?;
            g.append_ai_message(NewAiMessage {
                session_id,
                turn_index,
                role: "assistant",
                content: &resp.content,
                tool_calls_json: tc_json.as_deref(),
                tool_call_id: None,
                tool_name: None,
                token_estimate: estimate_tokens(&resp.content),
                json_shell: None,
            })
            .map_err(|e| e.to_string())?;
        }

        if resp.tool_calls.is_empty() {
            break;
        }

        // 3. 沙箱权限检查与工具执行
        for tc in &resp.tool_calls {
            let level = permission_level_of(&tc.name);
            let allowed = match level {
                PermissionLevel::ReadOnly => true,
                PermissionLevel::SafeWrite => match perm_mode {
                    PermissionMode::ReadonlyOnly => false,
                    PermissionMode::AutoAllowSafe => true,
                    PermissionMode::ConfirmWrites => {
                        let auto_ok = state
                            .assistant
                            .session_auto_safe
                            .lock()
                            .map(|s| s.contains(session_id))
                            .unwrap_or(false);
                        if auto_ok {
                            true
                        } else {
                            let preview = build_sandbox_preview(&tc.name, &tc.arguments);
                            let decision = state.assistant.wait_for_approval(
                                app, session_id, &tc.name, level, &preview, cancel,
                            )?;
                            match decision {
                                ApprovalDecision::ApproveOnce => true,
                                ApprovalDecision::ApproveSessionSafe => {
                                    if let Ok(mut s) = state.assistant.session_auto_safe.lock() {
                                        s.insert(session_id.to_string());
                                    }
                                    true
                                }
                                ApprovalDecision::Reject => false,
                            }
                        }
                    }
                },
                PermissionLevel::Destructive => {
                    if perm_mode == PermissionMode::ReadonlyOnly {
                        false
                    } else {
                        let preview = build_sandbox_preview(&tc.name, &tc.arguments);
                        let decision = state.assistant.wait_for_approval(
                            app, session_id, &tc.name, level, &preview, cancel,
                        )?;
                        matches!(
                            decision,
                            ApprovalDecision::ApproveOnce | ApprovalDecision::ApproveSessionSafe
                        )
                    }
                }
            };

            let tool_output = if !allowed {
                "用户或沙箱策略拒绝执行此写操作。".to_string()
            } else {
                match execute_tool(app, &tc.name, &tc.arguments) {
                    Ok(ok_str) => {
                        if level != PermissionLevel::ReadOnly {
                            had_writes = true;
                            if tc.name == "file_trash" {
                                irreversible_notes.push(
                                    "包含文件移入回收站操作（回退无法自动从系统回收站恢复）"
                                        .to_string(),
                                );
                            }
                        }
                        ok_str
                    }
                    Err(e) => format!("工具执行失败: {e}"),
                }
            };

            app.emit_hp(
                "assistant.toolResult",
                json!({
                    "session_id": session_id,
                    "tool_call_id": tc.id,
                    "tool_name": tc.name,
                    "output": tool_output,
                }),
            );

            let mut guard = global_guard(&state).map_err(|e| e.to_string())?;
            let g = global_mut(&mut guard).map_err(|e| e.to_string())?;
            g.append_ai_message(NewAiMessage {
                session_id,
                turn_index,
                role: "tool",
                content: &tool_output,
                tool_calls_json: None,
                tool_call_id: Some(&tc.id),
                tool_name: Some(&tc.name),
                token_estimate: estimate_tokens(&tool_output),
                json_shell: None,
            })
            .map_err(|e| e.to_string())?;
        }
    }

    // 4. 本回合如有写操作，生成最新滚动回合检查点（最多保留 undo_limit=10 个）
    if had_writes {
        let snap = capture_repo_snapshot(app, repo_id, irreversible_notes)?;
        let snap_json = serde_json::to_string(&snap).map_err(|e| e.to_string())?;
        let mut guard = global_guard(&state).map_err(|e| e.to_string())?;
        let g = global_mut(&mut guard).map_err(|e| e.to_string())?;
        let _ = g.save_ai_checkpoint(
            session_id,
            repo_id,
            turn_index,
            false,
            &format!("回合 {turn_index} 完成后"),
            &snap_json,
            undo_limit,
        );
    }

    app.emit_hp(
        "assistant.done",
        json!({ "session_id": session_id, "turn_index": turn_index }),
    );
    Ok(())
}

pub(crate) fn rollback_to_checkpoint(
    app: &tauri::AppHandle,
    session_id: &str,
    checkpoint_id: &str,
) -> Result<Vec<String>, String> {
    let state = app.state::<AppState>();
    ensure_global(&state).map_err(|e| e.to_string())?;
    let (cp, warnings) = {
        let guard = global_guard(&state).map_err(|e| e.to_string())?;
        let g = global(&guard).map_err(|e| e.to_string())?;
        let cp = g
            .get_ai_checkpoint(checkpoint_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "检查点不存在".to_string())?;
        if cp.session_id != session_id {
            return Err("检查点不属于当前会话".to_string());
        }
        let snap: checkpoint::RepoStateSnapshot = serde_json::from_str(&cp.snapshot_json)
            .map_err(|e| format!("检查点快照解析失败: {e}"))?;
        let notes = snap.irreversible_notes.clone();
        ((cp, snap), notes)
    };

    restore_repo_snapshot(app, &cp.1)?;

    let mut guard = global_guard(&state).map_err(|e| e.to_string())?;
    let g = global_mut(&mut guard).map_err(|e| e.to_string())?;
    g.truncate_ai_messages_after_turn(session_id, cp.0.turn_index)
        .map_err(|e| e.to_string())?;
    g.delete_ai_checkpoints_after_turn(session_id, cp.0.turn_index)
        .map_err(|e| e.to_string())?;

    Ok(warnings)
}
