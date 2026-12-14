//! AI 助手仓储：加密密钥、会话 IR、结构化锚点与回合回退检查点（`0006_ai_assistant.sql`）。

use hp_core::{HpError, HpResult};
use hp_db::{now_iso, store_err, uuid};
use rusqlite::{OptionalExtension, Row, params};

use crate::GlobalDb;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiSessionRow {
    pub id: String,
    pub repo_id: String,
    pub title: String,
    pub anchor_json: String,
    pub lumisona_tree_json: String,
    pub active_provider_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiMessageRow {
    pub id: String,
    pub session_id: String,
    pub seq: i64,
    pub turn_index: i64,
    pub role: String,
    pub content: String,
    pub tool_calls_json: Option<String>,
    pub tool_call_id: Option<String>,
    pub tool_name: Option<String>,
    pub token_estimate: i64,
    pub is_masked: bool,
    pub masked_summary: Option<String>,
    pub is_compacted: bool,
    pub json_shell: Option<String>,
    pub created_at: String,
}

pub struct NewAiMessage<'a> {
    pub session_id: &'a str,
    pub turn_index: i64,
    pub role: &'a str,
    pub content: &'a str,
    pub tool_calls_json: Option<&'a str>,
    pub tool_call_id: Option<&'a str>,
    pub tool_name: Option<&'a str>,
    pub token_estimate: i64,
    pub json_shell: Option<&'a str>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiCheckpointRow {
    pub id: String,
    pub session_id: String,
    pub repo_id: String,
    pub turn_index: i64,
    pub is_initial: bool,
    pub label: String,
    pub snapshot_json: String,
    pub created_at: String,
}

fn map_session(row: &Row<'_>) -> rusqlite::Result<AiSessionRow> {
    Ok(AiSessionRow {
        id: row.get(0)?,
        repo_id: row.get(1)?,
        title: row.get(2)?,
        anchor_json: row.get(3)?,
        lumisona_tree_json: row.get(4)?,
        active_provider_id: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

fn map_message(row: &Row<'_>) -> rusqlite::Result<AiMessageRow> {
    Ok(AiMessageRow {
        id: row.get(0)?,
        session_id: row.get(1)?,
        seq: row.get(2)?,
        turn_index: row.get(3)?,
        role: row.get(4)?,
        content: row.get(5)?,
        tool_calls_json: row.get(6)?,
        tool_call_id: row.get(7)?,
        tool_name: row.get(8)?,
        token_estimate: row.get(9)?,
        is_masked: row.get::<_, i64>(10)? != 0,
        masked_summary: row.get(11)?,
        is_compacted: row.get::<_, i64>(12)? != 0,
        json_shell: row.get(13)?,
        created_at: row.get(14)?,
    })
}

fn map_checkpoint(row: &Row<'_>) -> rusqlite::Result<AiCheckpointRow> {
    Ok(AiCheckpointRow {
        id: row.get(0)?,
        session_id: row.get(1)?,
        repo_id: row.get(2)?,
        turn_index: row.get(3)?,
        is_initial: row.get::<_, i64>(4)? != 0,
        label: row.get(5)?,
        snapshot_json: row.get(6)?,
        created_at: row.get(7)?,
    })
}

impl GlobalDb {
    pub fn upsert_ai_provider_secret(
        &mut self,
        provider_id: &str,
        encrypted_key_b64: &str,
    ) -> HpResult<()> {
        let now = now_iso();
        self.conn()
            .execute(
                "INSERT INTO ai_provider_secrets (provider_id, encrypted_key_b64, updated_at)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(provider_id) DO UPDATE SET
                   encrypted_key_b64 = excluded.encrypted_key_b64,
                   updated_at = excluded.updated_at",
                params![provider_id, encrypted_key_b64, now],
            )
            .map_err(|e| store_err("保存供应商加密密钥", e))?;
        Ok(())
    }

    pub fn get_ai_provider_secret(&self, provider_id: &str) -> HpResult<Option<String>> {
        self.conn()
            .query_row(
                "SELECT encrypted_key_b64 FROM ai_provider_secrets WHERE provider_id = ?1",
                params![provider_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| store_err("读取供应商加密密钥", e))
    }

    pub fn update_ai_provider_config(
        &mut self,
        id: &str,
        provider: &str,
        model: Option<&str>,
        config_json: &str,
    ) -> HpResult<()> {
        let changed = self
            .conn()
            .execute(
                "UPDATE ai_provider_config SET provider = ?2, model = ?3, config_json = ?4 WHERE id = ?1",
                params![id, provider, model, config_json],
            )
            .map_err(|e| store_err("更新 AI 提供方配置", e))?;
        if changed == 0 {
            return Err(HpError::NotFound(format!("AI 提供方配置 {id} 不存在")));
        }
        Ok(())
    }

    pub fn create_ai_session(
        &mut self,
        repo_id: &str,
        title: &str,
        active_provider_id: Option<&str>,
    ) -> HpResult<AiSessionRow> {
        let id = uuid();
        let now = now_iso();
        self.conn()
            .execute(
                "INSERT INTO ai_sessions (id, repo_id, title, anchor_json, lumisona_tree_json, active_provider_id, created_at, updated_at)
                 VALUES (?1, ?2, ?3, '{}', '[]', ?4, ?5, ?5)",
                params![id, repo_id, title, active_provider_id, now],
            )
            .map_err(|e| store_err("创建 AI 会话", e))?;
        Ok(AiSessionRow {
            id,
            repo_id: repo_id.to_string(),
            title: title.to_string(),
            anchor_json: "{}".to_string(),
            lumisona_tree_json: "[]".to_string(),
            active_provider_id: active_provider_id.map(|s| s.to_string()),
            created_at: now.clone(),
            updated_at: now,
        })
    }

    pub fn list_ai_sessions(&self, repo_id: &str) -> HpResult<Vec<AiSessionRow>> {
        let mut stmt = self
            .conn()
            .prepare(
                "SELECT id, repo_id, title, anchor_json, lumisona_tree_json, active_provider_id, created_at, updated_at
                 FROM ai_sessions WHERE repo_id = ?1 ORDER BY updated_at DESC",
            )
            .map_err(|e| store_err("列出 AI 会话", e))?;
        let rows = stmt
            .query_map(params![repo_id], map_session)
            .map_err(|e| store_err("读取 AI 会话", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析 AI 会话", e))?;
        Ok(rows)
    }

    pub fn get_ai_session(&self, session_id: &str) -> HpResult<Option<AiSessionRow>> {
        self.conn()
            .query_row(
                "SELECT id, repo_id, title, anchor_json, lumisona_tree_json, active_provider_id, created_at, updated_at
                 FROM ai_sessions WHERE id = ?1",
                params![session_id],
                map_session,
            )
            .optional()
            .map_err(|e| store_err("查询 AI 会话", e))
    }

    pub fn update_ai_session_state(
        &mut self,
        session_id: &str,
        title: Option<&str>,
        anchor_json: Option<&str>,
        lumisona_tree_json: Option<&str>,
        active_provider_id: Option<Option<&str>>,
    ) -> HpResult<()> {
        let now = now_iso();
        if let Some(t) = title {
            self.conn()
                .execute(
                    "UPDATE ai_sessions SET title = ?2, updated_at = ?3 WHERE id = ?1",
                    params![session_id, t, now],
                )
                .map_err(|e| store_err("更新 AI 会话标题", e))?;
        }
        if let Some(a) = anchor_json {
            self.conn()
                .execute(
                    "UPDATE ai_sessions SET anchor_json = ?2, updated_at = ?3 WHERE id = ?1",
                    params![session_id, a, now],
                )
                .map_err(|e| store_err("更新 AI 状态锚点", e))?;
        }
        if let Some(l) = lumisona_tree_json {
            self.conn()
                .execute(
                    "UPDATE ai_sessions SET lumisona_tree_json = ?2, updated_at = ?3 WHERE id = ?1",
                    params![session_id, l, now],
                )
                .map_err(|e| store_err("更新 Lumisona 摘要树", e))?;
        }
        if let Some(p) = active_provider_id {
            self.conn()
                .execute(
                    "UPDATE ai_sessions SET active_provider_id = ?2, updated_at = ?3 WHERE id = ?1",
                    params![session_id, p, now],
                )
                .map_err(|e| store_err("更新会话供应商", e))?;
        }
        Ok(())
    }

    pub fn delete_ai_session(&mut self, session_id: &str) -> HpResult<()> {
        self.conn()
            .execute("DELETE FROM ai_sessions WHERE id = ?1", params![session_id])
            .map_err(|e| store_err("删除 AI 会话", e))?;
        Ok(())
    }

    pub fn append_ai_message(&mut self, msg: NewAiMessage<'_>) -> HpResult<AiMessageRow> {
        let id = uuid();
        let now = now_iso();
        let seq: i64 = self
            .conn()
            .query_row(
                "SELECT COALESCE(MAX(seq), 0) + 1 FROM ai_messages WHERE session_id = ?1",
                params![msg.session_id],
                |row| row.get(0),
            )
            .map_err(|e| store_err("计算消息序号", e))?;
        self.conn()
            .execute(
                "INSERT INTO ai_messages
                 (id, session_id, seq, turn_index, role, content, tool_calls_json, tool_call_id, tool_name, token_estimate, is_masked, masked_summary, is_compacted, json_shell, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0, NULL, 0, ?11, ?12)",
                params![
                    id,
                    msg.session_id,
                    seq,
                    msg.turn_index,
                    msg.role,
                    msg.content,
                    msg.tool_calls_json,
                    msg.tool_call_id,
                    msg.tool_name,
                    msg.token_estimate,
                    msg.json_shell,
                    now
                ],
            )
            .map_err(|e| store_err("写入 AI 消息", e))?;
        self.conn()
            .execute(
                "UPDATE ai_sessions SET updated_at = ?2 WHERE id = ?1",
                params![msg.session_id, now],
            )
            .map_err(|e| store_err("刷新会话时间", e))?;
        Ok(AiMessageRow {
            id,
            session_id: msg.session_id.to_string(),
            seq,
            turn_index: msg.turn_index,
            role: msg.role.to_string(),
            content: msg.content.to_string(),
            tool_calls_json: msg.tool_calls_json.map(|s| s.to_string()),
            tool_call_id: msg.tool_call_id.map(|s| s.to_string()),
            tool_name: msg.tool_name.map(|s| s.to_string()),
            token_estimate: msg.token_estimate,
            is_masked: false,
            masked_summary: None,
            is_compacted: false,
            json_shell: msg.json_shell.map(|s| s.to_string()),
            created_at: now,
        })
    }

    pub fn list_ai_messages(&self, session_id: &str) -> HpResult<Vec<AiMessageRow>> {
        let mut stmt = self
            .conn()
            .prepare(
                "SELECT id, session_id, seq, turn_index, role, content, tool_calls_json, tool_call_id, tool_name, token_estimate, is_masked, masked_summary, is_compacted, json_shell, created_at
                 FROM ai_messages WHERE session_id = ?1 ORDER BY seq ASC",
            )
            .map_err(|e| store_err("列出 AI 消息", e))?;
        let rows = stmt
            .query_map(params![session_id], map_message)
            .map_err(|e| store_err("读取 AI 消息", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析 AI 消息", e))?;
        Ok(rows)
    }

    pub fn mark_ai_messages_masked(&mut self, items: &[(&str, &str)]) -> HpResult<()> {
        for (id, summary) in items {
            self.conn()
                .execute(
                    "UPDATE ai_messages SET is_masked = 1, masked_summary = ?2 WHERE id = ?1",
                    params![id, summary],
                )
                .map_err(|e| store_err("标记消息已掩码", e))?;
        }
        Ok(())
    }

    pub fn mark_ai_messages_compacted(&mut self, ids: &[&str]) -> HpResult<()> {
        for id in ids {
            self.conn()
                .execute(
                    "UPDATE ai_messages SET is_compacted = 1 WHERE id = ?1",
                    params![id],
                )
                .map_err(|e| store_err("标记消息已压缩", e))?;
        }
        Ok(())
    }

    pub fn truncate_ai_messages_after_turn(
        &mut self,
        session_id: &str,
        turn_index: i64,
    ) -> HpResult<()> {
        self.conn()
            .execute(
                "DELETE FROM ai_messages WHERE session_id = ?1 AND turn_index > ?2",
                params![session_id, turn_index],
            )
            .map_err(|e| store_err("回退裁剪 AI 消息", e))?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn save_ai_checkpoint(
        &mut self,
        session_id: &str,
        repo_id: &str,
        turn_index: i64,
        is_initial: bool,
        label: &str,
        snapshot_json: &str,
        max_rolling_turns: usize,
    ) -> HpResult<AiCheckpointRow> {
        let id = uuid();
        let now = now_iso();
        self.conn()
            .execute(
                "INSERT INTO ai_checkpoints (id, session_id, repo_id, turn_index, is_initial, label, snapshot_json, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    id,
                    session_id,
                    repo_id,
                    turn_index,
                    if is_initial { 1 } else { 0 },
                    label,
                    snapshot_json,
                    now
                ],
            )
            .map_err(|e| store_err("保存回合检查点", e))?;

        // 保留初始状态（is_initial = 1）及最新 max_rolling_turns 个非初始回合检查点
        if !is_initial && max_rolling_turns > 0 {
            let mut stmt = self
                .conn()
                .prepare(
                    "SELECT id FROM ai_checkpoints
                     WHERE session_id = ?1 AND is_initial = 0
                     ORDER BY turn_index DESC, created_at DESC",
                )
                .map_err(|e| store_err("查询滚动检查点", e))?;
            let ids: Vec<String> = stmt
                .query_map(params![session_id], |row| row.get(0))
                .map_err(|e| store_err("读取滚动检查点", e))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| store_err("解析滚动检查点", e))?;
            for old_id in ids.into_iter().skip(max_rolling_turns) {
                self.conn()
                    .execute("DELETE FROM ai_checkpoints WHERE id = ?1", params![old_id])
                    .map_err(|e| store_err("淘汰旧回合检查点", e))?;
            }
        }

        Ok(AiCheckpointRow {
            id,
            session_id: session_id.to_string(),
            repo_id: repo_id.to_string(),
            turn_index,
            is_initial,
            label: label.to_string(),
            snapshot_json: snapshot_json.to_string(),
            created_at: now,
        })
    }

    pub fn list_ai_checkpoints(&self, session_id: &str) -> HpResult<Vec<AiCheckpointRow>> {
        let mut stmt = self
            .conn()
            .prepare(
                "SELECT id, session_id, repo_id, turn_index, is_initial, label, snapshot_json, created_at
                 FROM ai_checkpoints WHERE session_id = ?1 ORDER BY is_initial DESC, turn_index ASC",
            )
            .map_err(|e| store_err("列出回合检查点", e))?;
        let rows = stmt
            .query_map(params![session_id], map_checkpoint)
            .map_err(|e| store_err("读取回合检查点", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析回合检查点", e))?;
        Ok(rows)
    }

    pub fn get_ai_checkpoint(&self, checkpoint_id: &str) -> HpResult<Option<AiCheckpointRow>> {
        self.conn()
            .query_row(
                "SELECT id, session_id, repo_id, turn_index, is_initial, label, snapshot_json, created_at
                 FROM ai_checkpoints WHERE id = ?1",
                params![checkpoint_id],
                map_checkpoint,
            )
            .optional()
            .map_err(|e| store_err("查询回合检查点", e))
    }

    pub fn delete_ai_checkpoints_after_turn(
        &mut self,
        session_id: &str,
        turn_index: i64,
    ) -> HpResult<()> {
        self.conn()
            .execute(
                "DELETE FROM ai_checkpoints WHERE session_id = ?1 AND is_initial = 0 AND turn_index > ?2",
                params![session_id, turn_index],
            )
            .map_err(|e| store_err("裁剪回退后的检查点", e))?;
        Ok(())
    }
}
