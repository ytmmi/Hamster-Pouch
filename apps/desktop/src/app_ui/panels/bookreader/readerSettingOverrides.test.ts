import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { reconcileReaderOverrides } from "./readerSettingOverrides.ts";

describe("reconcileReaderOverrides", () => {
  it("retains override while persisted value is stale", () => {
    const persisted = { zhConvert: "none", fontSize: 16 };
    const overrides = { zhConvert: "s2t" };
    const res = reconcileReaderOverrides(persisted, overrides, {}, new Map());
    assert.equal(res, null);
  });

  it("clears override once persisted value catches up and no write is pending", () => {
    const persisted = { zhConvert: "s2t", fontSize: 16 };
    const overrides = { zhConvert: "s2t" };
    const res = reconcileReaderOverrides(persisted, overrides, {}, new Map());
    assert.deepEqual(res, {});
  });

  it("retains override when write is still pending or timer active even if values match", () => {
    const persisted = { zhConvert: "s2t", fontSize: 16 };
    const overrides = { zhConvert: "s2t" };
    assert.equal(
      reconcileReaderOverrides(persisted, overrides, { zhConvert: "s2t" }, new Map()),
      null,
    );
    assert.equal(
      reconcileReaderOverrides(persisted, overrides, {}, new Map([["zhConvert", 1]])),
      null,
    );
  });
});
