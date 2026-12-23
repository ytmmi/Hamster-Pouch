import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeAudioClockRate,
  createFramePacer,
  snapDisplayHz,
  snapNominalFps,
} from "./framePacer.ts";

describe("framePacer pure helpers", () => {
  it("snaps 22fps dips to probed 24fps and recognizes NTSC cadences", () => {
    assert.ok(Math.abs(snapNominalFps(22.1, 24) - 24) < 0.001);
    assert.ok(Math.abs(snapNominalFps(23.96, null) - 23.976023976) < 0.0001);
    assert.ok(Math.abs(snapNominalFps(59.9, null) - 59.94005994) < 0.0001);
    assert.equal(snapDisplayHz(119.8), 120);
    assert.equal(snapDisplayHz(59.94), 60);
    assert.equal(snapDisplayHz(143.9), 144);
  });

  it("computes audio clock micro-sync within ±0.1% and respects non-1x user rates", () => {
    const sync120 = computeAudioClockRate(1, 23.976023976, 120, true);
    assert.ok(Math.abs(sync120.rate - 1.001) < 0.0002);
    assert.ok(Math.abs(sync120.deltaPct - 0.1) < 0.02);

    const noSync25 = computeAudioClockRate(1, 25, 60, true);
    assert.equal(noSync25.rate, 1);
    assert.equal(noSync25.deltaPct, 0);

    const userFast = computeAudioClockRate(1.5, 23.976023976, 120, true);
    assert.equal(userFast.rate, 1.5);
    assert.equal(userFast.deltaPct, 0);

    const disabled = computeAudioClockRate(1, 23.976023976, 120, false);
    assert.equal(disabled.rate, 1);
    assert.equal(disabled.deltaPct, 0);
  });
});

describe("createFramePacer", () => {
  it("auto-bypasses oversample_auto on low-jitter 24fps @ 120Hz", () => {
    const pacer = createFramePacer(24);
    const frameStep = 1000 / 24;
    const rafStep = 1000 / 120;

    for (let i = 1; i <= 6; i += 1) {
      pacer.sampleDisplayTick(i * rafStep, "oversample_auto", 1, true);
    }

    for (let i = 0; i < 6; i += 1) {
      const t = 100 + i * frameStep;
      pacer.onVideoFrame(t, i / 24, 24, 1);
    }

    const sample = pacer.sampleDisplayTick(100 + 5 * frameStep + 4, "oversample_auto", 1, true);
    assert.equal(sample.displayHz, 120);
    assert.equal(sample.pacingState, "bypass");
    assert.equal(sample.mixAlpha, 1);
  });

  it("exits bypass during 22->24fps gap stall and aligns boundary", () => {
    const pacer = createFramePacer(24);
    const rafStep = 1000 / 120;
    for (let i = 1; i <= 6; i += 1) {
      pacer.sampleDisplayTick(i * rafStep, "oversample_auto", 1, false);
    }
    const frameStep = 1000 / 24;
    for (let i = 0; i < 5; i += 1) {
      pacer.onVideoFrame(100 + i * frameStep, i / 24, 24, 1);
    }
    const stallTime = 100 + 4 * frameStep + 56;
    const sample = pacer.sampleDisplayTick(stallTime, "oversample_auto", 1, false);
    assert.notEqual(sample.pacingState, "bypass");
  });

  it("produces fractional blending only on straddling VSync ticks for 23.976 @ 60Hz", () => {
    const pacer = createFramePacer(23.976);
    const rafStep = 1000 / 60;
    for (let i = 1; i <= 6; i += 1) {
      pacer.sampleDisplayTick(i * rafStep, "oversample_auto", 1, false);
    }

    const frameStep = 1000 / 23.976023976;
    pacer.onVideoFrame(100, 0, 23.976, 1);
    pacer.onVideoFrame(100 + frameStep, 1 / 23.976, 23.976, 1);

    const straddle = pacer.sampleDisplayTick(100 + frameStep - 8, "oversample_auto", 1, false);
    assert.equal(straddle.pacingState, "blending");
    assert.ok(straddle.mixAlpha > 0 && straddle.mixAlpha < 1);

    const afterEdge = pacer.sampleDisplayTick(100 + frameStep + 10, "oversample_auto", 1, false);
    assert.equal(afterEdge.pacingState, "locked");
    assert.equal(afterEdge.mixAlpha, 1);
  });

  it("keeps mixAlpha strictly binary in cadence_lock mode", () => {
    const pacer = createFramePacer(23.976);
    const rafStep = 1000 / 60;
    for (let i = 1; i <= 6; i += 1) {
      pacer.sampleDisplayTick(i * rafStep, "cadence_lock", 1, false);
    }
    const frameStep = 1000 / 23.976;
    pacer.onVideoFrame(100, 0, 23.976, 1);
    pacer.onVideoFrame(100 + frameStep, 1 / 23.976, 23.976, 1);

    for (let offset = -25; offset <= 25; offset += 5) {
      const sample = pacer.sampleDisplayTick(100 + frameStep + offset, "cadence_lock", 1, false);
      assert.equal(sample.pacingState, "locked");
      assert.ok(sample.mixAlpha === 0 || sample.mixAlpha === 1);
    }
  });

  it("clears previous frame history on reset()", () => {
    const pacer = createFramePacer(24);
    const rafStep = 1000 / 60;
    for (let i = 1; i <= 6; i += 1) {
      pacer.sampleDisplayTick(i * rafStep, "oversample_auto", 1, false);
    }
    pacer.onVideoFrame(100, 10, 24, 1);
    pacer.onVideoFrame(141.7, 10.0417, 24, 1);
    pacer.reset(24);
    pacer.onVideoFrame(500, 120, 24, 1);

    const sample = pacer.sampleDisplayTick(495, "oversample_auto", 1, false);
    assert.equal(sample.mixAlpha, 1);
    assert.notEqual(sample.pacingState, "blending");
  });
});