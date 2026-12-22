import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  clampSeekSeconds,
  isSeekKey,
  readMediaDurationMs,
  shouldResetDurationForUrl,
} from "./playerProgress.ts";

describe("playerProgress", () => {
  it("readMediaDurationMs 仅接受有限正数时长", () => {
    assert.equal(readMediaDurationMs(NaN), null);
    assert.equal(readMediaDurationMs(Infinity), null);
    assert.equal(readMediaDurationMs(-1), null);
    assert.equal(readMediaDurationMs(0), null);
    assert.equal(readMediaDurationMs(12.3456), 12346);
  });

  it("shouldResetDurationForUrl 在同 URL 且元素已挂载时保留时长", () => {
    assert.equal(shouldResetDurationForUrl("asset://a.mp4", "asset://a.mp4", true), false);
    assert.equal(shouldResetDurationForUrl("asset://a.mp4", "asset://a.mp4", false), true);
    assert.equal(shouldResetDurationForUrl("asset://b.mp4", "asset://a.mp4", true), true);
    assert.equal(shouldResetDurationForUrl("asset://a.mp4", null, true), true);
  });

  it("clampSeekSeconds 按时长夹紧并拒绝未知时长", () => {
    assert.equal(clampSeekSeconds(5000, 0), null);
    assert.equal(clampSeekSeconds(5000, NaN), null);
    assert.equal(clampSeekSeconds(-100, 10), 0);
    assert.equal(clampSeekSeconds(15000, 10), 10);
    assert.equal(clampSeekSeconds(3500, 10), 3.5);
    assert.equal(clampSeekSeconds(NaN, 10), 0);
  });

  it("isSeekKey 只识别会调整进度条的按键", () => {
    for (const key of [
      "ArrowLeft",
      "ArrowRight",
      "ArrowUp",
      "ArrowDown",
      "Home",
      "End",
      "PageUp",
      "PageDown",
    ]) {
      assert.equal(isSeekKey(key), true, key);
    }
    for (const key of ["Tab", "Shift", "Enter", "Escape", " "]) {
      assert.equal(isSeekKey(key), false, key);
    }
  });
});
