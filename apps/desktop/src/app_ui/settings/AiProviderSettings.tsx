import { useCallback, useEffect, useState, type JSX } from "react";

import "../panels/aiAssistant.css";
import * as api from "../shared/api";
import { errorTextOf } from "../shared/api/response";
import { SwitchToggle } from "../shared/SwitchToggle";
import { useApp } from "../core/AppContext";
import type { AssistantProviderItem } from "../shared/api/assistant";

interface DraftForm {
  id: string | null;
  name: string;
  protocol: "openai" | "anthropic";
  baseUrl: string;
  model: string;
  summaryModel: string;
  apiKey: string;
  isDefault: boolean;
}

const EMPTY_DRAFT: DraftForm = {
  id: null,
  name: "",
  protocol: "openai",
  baseUrl: "",
  model: "",
  summaryModel: "",
  apiKey: "",
  isDefault: true,
};

export function AiProviderSettings(): JSX.Element {
  const app = useApp();
  const { t } = app;
  const [providers, setProviders] = useState<AssistantProviderItem[]>([]);
  const [draft, setDraft] = useState<DraftForm>(EMPTY_DRAFT);
  const [editing, setEditing] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const list = await api.assistantProviderList();
      setProviders(list);
    } catch {
      /* ignore non-Tauri runtime */
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const fetchModelsFor = async (target: DraftForm) => {
    setFetchingModels(true);
    setTestResult(null);
    try {
      const list = await api.assistantProviderModels({
        providerId: target.id,
        protocol: target.protocol,
        baseUrl: target.baseUrl,
        apiKey: target.apiKey || null,
      });
      setModels(list);
      if (list.length > 0 && (!target.model || !list.includes(target.model))) {
        setDraft((prev) => ({ ...prev, model: list[0] }));
      }
      setTestResult(t("ai.provider.fetchedCount", { count: list.length }));
    } catch (e) {
      const detail = e instanceof Error && e.message ? e.message : errorTextOf(t, e);
      setTestResult(t("ai.provider.fetchFailed", { err: detail }));
    } finally {
      setFetchingModels(false);
    }
  };

  const startNew = () => {
    setDraft({ ...EMPTY_DRAFT, isDefault: providers.length === 0 });
    setModels([]);
    setTestResult(null);
    setEditing(true);
  };

  const startEdit = (p: AssistantProviderItem) => {
    const next: DraftForm = {
      id: p.id,
      name: p.name,
      protocol: p.protocol,
      baseUrl: p.base_url,
      model: p.model,
      summaryModel: p.summary_model ?? "",
      apiKey: "",
      isDefault: p.is_default,
    };
    setDraft(next);
    setModels(p.model ? [p.model] : []);
    setTestResult(null);
    setEditing(true);
    void fetchModelsFor(next);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.assistantProviderSave({
        id: draft.id,
        name: draft.name,
        protocol: draft.protocol,
        baseUrl: draft.baseUrl,
        model: draft.model,
        summaryModel: draft.summaryModel || null,
        apiKey: draft.apiKey || null,
        isDefault: draft.isDefault,
      });
      setEditing(false);
      await reload();
      app.status(t("ai.provider.saved"), "ok");
    } catch (e) {
      app.status(errorTextOf(t, e), "error");
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.assistantProviderTest({
        providerId: draft.id,
        protocol: draft.protocol,
        baseUrl: draft.baseUrl,
        apiKey: draft.apiKey || null,
        model: draft.model,
      });
      setTestResult(t("ai.provider.testOk", { ms: res.latency_ms, reply: res.reply_preview }));
    } catch (e) {
      const detail = e instanceof Error && e.message ? e.message : errorTextOf(t, e);
      setTestResult(t("ai.provider.testFailed", { err: detail }));
    } finally {
      setTesting(false);
    }
  };

  const handleRemove = async (id: string) => {
    try {
      await api.assistantProviderRemove(id);
      await reload();
    } catch (e) {
      app.status(errorTextOf(t, e), "error");
    }
  };

  return (
    <section className="settings-section">
      <div className="ai-provider-header">
        <div className="section-title">{t("ai.provider.sectionTitle")}</div>
        {!editing && (
          <button className="menu-item small" onClick={startNew}>
            {t("ai.provider.add")}
          </button>
        )}
      </div>
      <hr className="settings-divider" />

      {!editing && providers.length === 0 && (
        <div className="ai-provider-empty">{t("ai.provider.empty")}</div>
      )}

      {!editing &&
        providers.map((p) => (
          <div key={p.id} className="ai-provider-row">
            <div className="ai-provider-meta">
              <div className="ai-provider-title">
                <span>{p.name}</span>
                <span className="ai-badge">{p.protocol === "openai" ? "OpenAI" : "Anthropic"}</span>
                {p.is_default && <span className="ai-badge accent">{t("ai.provider.defaultBadge")}</span>}
              </div>
              <div className="ai-provider-sub">
                {p.base_url} · {p.model} · Key: {p.has_key ? p.key_hint : t("ai.provider.keyUnset")}
              </div>
            </div>
            <div className="ai-provider-actions">
              <button className="menu-item small" onClick={() => startEdit(p)}>
                {t("ai.provider.edit")}
              </button>
              <button className="menu-item small" onClick={() => void handleRemove(p.id)}>
                {t("ai.provider.delete")}
              </button>
            </div>
          </div>
        ))}

      {editing && (
        <div className="ai-provider-form">
          <div className="setting-row">
            <span className="setting-label">{t("ai.provider.name")}</span>
            <div className="setting-control">
              <input
                className="setting-input"
                type="text"
                placeholder={t("ai.provider.namePlaceholder")}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </div>
          </div>
          <div className="setting-row">
            <span className="setting-label">{t("ai.provider.protocol")}</span>
            <div className="setting-control">
              <select
                className="setting-input"
                value={draft.protocol}
                onChange={(e) =>
                  setDraft({ ...draft, protocol: e.target.value as "openai" | "anthropic" })
                }
              >
                <option value="openai">{t("ai.provider.protocolOpenai")}</option>
                <option value="anthropic">{t("ai.provider.protocolAnthropic")}</option>
              </select>
            </div>
          </div>
          <div className="setting-row">
            <span className="setting-label">Base URL</span>
            <div className="setting-control">
              <input
                className="setting-input"
                type="text"
                placeholder="https://api.deepseek.com"
                value={draft.baseUrl}
                onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
              />
            </div>
          </div>
          <div className="setting-row">
            <span className="setting-label">{t("ai.provider.apiKey")}</span>
            <div className="setting-control">
              <input
                className="setting-input"
                type="password"
                placeholder={draft.id ? t("ai.provider.apiKeyKeep") : "sk-..."}
                value={draft.apiKey}
                onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
              />
            </div>
          </div>
          <div className="setting-row">
            <span className="setting-label">{t("ai.provider.model")}</span>
            <div className="setting-control ai-model-row">
              <select
                className="setting-input"
                value={draft.model}
                onChange={(e) => setDraft({ ...draft, model: e.target.value })}
              >
                {models.length === 0 && <option value="">{t("ai.provider.fetchFirst")}</option>}
                {draft.model && !models.includes(draft.model) && (
                  <option value={draft.model}>{draft.model}</option>
                )}
                {models.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
              <button
                className="menu-item small"
                disabled={fetchingModels}
                onClick={() => void fetchModelsFor(draft)}
              >
                {fetchingModels ? t("ai.provider.fetching") : t("ai.provider.fetchBtn")}
              </button>
            </div>
          </div>
          <div className="setting-row">
            <span className="setting-label">{t("ai.provider.summaryModel")}</span>
            <div className="setting-control">
              <select
                className="setting-input"
                value={draft.summaryModel}
                onChange={(e) => setDraft({ ...draft, summaryModel: e.target.value })}
              >
                <option value="">{t("ai.provider.summaryReuse")}</option>
                {models.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="setting-row">
            <span className="setting-label">{t("ai.provider.setDefault")}</span>
            <div className="setting-control">
              <SwitchToggle
                checked={draft.isDefault}
                theme={app.theme}
                label={t("ai.provider.setDefault")}
                onChange={(checked) => setDraft({ ...draft, isDefault: checked })}
              />
            </div>
          </div>
          {testResult && <div className="ai-test-result">{testResult}</div>}
          <div className="ai-form-footer">
            <button className="menu-item small" disabled={testing} onClick={() => void handleTest()}>
              {testing ? t("ai.provider.testing") : t("ai.provider.testBtn")}
            </button>
            <button className="menu-item small" onClick={() => setEditing(false)}>
              {t("ai.provider.cancel")}
            </button>
            <button className="menu-item small primary" disabled={saving} onClick={() => void handleSave()}>
              {saving ? t("ai.provider.saving") : t("ai.provider.save")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
