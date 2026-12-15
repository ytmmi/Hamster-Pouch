import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeDeclaredValue } from "./settingValue.ts";

describe("normalizeDeclaredValue", () => {
  it("normalizes switch and checkbox booleans and string booleans", () => {
    const spec = { kind: "switch", default: false };
    assert.equal(normalizeDeclaredValue(spec, true), true);
    assert.equal(normalizeDeclaredValue(spec, "true"), true);
    assert.equal(normalizeDeclaredValue(spec, "false"), false);
    assert.equal(normalizeDeclaredValue(spec, "invalid"), false);
  });

  it("normalizes numberInput and slider with finite numbers or numeric strings", () => {
    const spec = { kind: "slider", default: 10 };
    assert.equal(normalizeDeclaredValue(spec, 42), 42);
    assert.equal(normalizeDeclaredValue(spec, "3.5"), 3.5);
    assert.equal(normalizeDeclaredValue(spec, ""), 10);
    assert.equal(normalizeDeclaredValue(spec, Number.NaN), 10);
  });

  it("validates select against declared options and rejects invalid defaults", () => {
    const validSpec = {
      kind: "select",
      default: "a",
      options: [{ value: "a" }, { value: "b" }],
    };
    assert.equal(normalizeDeclaredValue(validSpec, "b"), "b");
    assert.equal(normalizeDeclaredValue(validSpec, "c"), "a");

    const brokenSpec = {
      kind: "select",
      default: "missing",
      options: [{ value: "a" }],
    };
    assert.equal(normalizeDeclaredValue(brokenSpec, "c"), undefined);
  });

  it("returns undefined for unknown kind", () => {
    assert.equal(normalizeDeclaredValue({ kind: "unknown", default: 1 }, 2), undefined);
  });
});
