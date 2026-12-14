//! OpenAI & Anthropic 兼容协议 HTTP / SSE 客户端（复用 ureq，不引入 reqwest）。

use std::io::{BufRead, BufReader};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ProviderProtocol {
    Openai,
    Anthropic,
}

impl ProviderProtocol {
    pub(crate) fn parse(s: &str) -> Result<Self, String> {
        match s.trim().to_ascii_lowercase().as_str() {
            "openai" => Ok(Self::Openai),
            "anthropic" => Ok(Self::Anthropic),
            other => Err(format!(
                "不支持的供应商协议: {other}（仅支持 openai / anthropic）"
            )),
        }
    }
}

#[derive(Debug, Clone)]
pub(crate) struct ProviderEndpoint {
    pub(crate) protocol: ProviderProtocol,
    pub(crate) base_url: String,
    pub(crate) api_key: String,
    pub(crate) model: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct LlmToolCall {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) arguments: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct LlmMessage {
    pub(crate) role: String, // "system" | "user" | "assistant" | "tool"
    pub(crate) content: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) tool_calls: Vec<LlmToolCall>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) tool_call_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) tool_name: Option<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct LlmToolSpec {
    pub(crate) name: String,
    pub(crate) description: String,
    pub(crate) parameters: Value,
}

#[derive(Debug, Clone)]
pub(crate) struct LlmResponse {
    pub(crate) content: String,
    pub(crate) tool_calls: Vec<LlmToolCall>,
}

fn openai_endpoint(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.ends_with("/chat/completions") {
        trimmed.to_string()
    } else if trimmed.ends_with("/v1") {
        format!("{trimmed}/chat/completions")
    } else {
        format!("{trimmed}/v1/chat/completions")
    }
}

fn anthropic_endpoint(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.ends_with("/messages") {
        trimmed.to_string()
    } else if trimmed.ends_with("/v1") {
        format!("{trimmed}/messages")
    } else {
        format!("{trimmed}/v1/messages")
    }
}

fn to_openai_messages(messages: &[LlmMessage]) -> Vec<Value> {
    messages
        .iter()
        .map(|m| {
            if m.role == "assistant" && !m.tool_calls.is_empty() {
                let tcs: Vec<Value> = m
                    .tool_calls
                    .iter()
                    .map(|tc| {
                        json!({
                            "id": tc.id,
                            "type": "function",
                            "function": {
                                "name": tc.name,
                                "arguments": serde_json::to_string(&tc.arguments).unwrap_or_else(|_| "{}".to_string()),
                            }
                        })
                    })
                    .collect();
                json!({
                    "role": "assistant",
                    "content": if m.content.is_empty() { Value::Null } else { json!(m.content) },
                    "tool_calls": tcs,
                })
            } else if m.role == "tool" {
                json!({
                    "role": "tool",
                    "tool_call_id": m.tool_call_id.clone().unwrap_or_default(),
                    "content": m.content,
                })
            } else {
                json!({
                    "role": m.role,
                    "content": m.content,
                })
            }
        })
        .collect()
}

fn to_anthropic_payload(
    model: &str,
    messages: &[LlmMessage],
    tools: &[LlmToolSpec],
    stream: bool,
) -> Value {
    let mut system_parts = Vec::new();
    let mut anthropic_msgs: Vec<Value> = Vec::new();

    for m in messages {
        if m.role == "system" {
            if !m.content.is_empty() {
                system_parts.push(m.content.clone());
            }
            continue;
        }
        if m.role == "assistant" {
            let mut blocks = Vec::new();
            if !m.content.is_empty() {
                blocks.push(json!({ "type": "text", "text": m.content }));
            }
            for tc in &m.tool_calls {
                blocks.push(json!({
                    "type": "tool_use",
                    "id": tc.id,
                    "name": tc.name,
                    "input": tc.arguments,
                }));
            }
            if blocks.is_empty() {
                blocks.push(json!({ "type": "text", "text": "" }));
            }
            anthropic_msgs.push(json!({ "role": "assistant", "content": blocks }));
        } else if m.role == "tool" {
            let tool_result_block = json!({
                "type": "tool_result",
                "tool_use_id": m.tool_call_id.clone().unwrap_or_default(),
                "content": m.content,
            });
            // 合并连续 tool_result 到同一条 user 消息中，满足 Anthropic 轮次交替要求
            let merge_prev = anthropic_msgs
                .last()
                .and_then(|v| v.get("role"))
                .and_then(|r| r.as_str())
                == Some("user")
                && anthropic_msgs
                    .last()
                    .and_then(|v| v.get("content"))
                    .and_then(|c| c.as_array())
                    .is_some();
            if merge_prev {
                if let Some(last) = anthropic_msgs.last_mut()
                    && let Some(arr) = last.get_mut("content").and_then(|c| c.as_array_mut())
                {
                    arr.push(tool_result_block);
                }
            } else {
                anthropic_msgs.push(json!({
                    "role": "user",
                    "content": [tool_result_block],
                }));
            }
        } else {
            anthropic_msgs.push(json!({
                "role": "user",
                "content": [{ "type": "text", "text": m.content }],
            }));
        }
    }

    let mut body = json!({
        "model": model,
        "max_tokens": 4096,
        "messages": anthropic_msgs,
        "stream": stream,
    });
    if !system_parts.is_empty() {
        body["system"] = json!(system_parts.join("\n\n"));
    }
    if !tools.is_empty() {
        let tool_defs: Vec<Value> = tools
            .iter()
            .map(|t| {
                json!({
                    "name": t.name,
                    "description": t.description,
                    "input_schema": t.parameters,
                })
            })
            .collect();
        body["tools"] = json!(tool_defs);
    }
    body
}

pub(crate) fn chat_complete(
    endpoint: &ProviderEndpoint,
    messages: &[LlmMessage],
    tools: &[LlmToolSpec],
) -> Result<LlmResponse, String> {
    let mut content = String::new();
    let resp = chat_stream(endpoint, messages, tools, None, |delta| {
        content.push_str(delta);
    })?;
    Ok(LlmResponse {
        content: if resp.content.is_empty() {
            content
        } else {
            resp.content
        },
        tool_calls: resp.tool_calls,
    })
}

pub(crate) fn chat_stream<F>(
    endpoint: &ProviderEndpoint,
    messages: &[LlmMessage],
    tools: &[LlmToolSpec],
    cancel: Option<&Arc<AtomicBool>>,
    mut on_delta: F,
) -> Result<LlmResponse, String>
where
    F: FnMut(&str),
{
    match endpoint.protocol {
        ProviderProtocol::Openai => stream_openai(endpoint, messages, tools, cancel, &mut on_delta),
        ProviderProtocol::Anthropic => {
            stream_anthropic(endpoint, messages, tools, cancel, &mut on_delta)
        }
    }
}

fn stream_openai<F>(
    endpoint: &ProviderEndpoint,
    messages: &[LlmMessage],
    tools: &[LlmToolSpec],
    cancel: Option<&Arc<AtomicBool>>,
    on_delta: &mut F,
) -> Result<LlmResponse, String>
where
    F: FnMut(&str),
{
    let url = openai_endpoint(&endpoint.base_url);
    let mut body = json!({
        "model": endpoint.model,
        "messages": to_openai_messages(messages),
        "stream": true,
    });
    if !tools.is_empty() {
        let tool_defs: Vec<Value> = tools
            .iter()
            .map(|t| {
                json!({
                    "type": "function",
                    "function": {
                        "name": t.name,
                        "description": t.description,
                        "parameters": t.parameters,
                    }
                })
            })
            .collect();
        body["tools"] = json!(tool_defs);
    }

    let body_bytes = serde_json::to_vec(&body).map_err(|e| format!("序列化请求失败: {e}"))?;
    let response = ureq::post(&url)
        .header("Authorization", &format!("Bearer {}", endpoint.api_key))
        .header("Content-Type", "application/json")
        .send(body_bytes)
        .map_err(|e| format!("OpenAI 请求失败: {e}"))?;

    let reader = BufReader::new(response.into_body().into_reader());
    let mut full_content = String::new();
    // (index -> (id, name, args_buf))
    let mut tc_acc: Vec<(String, String, String)> = Vec::new();

    for line_res in reader.lines() {
        if let Some(c) = cancel
            && c.load(Ordering::Relaxed)
        {
            return Err("请求已取消".to_string());
        }
        let line = line_res.map_err(|e| format!("读取 SSE 流失败: {e}"))?;
        let trimmed = line.trim();
        if trimmed.is_empty() || !trimmed.starts_with("data:") {
            continue;
        }
        let data = trimmed.trim_start_matches("data:").trim();
        if data == "[DONE]" {
            break;
        }
        let Ok(val) = serde_json::from_str::<Value>(data) else {
            continue;
        };
        let Some(choice) = val.get("choices").and_then(|c| c.get(0)) else {
            continue;
        };
        let Some(delta) = choice.get("delta") else {
            continue;
        };
        if let Some(text) = delta.get("content").and_then(|c| c.as_str())
            && !text.is_empty()
        {
            full_content.push_str(text);
            on_delta(text);
        }
        if let Some(tcs) = delta.get("tool_calls").and_then(|t| t.as_array()) {
            for tc in tcs {
                let idx = tc.get("index").and_then(|i| i.as_u64()).unwrap_or(0) as usize;
                while tc_acc.len() <= idx {
                    tc_acc.push((String::new(), String::new(), String::new()));
                }
                if let Some(id) = tc.get("id").and_then(|s| s.as_str()) {
                    tc_acc[idx].0 = id.to_string();
                }
                if let Some(func) = tc.get("function") {
                    if let Some(name) = func.get("name").and_then(|s| s.as_str()) {
                        tc_acc[idx].1.push_str(name);
                    }
                    if let Some(args) = func.get("arguments").and_then(|s| s.as_str()) {
                        tc_acc[idx].2.push_str(args);
                    }
                }
            }
        }
    }

    let tool_calls = tc_acc
        .into_iter()
        .filter(|(_, name, _)| !name.is_empty())
        .enumerate()
        .map(|(i, (id, name, args_str))| {
            let args = serde_json::from_str::<Value>(&args_str).unwrap_or_else(|_| json!({}));
            LlmToolCall {
                id: if id.is_empty() {
                    format!("call_{i}")
                } else {
                    id
                },
                name,
                arguments: args,
            }
        })
        .collect();

    Ok(LlmResponse {
        content: full_content,
        tool_calls,
    })
}

fn stream_anthropic<F>(
    endpoint: &ProviderEndpoint,
    messages: &[LlmMessage],
    tools: &[LlmToolSpec],
    cancel: Option<&Arc<AtomicBool>>,
    on_delta: &mut F,
) -> Result<LlmResponse, String>
where
    F: FnMut(&str),
{
    let url = anthropic_endpoint(&endpoint.base_url);
    let body = to_anthropic_payload(&endpoint.model, messages, tools, true);

    let body_bytes = serde_json::to_vec(&body).map_err(|e| format!("序列化请求失败: {e}"))?;
    let response = ureq::post(&url)
        .header("x-api-key", &endpoint.api_key)
        .header("anthropic-version", "2023-06-01")
        .header("Content-Type", "application/json")
        .send(body_bytes)
        .map_err(|e| format!("Anthropic 请求失败: {e}"))?;

    let reader = BufReader::new(response.into_body().into_reader());
    let mut full_content = String::new();
    let mut tc_acc: Vec<(String, String, String)> = Vec::new();
    let mut current_block_idx: Option<usize> = None;

    for line_res in reader.lines() {
        if let Some(c) = cancel
            && c.load(Ordering::Relaxed)
        {
            return Err("请求已取消".to_string());
        }
        let line = line_res.map_err(|e| format!("读取 Anthropic SSE 流失败: {e}"))?;
        let trimmed = line.trim();
        if trimmed.is_empty() || !trimmed.starts_with("data:") {
            continue;
        }
        let data = trimmed.trim_start_matches("data:").trim();
        let Ok(val) = serde_json::from_str::<Value>(data) else {
            continue;
        };
        let event_type = val.get("type").and_then(|t| t.as_str()).unwrap_or("");
        match event_type {
            "content_block_start" => {
                if let Some(cb) = val.get("content_block")
                    && cb.get("type").and_then(|t| t.as_str()) == Some("tool_use")
                {
                    let id = cb
                        .get("id")
                        .and_then(|s| s.as_str())
                        .unwrap_or("")
                        .to_string();
                    let name = cb
                        .get("name")
                        .and_then(|s| s.as_str())
                        .unwrap_or("")
                        .to_string();
                    tc_acc.push((id, name, String::new()));
                    current_block_idx = Some(tc_acc.len() - 1);
                } else {
                    current_block_idx = None;
                }
            }
            "content_block_delta" => {
                if let Some(delta) = val.get("delta") {
                    let dtype = delta.get("type").and_then(|t| t.as_str()).unwrap_or("");
                    if dtype == "text_delta" {
                        if let Some(text) = delta.get("text").and_then(|s| s.as_str())
                            && !text.is_empty()
                        {
                            full_content.push_str(text);
                            on_delta(text);
                        }
                    } else if dtype == "input_json_delta"
                        && let Some(idx) = current_block_idx
                        && let Some(partial) = delta.get("partial_json").and_then(|s| s.as_str())
                    {
                        tc_acc[idx].2.push_str(partial);
                    }
                }
            }
            "content_block_stop" => {
                current_block_idx = None;
            }
            "message_stop" => break,
            _ => {}
        }
    }

    let tool_calls = tc_acc
        .into_iter()
        .filter(|(_, name, _)| !name.is_empty())
        .enumerate()
        .map(|(i, (id, name, args_str))| {
            let args = serde_json::from_str::<Value>(&args_str).unwrap_or_else(|_| json!({}));
            LlmToolCall {
                id: if id.is_empty() {
                    format!("toolu_{i}")
                } else {
                    id
                },
                name,
                arguments: args,
            }
        })
        .collect();

    Ok(LlmResponse {
        content: full_content,
        tool_calls,
    })
}

pub(crate) fn test_connection(endpoint: &ProviderEndpoint) -> Result<(u64, String), String> {
    let start = Instant::now();
    let msgs = vec![LlmMessage {
        role: "user".to_string(),
        content: "Reply with OK.".to_string(),
        tool_calls: Vec::new(),
        tool_call_id: None,
        tool_name: None,
    }];
    let resp = chat_complete(endpoint, &msgs, &[])?;
    let elapsed_ms = start.elapsed().as_millis() as u64;
    Ok((elapsed_ms, resp.content.trim().to_string()))
}

fn models_endpoint(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.ends_with("/models") {
        trimmed.to_string()
    } else if trimmed.ends_with("/v1") {
        format!("{trimmed}/models")
    } else {
        format!("{trimmed}/v1/models")
    }
}

pub(crate) fn fetch_models(
    protocol: ProviderProtocol,
    base_url: &str,
    api_key: &str,
) -> Result<Vec<String>, String> {
    let url = models_endpoint(base_url);
    let resp = match protocol {
        ProviderProtocol::Openai => ureq::get(&url)
            .header("Authorization", &format!("Bearer {api_key}"))
            .call()
            .map_err(|e| format!("拉取 OpenAI 模型列表失败: {e}"))?,
        ProviderProtocol::Anthropic => ureq::get(&url)
            .header("x-api-key", api_key)
            .header("anthropic-version", "2023-06-01")
            .call()
            .map_err(|e| format!("拉取 Anthropic 模型列表失败: {e}"))?,
    };
    let val: Value = serde_json::from_reader(resp.into_body().into_reader())
        .map_err(|e| format!("解析模型列表 JSON 失败: {e}"))?;
    let mut ids: Vec<String> = val
        .get("data")
        .and_then(|d| d.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    item.get("id")
                        .and_then(|s| s.as_str())
                        .map(|s| s.to_string())
                })
                .collect()
        })
        .unwrap_or_default();
    ids.sort();
    ids.dedup();
    if ids.is_empty() {
        return Err("供应商返回了空的模型列表".to_string());
    }
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore]
    fn test_deepseek_models_and_chat() {
        let key = std::env::var("HP_TEST_DEEPSEEK_KEY").expect("set HP_TEST_DEEPSEEK_KEY");
        let models =
            fetch_models(ProviderProtocol::Openai, "https://api.deepseek.com", &key).unwrap();
        println!("MODELS: {models:?}");
        assert!(!models.is_empty());
    }
}
