import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classNames } from "./classNames.ts";

describe("classNames", () => {
  it("joins truthy class names and ignores falsy values", () => {
    assert.equal(classNames("btn", false && "active", null, undefined, "", "primary"), "btn primary");
  });
});
