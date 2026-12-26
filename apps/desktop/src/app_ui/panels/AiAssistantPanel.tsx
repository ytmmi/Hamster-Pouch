import { memo, useCallback, useEffect, useMemo, useRef, useState, type JSX } from "react";

import "./aiAssistant.css";
import { useApp } from "../core/AppContext";
import type { PanelRenderCtx } from "../core/panelRegistry";
import { publishSettingChanged } from "../core/settingChangeStore";
import * as api from "../shared/api";
import { errorTextOf } from "../shared/api/response";
import { listenHp } from "../shared/events";
import { useHostSettingValue, useHostSwitch } from "../shared/settingValue";
import { MarkdownView } from "./aiMarkdown";
import type {
  AssistantCheckpointItem,
  AssistantMessageItem,
  AssistantProviderItem,
  AssistantSessionItem,
} from "../shared/api/assistant";

interface PendingApprovalEvent {
  session_id: string;
  approval_id: string;
  tool_name: string;
  level: "read_only" | "safe_write" | "destructive";
  preview: string;
}

type DisplayLevel = "concise" | "standard" | "detailed";

function playAssistantChime(kind: "done" | "approval"): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const freqs = kind === "approval" ? [660, 880] : [523.25, 659.25];
    freqs.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + i * 0.09);
      gain.gain.setValueAtTime(0.001, now + i * 0.09);
      gain.gain.exponentialRampToValueAtTime(0.08, now + i * 0.09 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.09 + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + i * 0.09);
      osc.stop(now + i * 0.09 + 0.24);
    });
    window.setTimeout(() => {
      void ctx.close();
    }, 600);
  } catch {
    /* ignore audio restrictions */
  }
}

const AssistantMessageItemView = memo(function AssistantMessageItemView({
  m,
  displayLevel,
  t,
}: {
  m: AssistantMessageItem;
  displayLevel: DisplayLevel;
  t: ReturnType<typeof useApp>["t"];
}): JSX.Element {
  return (
    <div
      className={`ai-msg ai-msg-${m.role} ${m.is_compacted ? "ai-msg-compacted" : ""}`}
    >
      <div className="ai-msg-header">
        <span>
          {m.role === "user"
            ? t("ai.panel.roleUser")
            : m.role === "assistant"
              ? t("ai.panel.roleAssistant")
              : t("ai.panel.roleTool", { name: m.tool_name ?? "tool" })}
        </span>
        {displayLevel !== "concise" && (
          <span className="ai-msg-meta">
            Turn {m.turn_index}
            {displayLevel === "detailed" && ` · ~${m.token_estimate} tok`}
            {m.is_masked && t("ai.panel.masked")}
            {m.is_compacted && t("ai.panel.compacted")}
          </span>
        )}
      </div>
      <div className="ai-msg-body">
        {m.role === "tool" ? (
          <details open={displayLevel === "detailed"}>
            <summary>
              {m.is_masked
                ? m.masked_summary
                : t("ai.panel.viewToolOutput", { len: m.content.length })}
            </summary>
            <pre className="ai-tool-pre">{m.content}</pre>
          </details>
        ) : m.role === "assistant" ? (
          m.content ? (
            <MarkdownView text={m.content} />
          ) : (
            <div className="ai-msg-text">
              {m.tool_calls_json ? t("ai.panel.callingTool") : ""}
            </div>
          )
        ) : (
          <div className="ai-msg-text">{m.content}</div>
        )}
      </div>
    </div>
  );
});

export function AiAssistantPanel({ api: panelApi }: { api?: PanelRenderCtx["api"] }): JSX.Element {
  const app = useApp();
  const appRef = useRef(app);
  appRef.current = app;
  const { t, repoId } = app;

  const rawDisplayLevel = useHostSettingValue("ai.displayLevel", panelApi);
  const displayLevel: DisplayLevel =
    rawDisplayLevel === "concise" || rawDisplayLevel === "detailed" ? rawDisplayLevel : "standard";
  const soundEnabled = useHostSwitch("ai.notificationSound", { api: panelApi, fallback: true });

  const [providers, setProviders] = useState<AssistantProviderItem[]>([]);
  const [selectedProviderId, setSelectedProviderId] = useState<string>("");
  const [sessions, setSessions] = useState<AssistantSessionItem[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>("");
  const [activeSession, setActiveSession] = useState<AssistantSessionItem | null>(null);
  const [messages, setMessages] = useState<AssistantMessageItem[]>([]);
  const [checkpoints, setCheckpoints] = useState<AssistantCheckpointItem[]>([]);

  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState("");
  const [contextTokens, setContextTokens] = useState(0);
  const [triggerTokens, setTriggerTokens] = useState(8192);
  const [showAnchor, setShowAnchor] = useState(false);
  const [pendingApproval, setPendingApproval] = useState<PendingApprovalEvent | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<string>("");

  const messagesRef = useRef<HTMLDivElement | null>(null);
  const soundRef = useRef(soundEnabled);
  soundRef.current = soundEnabled;
  const activeSessionIdRef = useRef(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  const streamBufRef = useRef("");
  const streamRafRef = useRef<number | null>(null);

  const loadProviders = useCallback(async () => {
    try {
      const list = await api.assistantProviderList();
      setProviders(list);
      const def = list.find((p) => p.is_default) ?? list[0];
      if (def) setSelectedProviderId((prev) => prev || def.id);
    } catch {
      /* ignore non-Tauri runtime */
    }
  }, []);

  const loadSessionDetail = useCallback(async (sid: string) => {
    if (!sid) {
      setActiveSession(null);
      setMessages([]);
      setCheckpoints([]);
      return;
    }
    try {
      const detail = await api.assistantMessageList(sid);
      setActiveSession(detail.session);
      setMessages(detail.messages);
      setCheckpoints(detail.checkpoints);
      const est = detail.messages
        .filter((m) => !m.is_compacted)
        .reduce((acc, m) => acc + (m.token_estimate || 0), 0);
      setContextTokens(est);
    } catch {
      /* ignore */
    }
  }, []);

  const loadSessions = useCallback(async () => {
    if (!repoId) {
      setSessions([]);
      setActiveSessionId("");
      return;
    }
    try {
      const list = await api.assistantSessionList();
      setSessions(list);
      if (list.length > 0) {
        const nextId = list.some((s) => s.id === activeSessionId) ? activeSessionId : list[0].id;
        setActiveSessionId(nextId);
        await loadSessionDetail(nextId);
      } else {
        setActiveSessionId("");
        await loadSessionDetail("");
      }
    } catch {
      /* ignore */
    }
  }, [repoId, activeSessionId, loadSessionDetail]);

  useEffect(() => {
    void loadProviders();
  }, [loadProviders]);

  useEffect(() => {
    void loadSessions();
  }, [repoId]);

  useEffect(() => {
    if (messages.length === 0 && !streamingText && !pendingApproval) return;
    const el = messagesRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, streamingText, pendingApproval]);

  useEffect(() => {
    let cancelled = false;
    const unlisteners: Array<() => void> = [];
    const track = (promise: Promise<() => void>) => {
      void promise
        .then((u) => {
          if (cancelled) u();
          else unlisteners.push(u);
        })
        .catch(() => {
          /* ignore non-Tauri runtime */
        });
    };

    const flushStream = () => {
      streamRafRef.current = null;
      setStreamingText(streamBufRef.current);
    };
    const resetStreamBuf = () => {
      streamBufRef.current = "";
      if (streamRafRef.current !== null) {
        window.cancelAnimationFrame(streamRafRef.current);
        streamRafRef.current = null;
      }
      setStreamingText("");
    };

    track(
      listenHp("assistant.providersChanged", () => {
        void loadProviders();
      }),
    );
    track(
      listenHp<{ session_id: string; delta: string }>("assistant.delta", (ev) => {
        if (ev.payload.session_id !== activeSessionIdRef.current) return;
        streamBufRef.current += ev.payload.delta;
        if (streamRafRef.current === null) {
          streamRafRef.current = window.requestAnimationFrame(flushStream);
        }
      }),
    );
    track(
      listenHp<{ session_id: string }>("assistant.toolResult", (ev) => {
        const sid = activeSessionIdRef.current;
        if (ev.payload.session_id !== sid) return;
        resetStreamBuf();
        void loadSessionDetail(sid);
      }),
    );
    track(
      listenHp<{ session_id: string; tokens: number; trigger_tokens: number }>(
        "assistant.contextStats",
        (ev) => {
          if (ev.payload.session_id !== activeSessionIdRef.current) return;
          setContextTokens(ev.payload.tokens);
          setTriggerTokens(ev.payload.trigger_tokens);
        },
      ),
    );
    track(
      listenHp<PendingApprovalEvent>("assistant.approvalRequired", (ev) => {
        if (ev.payload.session_id !== activeSessionIdRef.current) return;
        setPendingApproval(ev.payload);
        if (soundRef.current) playAssistantChime("approval");
      }),
    );
    track(
      listenHp<{ session_id: string }>("assistant.done", (ev) => {
        const sid = activeSessionIdRef.current;
        if (ev.payload.session_id !== sid) return;
        setStreaming(false);
        resetStreamBuf();
        setPendingApproval(null);
        if (soundRef.current) playAssistantChime("done");
        void loadSessionDetail(sid);
      }),
    );
    track(
      listenHp<{ session_id: string; error: string }>("assistant.error", (ev) => {
        if (ev.payload.session_id !== activeSessionIdRef.current) return;
        setStreaming(false);
        resetStreamBuf();
        setPendingApproval(null);
        appRef.current.status(ev.payload.error, "error");
      }),
    );

    return () => {
      cancelled = true;
      if (streamRafRef.current !== null) {
        window.cancelAnimationFrame(streamRafRef.current);
        streamRafRef.current = null;
      }
      for (const u of unlisteners) {
        u();
      }
    };
  }, [loadSessionDetail, loadProviders]);

  const handleDisplayLevelChange = async (next: DisplayLevel) => {
    try {
      await api.settingSet({ key: "ai.displayLevel", value: next });
      publishSettingChanged("ai.displayLevel");
    } catch (e) {
      app.status(errorTextOf(t, e), "error");
    }
  };

  const handleNewSession = async () => {
    if (!repoId) {
      app.status(t("ai.panel.needRepo"), "error");
      return;
    }
    try {
      const created = await api.assistantSessionCreate(
        `${t("ai.panel.sessionPrefix")} ${sessions.length + 1}`,
        selectedProviderId || null,
      );
      setSessions((prev) => [created, ...prev]);
      setActiveSessionId(created.id);
      await loadSessionDetail(created.id);
    } catch (e) {
      app.status(errorTextOf(t, e), "error");
    }
  };

  const handleSend = async () => {
    const text = input.trim();
    if (!text || streaming) return;
    if (!repoId) {
      app.status(t("ai.panel.needRepo"), "error");
      return;
    }
    let sid = activeSessionId;
    if (!sid) {
      try {
        const created = await api.assistantSessionCreate(
          text.slice(0, 20),
          selectedProviderId || null,
        );
        setSessions((prev) => [created, ...prev]);
        setActiveSessionId(created.id);
        sid = created.id;
      } catch (e) {
        app.status(errorTextOf(t, e), "error");
        return;
      }
    }
    setInput("");
    setStreaming(true);
    setStreamingText("");
    try {
      await api.assistantSend(sid, text, selectedProviderId || null);
      await loadSessionDetail(sid);
    } catch (e) {
      setStreaming(false);
      app.status(errorTextOf(t, e), "error");
    }
  };

  const handleApproval = async (
    decision: "approve_once" | "approve_session_safe" | "reject",
  ) => {
    if (!pendingApproval) return;
    try {
      await api.assistantApprove(pendingApproval.approval_id, decision);
      setPendingApproval(null);
    } catch (e) {
      app.status(errorTextOf(t, e), "error");
    }
  };

  const handleRollback = async () => {
    if (!activeSessionId || !rollbackTarget || streaming) return;
    try {
      const notes = await api.assistantRollback(activeSessionId, rollbackTarget);
      await loadSessionDetail(activeSessionId);
      setRollbackTarget("");
      if (notes.length > 0) {
        app.status(t("ai.panel.rollbackNotes", { notes: notes.join("; ") }), "ok");
      } else {
        app.status(t("ai.panel.rollbackOk"), "ok");
      }
    } catch (e) {
      app.status(errorTextOf(t, e), "error");
    }
  };

  const anchorObj = useMemo(() => {
    if (!activeSession?.anchor_json) return null;
    try {
      return JSON.parse(activeSession.anchor_json) as Record<string, unknown>;
    } catch {
      return null;
    }
  }, [activeSession?.anchor_json]);

  const visibleMessages = useMemo(() => {
    return messages.filter((m) => {
      if (displayLevel === "concise") {
        return (m.role === "user" || m.role === "assistant") && !m.is_compacted && m.content.trim() !== "";
      }
      if (displayLevel === "standard") {
        return !m.is_compacted;
      }
      return true;
    });
  }, [messages, displayLevel]);

  if (!repoId) {
    return (
      <div className="panel-body ai-assistant-empty">
        <span className="placeholder">{t("ai.panel.openRepoFirst")}</span>
      </div>
    );
  }

  return (
    <div className="panel-body ai-assistant-panel">
      <div className="ai-toolbar">
        <select
          className="ai-select"
          value={activeSessionId}
          onChange={(e) => {
            setActiveSessionId(e.target.value);
            void loadSessionDetail(e.target.value);
          }}
        >
          {sessions.length === 0 && <option value="">{t("ai.panel.noSession")}</option>}
          {sessions.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </select>
        <button className="menu-item small" onClick={() => void handleNewSession()}>
          {t("ai.panel.newSession")}
        </button>
        <select
          className="ai-select"
          value={selectedProviderId}
          onChange={(e) => setSelectedProviderId(e.target.value)}
          title={t("ai.panel.selectProvider")}
        >
          {providers.length === 0 && <option value="">{t("ai.panel.noProvider")}</option>}
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({p.model})
            </option>
          ))}
        </select>
        <select
          className="ai-select"
          value={displayLevel}
          onChange={(e) => void handleDisplayLevelChange(e.target.value as DisplayLevel)}
          title={t("ai.panel.selectDisplay")}
        >
          <option value="concise">{t("ai.panel.displayConcise")}</option>
          <option value="standard">{t("ai.panel.displayStandard")}</option>
          <option value="detailed">{t("ai.panel.displayDetailed")}</option>
        </select>
      </div>

      {displayLevel !== "concise" && (
        <div className="ai-status-bar">
          <span className="ai-token-pill" title={t("ai.panel.tokenTitle")}>
            {t("ai.panel.contextLabel", { used: contextTokens, limit: triggerTokens })}
          </span>
          <button className="menu-item small" onClick={() => setShowAnchor((v) => !v)}>
            {showAnchor ? t("ai.panel.hideAnchor") : t("ai.panel.showAnchor")}
          </button>
          {checkpoints.length > 0 && (
            <div className="ai-rollback-group">
              <select
                className="ai-select"
                value={rollbackTarget}
                onChange={(e) => setRollbackTarget(e.target.value)}
              >
                <option value="">{t("ai.panel.rollbackPlaceholder", { count: checkpoints.length })}</option>
                {checkpoints.map((cp) => (
                  <option key={cp.id} value={cp.id}>
                    {cp.is_initial ? t("ai.panel.turnInitial") : `Turn ${cp.turn_index} · ${cp.label}`}
                  </option>
                ))}
              </select>
              <button
                className="menu-item small"
                disabled={!rollbackTarget || streaming}
                onClick={() => void handleRollback()}
              >
                {t("ai.panel.rollbackBtn")}
              </button>
            </div>
          )}
        </div>
      )}

      {showAnchor && displayLevel !== "concise" && (
        <div className="ai-anchor-drawer">
          <div className="ai-anchor-title">{t("ai.panel.anchorTitle")}</div>
          <pre className="ai-anchor-pre">
            {anchorObj ? JSON.stringify(anchorObj, null, 2) : "{}"}
          </pre>
        </div>
      )}

      <div className="ai-messages" ref={messagesRef}>
        {visibleMessages.length === 0 && !streaming && (
          <div className="ai-welcome">
            <div className="ai-welcome-title">{t("ai.panel.welcomeTitle")}</div>
            <div className="ai-welcome-sub">{t("ai.panel.welcomeSub")}</div>
          </div>
        )}

        {visibleMessages.map((m) => (
          <AssistantMessageItemView key={m.id} m={m} displayLevel={displayLevel} t={t} />
        ))}

        {streaming && streamingText && (
          <div className="ai-msg ai-msg-assistant">
            <div className="ai-msg-header">
              <span>{t("ai.panel.streaming")}</span>
            </div>
            <div className="ai-msg-body">
              <MarkdownView text={streamingText} />
            </div>
          </div>
        )}

        {pendingApproval && (
          <div className="ai-approval-card">
            <div className="ai-approval-title">
              {t("ai.panel.approvalTitle", {
                risk:
                  pendingApproval.level === "destructive"
                    ? t("ai.panel.riskDestructive")
                    : t("ai.panel.riskWrite"),
              })}
            </div>
            <div className="ai-approval-preview">{pendingApproval.preview}</div>
            <div className="ai-approval-actions">
              <button
                className="menu-item small primary"
                onClick={() => void handleApproval("approve_once")}
              >
                {t("ai.panel.approveOnce")}
              </button>
              {pendingApproval.level !== "destructive" && (
                <button
                  className="menu-item small"
                  onClick={() => void handleApproval("approve_session_safe")}
                >
                  {t("ai.panel.approveSession")}
                </button>
              )}
              <button
                className="menu-item small"
                onClick={() => void handleApproval("reject")}
              >
                {t("ai.panel.reject")}
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="ai-composer">
        <textarea
          className="ai-input"
          rows={2}
          placeholder={t("ai.panel.inputPlaceholder")}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void handleSend();
            }
          }}
        />
        <div className="ai-composer-actions">
          {streaming ? (
            <button
              className="menu-item small"
              onClick={() => void api.assistantCancel(activeSessionId)}
            >
              {t("ai.panel.stop")}
            </button>
          ) : (
            <button
              className="menu-item small primary"
              disabled={!input.trim()}
              onClick={() => void handleSend()}
            >
              {t("ai.panel.send")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
