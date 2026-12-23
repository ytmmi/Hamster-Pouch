import assert from "node:assert/strict";
import test from "node:test";

import {
  computeVideoDrawRect,
  evalCatmullRomWeight,
  evalHermiteWeight,
  evalLanczosWeight,
  evalMitchellWeight,
  generateBlueNoise64,
} from "./math.ts";

test("computeVideoDrawRect detects upscale, downscale, and native correctly", () => {
  const up = computeVideoDrawRect(3840, 2160, 1920, 1080, "contain", 0);
  assert.equal(up.direction, "upscale");
  assert.equal(up.width, 3840);
  assert.equal(up.height, 2160);

  const down = computeVideoDrawRect(1280, 720, 3840, 2160, "contain", 0);
  assert.equal(down.direction, "downscale");
  assert.equal(down.width, 1280);
  assert.equal(down.height, 720);

  const native = computeVideoDrawRect(1920, 1080, 1920, 1080, "contain", 0);
  assert.equal(native.direction, "native");

  const letterbox = computeVideoDrawRect(1920, 1080, 1080, 1920, "contain", 0);
  assert.equal(letterbox.height, 1080);
  assert.ok(letterbox.width < 1920);
  assert.ok(letterbox.x > 0);
});

test("computeVideoDrawRect respects rotation", () => {
  const r90 = computeVideoDrawRect(1080, 1920, 1920, 1080, "contain", 90);
  assert.equal(r90.width, 1080);
  assert.equal(r90.height, 1920);
  assert.equal(r90.direction, "native");
});

test("resampling kernels are symmetric and preserve DC gain", () => {
  const checkDc = (fn: (x: number) => number, radius: number) => {
    for (const frac of [0, 0.2, 0.37, 0.5]) {
      let sum = 0;
      for (let i = -radius; i <= radius; i += 1) {
        sum += fn(i - frac);
      }
      assert.ok(Math.abs(sum - 1) < 0.03, `DC gain drifted for frac=${frac}: ${sum}`);
    }
    assert.ok(Math.abs(fn(0.42) - fn(-0.42)) < 1e-12);
  };

  checkDc((x) => evalLanczosWeight(x, 2), 2);
  checkDc((x) => evalLanczosWeight(x, 3), 3);
  checkDc((x) => evalMitchellWeight(x), 2);
  checkDc(evalCatmullRomWeight, 2);
  checkDc(evalHermiteWeight, 1);
});

test("generateBlueNoise64 produces zero-bias uniform distribution", () => {
  const lut = generateBlueNoise64();
  assert.equal(lut.length, 64 * 64);
  let sum = 0;
  let min = 1;
  let max = 0;
  for (let i = 0; i < lut.length; i += 1) {
    const v = lut[i];
    assert.ok(v >= 0 && v < 1);
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const mean = sum / lut.length;
  assert.ok(Math.abs(mean - 0.5) < 1e-5, `unexpected mean: ${mean}`);
  assert.ok(min < 0.001 && max > 0.999);
});
