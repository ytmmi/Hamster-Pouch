import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  needsGpuPipeline,
  resolveGeneralEnhancePlan,
} from "./enhancePlan.ts";

describe("generalEnhanceStage pure helpers", () => {
  it("needsGpuPipeline 在直通档且开启增强时自动激活 WebGPU 管线", () => {
    assert.equal(needsGpuPipeline({ qualityPreset: "passthrough", superResEngine: "off" }), false);
    assert.equal(needsGpuPipeline({ qualityPreset: "passthrough", superResEngine: "anime4k" }), true);
    assert.equal(needsGpuPipeline({ qualityPreset: "passthrough", superResEngine: "general" }), true);
    assert.equal(needsGpuPipeline({ qualityPreset: "high", superResEngine: "off" }), true);
  });

  it("resolveGeneralEnhancePlan 在 auto/fsr/detail 与放大/等比/缩小下正确路由", () => {
    const autoUp = resolveGeneralEnhancePlan("auto", 1280, 720, 1920, 1080, 50, 20);
    assert.equal(autoUp.kind, "fsr_easu_rcas");
    assert.equal(autoUp.usesEasu, true);
    assert.equal(autoUp.label, "FSR 1.0 (EASU+RCAS)");

    const autoNative = resolveGeneralEnhancePlan("auto", 1920, 1080, 1920, 1080, 50, 20);
    assert.equal(autoNative.kind, "adaptive_sharpen");
    assert.equal(autoNative.usesEasu, false);

    const fsrDown = resolveGeneralEnhancePlan("fsr", 3840, 2160, 1920, 1080, 60, 10);
    assert.equal(fsrDown.kind, "fsr_rcas");
    assert.equal(fsrDown.label, "FSR RCAS");

    const fsrUp = resolveGeneralEnhancePlan("fsr", 1280, 720, 2560, 1440, 120, -10);
    assert.equal(fsrUp.kind, "fsr_easu_rcas");
    assert.equal(fsrUp.strengthNorm, 1);
    assert.equal(fsrUp.clarityNorm, 0);

    const detailUp = resolveGeneralEnhancePlan("detail", 1280, 720, 1920, 1080, 40, 30);
    assert.equal(detailUp.kind, "adaptive_sharpen");
    assert.equal(detailUp.usesEasu, false);
    assert.equal(detailUp.strengthNorm, 0.4);
    assert.equal(detailUp.clarityNorm, 0.3);
  });
});
