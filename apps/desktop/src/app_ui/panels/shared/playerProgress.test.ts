import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildRemuxUrl,
  clampSeekSeconds,
  isSeekKey,
  readMediaDurationMs,
  shouldDeferAutoPlay,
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

  it("buildRemuxUrl 正确填充参数并仅在负向偏移时追加 aoffset", () => {
    const tpl = "http://127.0.0.1:9/m/t/remux/f?client=c&audio={audio}&start={start}&mode={mode}";
    assert.equal(
      buildRemuxUrl(tpl, 1, 12.3456, "copy"),
      "http://127.0.0.1:9/m/t/remux/f?client=c&audio=1&start=12.346&mode=copy",
    );
    assert.equal(
      buildRemuxUrl(tpl, 0, -5, "transcode", -0.25),
      "http://127.0.0.1:9/m/t/remux/f?client=c&audio=0&start=0.000&mode=transcode&aoffset=-0.250",
    );
    assert.equal(
      buildRemuxUrl(tpl, 0, 1, "copy", 0.5),
      "http://127.0.0.1:9/m/t/remux/f?client=c&audio=0&start=1.000&mode=copy",
    );
    assert.equal(
      buildRemuxUrl(tpl, 0, 1, "copy", -9),
      "http://127.0.0.1:9/m/t/remux/f?client=c&audio=0&start=1.000&mode=copy&aoffset=-2.000",
    );
  });

  it("shouldDeferAutoPlay 仅在元数据尚未就绪时挂起自动播放", () => {
    assert.equal(shouldDeferAutoPlay(0), true);
    assert.equal(shouldDeferAutoPlay(1), false);
    assert.equal(shouldDeferAutoPlay(4), false);
  });
});
