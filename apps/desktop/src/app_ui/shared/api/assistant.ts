/**
 * AI 助手命令封装（`assistant.*`）。
 */

import { invokeApi } from "./call";

export interface AssistantProviderItem {
  id: string;
  name: string;
  protocol: "openai" | "anthropic";
  base_url: string;
  model: string;
  summary_model: string | null;
  is_default: boolean;
  has_key: boolean;
  key_hint: string;
  created_at: string;
}

export interface AssistantTestResult {
  ok: boolean;
  latency_ms: number;
  reply_preview: string;
}

export interface AssistantSessionItem {
  id: string;
  repo_id: string;
  title: string;
  anchor_json: string;
  lumisona_tree_json: string;
  active_provider_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface AssistantMessageItem {
  id: string;
  seq: number;
  turn_index: number;
  role: "user" | "assistant" | "tool" | "system";
  content: string;
  tool_calls_json: string | null;
  tool_call_id: string | null;
  tool_name: string | null;
  token_estimate: number;
  is_masked: boolean;
  masked_summary: string | null;
  is_compacted: boolean;
  created_at: string;
}

export interface AssistantCheckpointItem {
  id: string;
  turn_index: number;
  is_initial: boolean;
  label: string;
  irreversible_notes: string[];
  created_at: string;
}

export interface AssistantSessionDetail {
  session: AssistantSessionItem;
  messages: AssistantMessageItem[];
  checkpoints: AssistantCheckpointItem[];
}

export function assistantProviderList() {
  return invokeApi<AssistantProviderItem[]>("assistant_provider_list");
}

export function assistantProviderSave(params: {
  id?: string | null;
  name: string;
  protocol: "openai" | "anthropic";
  baseUrl: string;
  model: string;
  summaryModel?: string | null;
  apiKey?: string | null;
  isDefault: boolean;
}) {
  return invokeApi<string>("assistant_provider_save", params);
}

export function assistantProviderRemove(providerId: string) {
  return invokeApi<void>("assistant_provider_remove", { providerId });
}

export function assistantProviderTest(params: {
  providerId?: string | null;
  protocol?: string | null;
  baseUrl?: string | null;
  apiKey?: string | null;
  model?: string | null;
}) {
  return invokeApi<AssistantTestResult>("assistant_provider_test", params);
}

export function assistantProviderModels(params: {
  providerId?: string | null;
  protocol: "openai" | "anthropic";
  baseUrl: string;
  apiKey?: string | null;
}) {
  return invokeApi<string[]>("assistant_provider_models", params);
}

export function assistantSessionList() {
  return invokeApi<AssistantSessionItem[]>("assistant_session_list");
}

export function assistantSessionCreate(title?: string, providerId?: string | null) {
  return invokeApi<AssistantSessionItem>("assistant_session_create", {
    title: title ?? null,
    providerId: providerId ?? null,
  });
}

export function assistantSessionDelete(sessionId: string) {
  return invokeApi<void>("assistant_session_delete", { sessionId });
}

export function assistantMessageList(sessionId: string) {
  return invokeApi<AssistantSessionDetail>("assistant_message_list", { sessionId });
}

export function assistantSend(sessionId: string, message: string, providerId?: string | null) {
  return invokeApi<number>("assistant_send", {
    sessionId,
    message,
    providerId: providerId ?? null,
  });
}

export function assistantCancel(sessionId: string) {
  return invokeApi<void>("assistant_cancel", { sessionId });
}

export function assistantApprove(
  approvalId: string,
  decision: "approve_once" | "approve_session_safe" | "reject",
) {
  return invokeApi<void>("assistant_approve", { approvalId, decision });
}

export function assistantRollback(sessionId: string, checkpointId: string) {
  return invokeApi<string[]>("assistant_rollback", { sessionId, checkpointId });
}
