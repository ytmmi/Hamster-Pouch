import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  resolvePanelDomTarget,
  shouldHandleTabDoubleClick,
  togglePanelDomFullscreen,
} from "./panelTabFullscreen.ts";

describe("panelTabFullscreen", () => {
  it("过滤标签关闭按钮与交互按钮的双击事件", () => {
    const tabContent = { closest: () => null } as unknown as EventTarget;
    const closeBtn = { closest: () => ({}) } as unknown as EventTarget;
    assert.equal(shouldHandleTabDoubleClick(tabContent), true);
    assert.equal(shouldHandleTabDoubleClick(closeBtn), false);
    assert.equal(shouldHandleTabDoubleClick(null), true);
  });

  it("按 dataset.panelId 安全查找面板外壳元素", () => {
    const target = { dataset: { panelId: "player" } } as unknown as HTMLElement;
    const other = { dataset: { panelId: "media" } } as unknown as HTMLElement;
    const root = {
      querySelectorAll: () => [other, target] as unknown as NodeListOf<Element>,
    };
    assert.equal(resolvePanelDomTarget(root, "player"), target);
    assert.equal(resolvePanelDomTarget(root, "missing"), null);
  });

  it("在未全屏与已全屏之间正确切换 DOM 全屏", async () => {
    let enterCount = 0;
    let exitCount = 0;
    const el = {
      requestFullscreen: async () => {
        enterCount += 1;
      },
      contains: (node: Node | null) => node === (el as unknown as Node),
    };

    const entered = await togglePanelDomFullscreen(el, {
      fullscreenElement: null,
      exitFullscreen: async () => {
        exitCount += 1;
      },
    });
    assert.equal(entered, true);
    assert.equal(enterCount, 1);

    const exited = await togglePanelDomFullscreen(el, {
      fullscreenElement: el as unknown as Element,
      exitFullscreen: async () => {
        exitCount += 1;
      },
    });
    assert.equal(exited, false);
    assert.equal(exitCount, 1);
  });
});
