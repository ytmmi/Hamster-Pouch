import assert from "node:assert/strict";
import { test } from "node:test";

import {
  PANEL_TAB_GROUP_COLORS,
  patchGroupKeepForegroundOnCollapse,
  pickNextTabGroupColor,
  resolveTabGroupColor,
} from "./panelTabGroups.ts";

test("resolveTabGroupColor resolves palette id and passes through CSS literals", () => {
  assert.equal(resolveTabGroupColor("blue"), "#3b82f6");
  assert.equal(resolveTabGroupColor("rose"), "#f43f5e");
  assert.equal(resolveTabGroupColor("#123456"), "#123456");
  assert.equal(resolveTabGroupColor(undefined), PANEL_TAB_GROUP_COLORS[0].value);
});

test("pickNextTabGroupColor selects first unused palette id", () => {
  assert.equal(pickNextTabGroupColor([]), "blue");
  assert.equal(pickNextTabGroupColor(["blue", "violet"]), "emerald");
  const all = PANEL_TAB_GROUP_COLORS.map((c) => c.id);
  assert.equal(pickNextTabGroupColor(all), "blue");
});

test("patchGroupKeepForegroundOnCollapse neutralizes _handleGroupCollapse and handles invalid inputs", () => {
  let switched = false;
  const fakeGroup = {
    model: {
      activePanel: "media",
      _handleGroupCollapse() {
        switched = true;
        this.activePanel = "other";
      },
    },
  };
  assert.equal(patchGroupKeepForegroundOnCollapse(fakeGroup), true);
  fakeGroup.model._handleGroupCollapse();
  assert.equal(switched, false);
  assert.equal(fakeGroup.model.activePanel, "media");

  assert.equal(patchGroupKeepForegroundOnCollapse(null), false);
  assert.equal(patchGroupKeepForegroundOnCollapse({}), false);
  assert.equal(patchGroupKeepForegroundOnCollapse({ model: {} }), false);
});
