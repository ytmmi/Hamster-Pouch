import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DEBAND_PRESET_VALUES,
  PLAYER_RANGES,
  QUALITY_PRESET_VALUES,
  clampPlayerNumber,
  formatAudioTrackLabel,
  geometryTransformOf,
  isPlayerAnime4kMode,
  isPlayerDebandPreset,
  isPlayerDownscaler,
  isPlayerFramePacingMode,
  isPlayerGeneralEnhanceMode,
  isPlayerQualityPreset,
  isPlayerSuperResEngine,
  isPlayerUpscaler,
  normalizeRotation,
  videoEnhanceFilterOf,
} from "./playerSettings.ts";

describe("playerSettings", () => {
  it("clamps numbers and falls back to defaults on invalid input", () => {
    assert.equal(clampPlayerNumber(Number.NaN, PLAYER_RANGES.playbackRate), 1);
    assert.equal(clampPlayerNumber(0.1, PLAYER_RANGES.playbackRate), 0.25);
    assert.equal(clampPlayerNumber(10, PLAYER_RANGES.playbackRate), 4);
    assert.equal(clampPlayerNumber(1.33, PLAYER_RANGES.playbackRate), 1.35);
    assert.equal(clampPlayerNumber(250, PLAYER_RANGES.volumeGain), 200);
  });

  it("normalizes rotation to 90-degree steps", () => {
    assert.equal(normalizeRotation(0), 0);
    assert.equal(normalizeRotation(-90), 270);
    assert.equal(normalizeRotation(450), 90);
    assert.equal(normalizeRotation(180), 180);
  });

  it("builds geometry transform with auto scale on 90/270 rotation", () => {
    assert.equal(geometryTransformOf(0, false, false, 1280, 720, 1920, 1080), "none");
    const t90 = geometryTransformOf(90, true, false, 1280, 720, 1920, 1080);
    assert.ok(t90.includes("rotate(90deg)"));
    assert.ok(t90.includes("scale("));
    assert.ok(t90.includes("scaleX(-1)"));
  });

  it("builds GPU CSS filter and SVG sharpen/gamma flags", () => {
    const off = videoEnhanceFilterOf(false, {
      brightness: 120,
      contrast: 110,
      saturation: 120,
      hue: 15,
      gamma: 120,
      sharpen: 40,
    });
    assert.equal(off.cssFilter, "none");
    assert.equal(off.needsSvgFilter, false);

    const on = videoEnhanceFilterOf(
      true,
      { brightness: 105, contrast: 110, saturation: 100, hue: 0, gamma: 120, sharpen: 30 },
      "hp-player-svg-filter",
    );
    assert.ok(on.cssFilter.includes("brightness(105%)"));
    assert.ok(on.cssFilter.includes("contrast(110%)"));
    assert.ok(on.cssFilter.includes("url(#hp-player-svg-filter)"));
    assert.equal(on.needsSvgFilter, true);
  });

  it("formats readable audio track labels", () => {
    const label = formatAudioTrackLabel({
      language: "jpn",
      title: "Japanese 6ch",
      codec: "flac",
      channels: 6,
      channel_layout: "5.1(side)",
    });
    assert.equal(label, "日语 · Japanese 6ch · FLAC 5.1");
  });

  it("validates pipeline preset enums and default high quality values", () => {
    assert.equal(isPlayerQualityPreset("high"), true);
    assert.equal(isPlayerQualityPreset("passthrough"), true);
    assert.equal(isPlayerQualityPreset("invalid"), false);
    assert.equal(isPlayerDebandPreset("medium"), true);
    assert.equal(isPlayerUpscaler("lanczos3"), true);
    assert.equal(isPlayerUpscaler("ewa_lanczos"), true);
    assert.equal(isPlayerDownscaler("mitchell"), true);

    assert.equal(QUALITY_PRESET_VALUES.high.upscaler, "lanczos3");
    assert.equal(QUALITY_PRESET_VALUES.high.downscaler, "mitchell");
    assert.equal(QUALITY_PRESET_VALUES.high.ditherMode, "blue_noise");
    assert.equal(QUALITY_PRESET_VALUES.high.debandIterations, 2);
    assert.equal(QUALITY_PRESET_VALUES.high.framePacingMode, "oversample_auto");
    assert.equal(QUALITY_PRESET_VALUES.high.audioClockSync, true);
    assert.equal(QUALITY_PRESET_VALUES.balanced.framePacingMode, "cadence_lock");
    assert.equal(QUALITY_PRESET_VALUES.balanced.audioClockSync, false);
    assert.equal(QUALITY_PRESET_VALUES.passthrough.framePacingMode, "off");
    assert.equal(isPlayerFramePacingMode("oversample_auto"), true);
    assert.equal(isPlayerFramePacingMode("cadence_lock"), true);
    assert.equal(isPlayerFramePacingMode("off"), true);
    assert.equal(isPlayerFramePacingMode("optical_flow"), false);
    assert.equal(DEBAND_PRESET_VALUES.off.debandGrain, 0);
  });

  it("validates video enhancement enums and ranges", () => {
    assert.equal(isPlayerSuperResEngine("off"), true);
    assert.equal(isPlayerSuperResEngine("anime4k"), true);
    assert.equal(isPlayerSuperResEngine("general"), true);
    assert.equal(isPlayerSuperResEngine("dlss"), false);
    assert.equal(isPlayerAnime4kMode("modeA"), true);
    assert.equal(isPlayerAnime4kMode("modeCA"), true);
    assert.equal(isPlayerAnime4kMode("modeZ"), false);
    assert.equal(isPlayerGeneralEnhanceMode("auto"), true);
    assert.equal(isPlayerGeneralEnhanceMode("fsr"), true);
    assert.equal(isPlayerGeneralEnhanceMode("detail"), true);
    assert.equal(isPlayerGeneralEnhanceMode("unknown"), false);
    assert.equal(PLAYER_RANGES.generalEnhanceStrength.default, 50);
    assert.equal(PLAYER_RANGES.generalEnhanceClarity.default, 20);
  });
});
