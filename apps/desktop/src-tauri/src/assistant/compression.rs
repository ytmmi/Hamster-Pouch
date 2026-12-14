//! 上下文压缩引擎：混合三层架构（Observation Masking + Anchored 结构化锚点 + KV 缓存友好尾窗）
//! 并保留可选的 Lumisona 阶梯四叉树模式。

use hp_global::AiMessageRow;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::llm_client::{LlmMessage, LlmToolCall, ProviderEndpoint, chat_complete};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CompressionStrategy {
    Hybrid,
    ObservationMasking,
    Lumisona,
}

impl CompressionStrategy {
    pub(crate) fn parse(s: &str) -> Self {
        match s.trim() {
            "observation_masking" => Self::ObservationMasking,
            "lumisona" => Self::Lumisona,
            _ => Self::Hybrid,
        }
    }
}

/// Anchored Iterative Summarization 结构化状态锚点。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub(crate) struct StateAnchor {
    #[serde(default)]
    pub(crate) user_intent: String,
    #[serde(default)]
    pub(crate) assets_and_tags: Vec<String>,
    #[serde(default)]
    pub(crate) layouts_and_blueprints: Vec<String>,
    #[serde(default)]
    pub(crate) errors_and_constraints: Vec<String>,
    #[serde(default)]
    pub(crate) pending_tasks: Vec<String>,
}

impl StateAnchor {
    pub(crate) fn is_empty(&self) -> bool {
        self.user_intent.is_empty()
            && self.assets_and_tags.is_empty()
            && self.layouts_and_blueprints.is_empty()
            && self.errors_and_constraints.is_empty()
            && self.pending_tasks.is_empty()
    }

    pub(crate) fn to_system_block(&self) -> String {
        let mut lines = vec!["[会话状态锚点 / Anchored State]".to_string()];
        if !self.user_intent.is_empty() {
            lines.push(format!("- 用户目标与约束: {}", self.user_intent));
        }
        if !self.assets_and_tags.is_empty() {
            lines.push(format!(
                "- 已操作资产/标签/相册: {}",
                self.assets_and_tags.join("; ")
            ));
        }
        if !self.layouts_and_blueprints.is_empty() {
            lines.push(format!(
                "- 布局预设与蓝图状态: {}",
                self.layouts_and_blueprints.join("; ")
            ));
        }
        if !self.errors_and_constraints.is_empty() {
            lines.push(format!(
                "- 已排除错误与约束: {}",
                self.errors_and_constraints.join("; ")
            ));
        }
        if !self.pending_tasks.is_empty() {
            lines.push(format!("- 待办事项: {}", self.pending_tasks.join("; ")));
        }
        lines.join("\n")
    }
}

/// 粗略 Token 估算：CJK 按 ~1.5 字符/token，ASCII 按 ~4 字符/token。
pub(crate) fn estimate_tokens(text: &str) -> i64 {
    let mut cjk = 0usize;
    let mut other = 0usize;
    for ch in text.chars() {
        if ('\u{4E00}'..='\u{9FFF}').contains(&ch)
            || ('\u{3040}'..='\u{30FF}').contains(&ch)
            || ('\u{AC00}'..='\u{D7AF}').contains(&ch)
        {
            cjk += 1;
        } else {
            other += 1;
        }
    }
    let est = (cjk * 2).div_ceil(3) + other.div_ceil(4);
    (est as i64).max(1)
}

/// 第一层：对超过最近 `keep_recent_turns` 轮的冗长工具返回做本地观察掩码（零 LLM 开销）。
pub(crate) fn compute_observation_masks(
    messages: &[AiMessageRow],
    current_turn: i64,
    keep_recent_turns: i64,
) -> Vec<(String, String)> {
    let cutoff_turn = current_turn - keep_recent_turns;
    let mut updates = Vec::new();
    for m in messages {
        if m.role != "tool" || m.is_masked || m.is_compacted {
            continue;
        }
        if m.turn_index > cutoff_turn {
            continue;
        }
        if m.content.len() <= 320 {
            continue;
        }
        let tool = m.tool_name.as_deref().unwrap_or("tool");
        let summary = summarize_tool_payload_locally(tool, &m.content);
        updates.push((m.id.clone(), summary));
    }
    updates
}

fn summarize_tool_payload_locally(tool: &str, raw: &str) -> String {
    let mut hints = Vec::new();
    if let Ok(val) = serde_json::from_str::<Value>(raw) {
        if let Some(arr) = val.as_array() {
            hints.push(format!("数组 {} 项", arr.len()));
        } else if let Some(obj) = val.as_object() {
            if let Some(items) = obj.get("items").and_then(|v| v.as_array()) {
                let ids: Vec<String> = items
                    .iter()
                    .take(5)
                    .filter_map(|item| {
                        item.get("id")
                            .and_then(|i| i.as_str())
                            .map(|s| s.to_string())
                    })
                    .collect();
                hints.push(format!("items={} 条", items.len()));
                if !ids.is_empty() {
                    hints.push(format!("前几个ID: {}", ids.join(",")));
                }
            } else {
                let keys: Vec<&str> = obj.keys().take(6).map(|k| k.as_str()).collect();
                if !keys.is_empty() {
                    hints.push(format!("字段: {}", keys.join(",")));
                }
            }
        }
    }
    let hint_str = if hints.is_empty() {
        String::new()
    } else {
        format!(" ({})", hints.join("; "))
    };
    format!(
        "[已掩码工具输出: {tool}, 原长 {} 字符{hint_str}]",
        raw.len()
    )
}

/// 将持久化的消息 IR 转换为发送给供应商的 `LlmMessage` 列表。
pub(crate) fn build_prompt_messages(
    system_prompt: &str,
    anchor: &StateAnchor,
    lumisona_summaries: &[String],
    messages: &[AiMessageRow],
) -> (Vec<LlmMessage>, i64) {
    let mut out = Vec::new();
    let mut sys = system_prompt.to_string();
    if !anchor.is_empty() {
        sys.push_str("\n\n");
        sys.push_str(&anchor.to_system_block());
    }
    if !lumisona_summaries.is_empty() {
        sys.push_str("\n\n[历史摘要]\n");
        sys.push_str(&lumisona_summaries.join("\n---\n"));
    }
    let mut total_tokens = estimate_tokens(&sys);
    out.push(LlmMessage {
        role: "system".to_string(),
        content: sys,
        tool_calls: Vec::new(),
        tool_call_id: None,
        tool_name: None,
    });

    for m in messages {
        if m.is_compacted {
            continue;
        }
        let content = if m.is_masked {
            m.masked_summary
                .clone()
                .unwrap_or_else(|| m.content.clone())
        } else {
            m.content.clone()
        };
        let tool_calls: Vec<LlmToolCall> = m
            .tool_calls_json
            .as_deref()
            .and_then(|s| serde_json::from_str(s).ok())
            .unwrap_or_default();
        total_tokens += estimate_tokens(&content);
        out.push(LlmMessage {
            role: m.role.clone(),
            content,
            tool_calls,
            tool_call_id: m.tool_call_id.clone(),
            tool_name: m.tool_name.clone(),
        });
    }

    (out, total_tokens)
}

/// 第二层（Hybrid）：Anchored 增量合并。返回 `(更新后锚点, 被压缩归档的消息ID)`。
pub(crate) fn run_anchored_compaction(
    endpoint: &ProviderEndpoint,
    current_anchor: &StateAnchor,
    active_messages: &[AiMessageRow],
    tail_token_budget: i64,
) -> Result<(StateAnchor, Vec<String>), String> {
    let mut tail_tokens = 0i64;
    let mut split_idx = active_messages.len();
    for (idx, m) in active_messages.iter().enumerate().rev() {
        let t = if m.is_masked {
            estimate_tokens(m.masked_summary.as_deref().unwrap_or(&m.content))
        } else {
            m.token_estimate.max(1)
        };
        if tail_tokens + t > tail_token_budget && split_idx < active_messages.len() {
            break;
        }
        tail_tokens += t;
        split_idx = idx;
    }
    // 对齐到 user 消息边界，避免切断 tool_call / tool_result 对
    while split_idx > 0 && active_messages[split_idx].role != "user" {
        split_idx -= 1;
    }
    if split_idx == 0 {
        return Ok((current_anchor.clone(), Vec::new()));
    }

    let evicted = &active_messages[..split_idx];
    let compacted_ids: Vec<String> = evicted.iter().map(|m| m.id.clone()).collect();
    let mut transcript = String::new();
    for m in evicted {
        let body = if m.is_masked {
            m.masked_summary.as_deref().unwrap_or(&m.content)
        } else {
            &m.content
        };
        transcript.push_str(&format!("[Turn {} | {}]: {}\n", m.turn_index, m.role, body));
    }

    let anchor_json = serde_json::to_string_pretty(current_anchor).unwrap_or_else(|_| "{}".into());
    let prompt = format!(
        "你是会话状态压缩器。请将「新增历史对话」增量合并到「现有状态锚点」中。\n\
         要求：严格保留所有精确的 ID（file_id/album_id/blueprint_id/预设名）、文件路径、错误原因与待办；\n\
         只输出纯 JSON，不要 markdown 代码块，结构必须包含字段：\n\
         user_intent (string), assets_and_tags (string[]), layouts_and_blueprints (string[]), errors_and_constraints (string[]), pending_tasks (string[])。\n\n\
         现有状态锚点：\n{anchor_json}\n\n\
         新增历史对话：\n{transcript}"
    );
    let resp = chat_complete(
        endpoint,
        &[LlmMessage {
            role: "user".to_string(),
            content: prompt,
            tool_calls: Vec::new(),
            tool_call_id: None,
            tool_name: None,
        }],
        &[],
    )?;

    let cleaned = resp
        .content
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();
    let next_anchor: StateAnchor = serde_json::from_str(cleaned).unwrap_or_else(|_| {
        let mut fallback = current_anchor.clone();
        fallback
            .pending_tasks
            .push(format!("已归档 {} 条历史消息", compacted_ids.len()));
        fallback
    });

    Ok((next_anchor, compacted_ids))
}

/// 可选 Lumisona 阶梯四叉树模式：2048 切块 -> <=512 摘要 + 审核重写 -> 7168 四路归并。
pub(crate) fn run_lumisona_compaction(
    endpoint: &ProviderEndpoint,
    existing_nodes: &[String],
    active_messages: &[AiMessageRow],
    tail_token_budget: i64,
    summary_budget: i64,
) -> Result<(Vec<String>, Vec<String>), String> {
    let mut tail_tokens = 0i64;
    let mut split_idx = active_messages.len();
    for (idx, m) in active_messages.iter().enumerate().rev() {
        let t = m.token_estimate.max(1);
        if tail_tokens + t > tail_token_budget && split_idx < active_messages.len() {
            break;
        }
        tail_tokens += t;
        split_idx = idx;
    }
    while split_idx > 0 && active_messages[split_idx].role != "user" {
        split_idx -= 1;
    }
    if split_idx == 0 {
        return Ok((existing_nodes.to_vec(), Vec::new()));
    }

    let evicted = &active_messages[..split_idx];
    let compacted_ids: Vec<String> = evicted.iter().map(|m| m.id.clone()).collect();

    // 按 ~2048 Tokens 切分为原文块
    let mut chunks: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut cur_tok = 0i64;
    for m in evicted {
        let line = format!("[Turn {} | {}]: {}\n", m.turn_index, m.role, m.content);
        let tok = estimate_tokens(&line);
        if cur_tok + tok > 2048 && !cur.is_empty() {
            chunks.push(cur);
            cur = String::new();
            cur_tok = 0;
        }
        cur.push_str(&line);
        cur_tok += tok;
    }
    if !cur.is_empty() {
        chunks.push(cur);
    }

    let mut nodes = existing_nodes.to_vec();
    for chunk in chunks {
        let sum_prompt = format!(
            "请沿用原对话语言，按说话者归纳以下对话片段（严格不超过 512 Tokens），保留具体事实、ID、路径与条件：\n\n{chunk}"
        );
        let mut summary = chat_complete(
            endpoint,
            &[LlmMessage {
                role: "user".to_string(),
                content: sum_prompt,
                tool_calls: Vec::new(),
                tool_call_id: None,
                tool_name: None,
            }],
            &[],
        )?
        .content;

        // 审核步骤：检查是否遗漏关键实体或超长
        let review_prompt = format!(
            "审核以下摘要是否准确保留了原文关键事实与 ID，且长度适中。若通过只回复 PASS；若不通过，请输出简短修改建议。\n\n原文：\n{chunk}\n\n摘要：\n{summary}"
        );
        let review = chat_complete(
            endpoint,
            &[LlmMessage {
                role: "user".to_string(),
                content: review_prompt,
                tool_calls: Vec::new(),
                tool_call_id: None,
                tool_name: None,
            }],
            &[],
        )?
        .content;
        if !review.trim().starts_with("PASS") {
            let rewrite_prompt = format!(
                "根据以下审核反馈重写摘要（不超过 512 Tokens）：\n反馈：{review}\n\n原文：{chunk}"
            );
            summary = chat_complete(
                endpoint,
                &[LlmMessage {
                    role: "user".to_string(),
                    content: rewrite_prompt,
                    tool_calls: Vec::new(),
                    tool_call_id: None,
                    tool_name: None,
                }],
                &[],
            )?
            .content;
        }
        nodes.push(summary);
    }

    // 四路归并树，直到总摘要 Token <= summary_budget (7168)
    while nodes.iter().map(|n| estimate_tokens(n)).sum::<i64>() > summary_budget && nodes.len() > 1
    {
        let mut merged = Vec::new();
        for group in nodes.chunks(4) {
            if group.len() == 1 {
                merged.push(group[0].clone());
                continue;
            }
            let merge_prompt = format!(
                "将以下相邻摘要归并为一条更凝练的上层摘要（保留关键事实、ID 与顺序）：\n\n{}",
                group.join("\n---\n")
            );
            let parent = chat_complete(
                endpoint,
                &[LlmMessage {
                    role: "user".to_string(),
                    content: merge_prompt,
                    tool_calls: Vec::new(),
                    tool_call_id: None,
                    tool_name: None,
                }],
                &[],
            )?
            .content;
            merged.push(parent);
        }
        nodes = merged;
    }

    Ok((nodes, compacted_ids))
}
