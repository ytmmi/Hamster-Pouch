import assert from "node:assert/strict";
import { test } from "node:test";

import { computeSubmenuMaxHeight } from "./useViewportMaxHeight.ts";

test("computeSubmenuMaxHeight subtracts top offset and bottom margin", () => {
  assert.equal(computeSubmenuMaxHeight(60, 800, 12, 120), 728);
  assert.equal(computeSubmenuMaxHeight(100, 600, 16, 120), 484);
});

test("computeSubmenuMaxHeight clamps to minimum height near bottom edge", () => {
  assert.equal(computeSubmenuMaxHeight(780, 800, 12, 120), 120);
  assert.equal(computeSubmenuMaxHeight(900, 800, 12, 100), 100);
});

test("computeSubmenuMaxHeight floors fractional pixels", () => {
  assert.equal(computeSubmenuMaxHeight(40.7, 500.9, 12, 120), 448);
});
