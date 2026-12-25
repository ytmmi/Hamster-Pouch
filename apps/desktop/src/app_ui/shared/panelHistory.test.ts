import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clearPanelHistoryScope,
  MAX_PANEL_HISTORY,
  panelHistoryScopeKey,
  popPanelHistory,
  pushPanelHistory,
  type PanelHistoryState,
} from "./panelHistory.ts";

describe("panelHistory", () => {
  it("同界面内按后进先出回退并跳过当前面板", () => {
    const scope = panelHistoryScopeKey("repo-a", "layer-1");
    let state: PanelHistoryState = {};
    state = pushPanelHistory(state, scope, "repo");
    state = pushPanelHistory(state, scope, "media");
    state = pushPanelHistory(state, scope, "player");

    const r1 = popPanelHistory(state, scope, "player", () => true);
    assert.equal(r1.targetPanelId, "media");

    const r2 = popPanelHistory(r1.state, scope, "media", () => true);
    assert.equal(r2.targetPanelId, "repo");

    const r3 = popPanelHistory(r2.state, scope, "repo", () => true);
    assert.equal(r3.targetPanelId, null);
  });

  it("忽略连续重复并按上限截断最旧记录", () => {
    const scope = panelHistoryScopeKey("repo-a", "layer-1");
    let state: PanelHistoryState = {};
    state = pushPanelHistory(state, scope, "p1");
    state = pushPanelHistory(state, scope, "p1");
    assert.deepEqual(state[scope], ["p1"]);

    for (let i = 0; i < MAX_PANEL_HISTORY + 5; i += 1) {
      state = pushPanelHistory(state, scope, `panel-${i}`);
    }
    assert.equal(state[scope]?.length, MAX_PANEL_HISTORY);
    assert.equal(state[scope]?.[0], "panel-5");
  });

  it("自动跳过已关闭面板并严格隔离不同仓库与界面层", () => {
    const scope1 = panelHistoryScopeKey("repo-a", "layer-1");
    const scope2 = panelHistoryScopeKey("repo-a", "layer-2");
    const scope3 = panelHistoryScopeKey("repo-b", "layer-1");
    let state: PanelHistoryState = {};
    state = pushPanelHistory(state, scope1, "alive");
    state = pushPanelHistory(state, scope1, "closed");
    state = pushPanelHistory(state, scope2, "other-layer");
    state = pushPanelHistory(state, scope3, "other-repo");

    const popped = popPanelHistory(state, scope1, "current", (id) => id !== "closed");
    assert.equal(popped.targetPanelId, "alive");

    const otherLayer = popPanelHistory(popped.state, scope2, "current", () => true);
    assert.equal(otherLayer.targetPanelId, "other-layer");

    const otherRepo = popPanelHistory(otherLayer.state, scope3, "current", () => true);
    assert.equal(otherRepo.targetPanelId, "other-repo");

    const cleared = clearPanelHistoryScope(state, scope1);
    assert.equal(cleared[scope1], undefined);
    assert.deepEqual(cleared[scope2], ["other-layer"]);
  });
});
