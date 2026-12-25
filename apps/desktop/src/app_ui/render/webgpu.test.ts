import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  adapterPreferenceOrder,
  formatGpuRendererLabel,
  requestPreferredAdapter,
  type GpuAdapterLike,
  type GpuLike,
} from "./webgpu.ts";

function fakeAdapter(vendor: string, fallback = false): GpuAdapterLike {
  return {
    info: { vendor, isFallbackAdapter: fallback },
    limits: { maxTextureDimension2D: 8192, maxBufferSize: 1024 * 1024 },
    async requestDevice() {
      throw new Error("not used in unit test");
    },
  };
}

describe("webgpu adapter preference & fallback", () => {
  it("adapterPreferenceOrder 按偏好生成回退序列", () => {
    assert.deepEqual(adapterPreferenceOrder("high_performance"), [
      { powerPreference: "high-performance" },
      { powerPreference: "low-power" },
      undefined,
    ]);
    assert.deepEqual(adapterPreferenceOrder("low_power"), [
      { powerPreference: "low-power" },
      { powerPreference: "high-performance" },
      undefined,
    ]);
    assert.deepEqual(adapterPreferenceOrder("system"), [
      undefined,
      { powerPreference: "high-performance" },
      { powerPreference: "low-power" },
    ]);
  });

  it("requestPreferredAdapter 独显失败时自动回退核显", async () => {
    const calls: unknown[] = [];
    const gpu: GpuLike = {
      getPreferredCanvasFormat: () => "bgra8unorm",
      async requestAdapter(options?: unknown) {
        calls.push(options);
        const opt = options as { powerPreference?: string } | undefined;
        if (opt?.powerPreference === "high-performance") return null;
        if (opt?.powerPreference === "low-power") return fakeAdapter("intel");
        return null;
      },
    };
    const adapter = await requestPreferredAdapter(gpu, "high_performance");
    assert.equal(adapter?.info?.vendor, "intel");
    assert.equal(calls.length, 2);
  });

  it("requestPreferredAdapter 独显返回软件回退时继续选择核显硬件", async () => {
    const gpu: GpuLike = {
      getPreferredCanvasFormat: () => "bgra8unorm",
      async requestAdapter(options?: unknown) {
        const opt = options as { powerPreference?: string } | undefined;
        if (opt?.powerPreference === "high-performance") return fakeAdapter("software", true);
        if (opt?.powerPreference === "low-power") return fakeAdapter("intel", false);
        return null;
      },
    };
    const adapter = await requestPreferredAdapter(gpu, "high_performance");
    assert.equal(adapter?.info?.vendor, "intel");
  });

  it("requestPreferredAdapter 抛错时不崩溃并继续回退", async () => {
    const gpu: GpuLike = {
      getPreferredCanvasFormat: () => "bgra8unorm",
      async requestAdapter(options?: unknown) {
        const opt = options as { powerPreference?: string } | undefined;
        if (opt?.powerPreference === "high-performance") {
          throw new Error("driver crash");
        }
        if (opt?.powerPreference === "low-power") return fakeAdapter("intel");
        return null;
      },
    };
    const adapter = await requestPreferredAdapter(gpu, "high_performance");
    assert.equal(adapter?.info?.vendor, "intel");
  });

  it("requestPreferredAdapter 无任何硬件适配器时退回软件适配器，全部失败返回 null", async () => {
    const softOnly: GpuLike = {
      getPreferredCanvasFormat: () => "bgra8unorm",
      async requestAdapter() {
        return fakeAdapter("warp", true);
      },
    };
    assert.equal((await requestPreferredAdapter(softOnly))?.info?.vendor, "warp");

    const none: GpuLike = {
      getPreferredCanvasFormat: () => "bgra8unorm",
      async requestAdapter() {
        return null;
      },
    };
    assert.equal(await requestPreferredAdapter(none), null);
  });

  it("formatGpuRendererLabel 清洗 ANGLE 渲染器字符串", () => {
    assert.equal(
      formatGpuRendererLabel(
        "ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Laptop GPU (0x000028A0) Direct3D11 vs_5_0 ps_5_0, D3D11)",
      ),
      "NVIDIA GeForce RTX 4060 Laptop GPU",
    );
    assert.equal(
      formatGpuRendererLabel(
        "ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x0000A7A0) Direct3D11 vs_5_0 ps_5_0, D3D11)",
      ),
      "Intel(R) Iris(R) Xe Graphics",
    );
    assert.equal(formatGpuRendererLabel("Apple M3"), "Apple M3");
    assert.equal(formatGpuRendererLabel(""), null);
    assert.equal(formatGpuRendererLabel(null), null);
  });
});
