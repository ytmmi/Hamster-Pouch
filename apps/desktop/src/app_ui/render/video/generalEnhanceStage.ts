/**
 * 通用视频增强阶段（纯 WGSL，零外部权重，兼容核显到独显）：
 * - AMD FidelityFX FSR 1.0：12-tap EASU 上采样 + 5-tap RCAS 对比度自适应锐化；
 * - bacondither 风格 Adaptive Sharpen + 温和局部微对比度（Clarity）。
 *
 * 同时导出纯函数 `needsGpuPipeline` 与 `resolveGeneralEnhancePlan` 供单元测试与 `videoPipeline.ts` 共用。
 */

import type {
  GpuBufferLike,
  GpuCommandEncoderLike,
  GpuDeviceLike,
  GpuRenderPipelineLike,
  GpuTextureLike,
} from "../webgpu";
import { ADAPTIVE_SHARPEN_WGSL } from "./shaders/adaptiveSharpen.wgsl";
import { FSR_EASU_WGSL, FSR_RCAS_WGSL } from "./shaders/fsr.wgsl";

export {
  needsGpuPipeline,
  resolveGeneralEnhancePlan,
  type GeneralEnhancePlan,
  type GeneralEnhancePlanKind,
} from "./enhancePlan";

const BUFFER_UNIFORM_DST = 0x0040 | 0x0008;
const TEX_USAGE_INTERMEDIATE = 0x04 | 0x10; // TEXTURE_BINDING | RENDER_ATTACHMENT

export interface GeneralEnhanceStage {
  encodeEasuRcas(
    encoder: GpuCommandEncoderLike,
    inputTex: GpuTextureLike,
    sampler: unknown,
    srcW: number,
    srcH: number,
    dstW: number,
    dstH: number,
    strengthNorm: number,
  ): GpuTextureLike | null;
  encodeRcas(
    encoder: GpuCommandEncoderLike,
    inputTex: GpuTextureLike,
    sampler: unknown,
    width: number,
    height: number,
    strengthNorm: number,
  ): GpuTextureLike | null;
  encodeAdaptiveSharpen(
    encoder: GpuCommandEncoderLike,
    inputTex: GpuTextureLike,
    sampler: unknown,
    width: number,
    height: number,
    strengthNorm: number,
    clarityNorm: number,
  ): GpuTextureLike | null;
  destroy(): void;
}

export function createGeneralEnhanceStage(
  device: GpuDeviceLike,
  interFmt: "rgba16float" | "rgba8unorm",
): GeneralEnhanceStage {
  let pEasu: GpuRenderPipelineLike | null = null;
  let pRcas: GpuRenderPipelineLike | null = null;
  let pAdaptive: GpuRenderPipelineLike | null = null;

  let uEasu: GpuBufferLike | null = null;
  let uRcas: GpuBufferLike | null = null;
  let uAdaptive: GpuBufferLike | null = null;

  let texA: GpuTextureLike | null = null;
  let texB: GpuTextureLike | null = null;
  let allocW = 0;
  let allocH = 0;

  const easuData = new Float32Array(4);
  const rcasData = new Float32Array(4);
  const adaptiveData = new Float32Array(4);

  const ensureTargets = (w: number, h: number): boolean => {
    if (texA && texB && allocW === w && allocH === h) return true;
    texA?.destroy();
    texB?.destroy();
    texA = device.createTexture({ size: [w, h, 1], format: interFmt, usage: TEX_USAGE_INTERMEDIATE });
    texB = device.createTexture({ size: [w, h, 1], format: interFmt, usage: TEX_USAGE_INTERMEDIATE });
    allocW = w;
    allocH = h;
    return true;
  };

  const ensurePipelines = () => {
    if (pEasu && pRcas && pAdaptive) return true;
    const mEasu = device.createShaderModule({ code: FSR_EASU_WGSL });
    const mRcas = device.createShaderModule({ code: FSR_RCAS_WGSL });
    const mAdaptive = device.createShaderModule({ code: ADAPTIVE_SHARPEN_WGSL });
    pEasu = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: mEasu, entryPoint: "vs" },
      fragment: { module: mEasu, entryPoint: "fs", targets: [{ format: interFmt }] },
      primitive: { topology: "triangle-list" },
    });
    pRcas = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: mRcas, entryPoint: "vs" },
      fragment: { module: mRcas, entryPoint: "fs", targets: [{ format: interFmt }] },
      primitive: { topology: "triangle-list" },
    });
    pAdaptive = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: mAdaptive, entryPoint: "vs" },
      fragment: { module: mAdaptive, entryPoint: "fs", targets: [{ format: interFmt }] },
      primitive: { topology: "triangle-list" },
    });
    uEasu = device.createBuffer({ size: 16, usage: BUFFER_UNIFORM_DST });
    uRcas = device.createBuffer({ size: 16, usage: BUFFER_UNIFORM_DST });
    uAdaptive = device.createBuffer({ size: 16, usage: BUFFER_UNIFORM_DST });
    return true;
  };

  return {
    encodeEasuRcas(encoder, inputTex, sampler, srcW, srcH, dstW, dstH, strengthNorm) {
      if (!ensurePipelines() || !ensureTargets(dstW, dstH) || !pEasu || !pRcas || !uEasu || !uRcas || !texA || !texB) {
        return null;
      }
      easuData[0] = srcW;
      easuData[1] = srcH;
      easuData[2] = dstW;
      easuData[3] = dstH;
      device.queue.writeBuffer(uEasu, 0, easuData);

      const bgEasu = device.createBindGroup({
        layout: pEasu.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: inputTex.createView() },
          { binding: 1, resource: sampler },
          { binding: 2, resource: { buffer: uEasu } },
        ],
      });
      const passEasu = encoder.beginRenderPass({
        colorAttachments: [{ view: texA.createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
      });
      passEasu.setPipeline(pEasu);
      passEasu.setBindGroup(0, bgEasu);
      passEasu.draw(3);
      passEasu.end();

      rcasData[0] = dstW;
      rcasData[1] = dstH;
      rcasData[2] = Math.max(0.05, strengthNorm * 1.15);
      rcasData[3] = 0;
      device.queue.writeBuffer(uRcas, 0, rcasData);

      const bgRcas = device.createBindGroup({
        layout: pRcas.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: texA.createView() },
          { binding: 1, resource: sampler },
          { binding: 2, resource: { buffer: uRcas } },
        ],
      });
      const passRcas = encoder.beginRenderPass({
        colorAttachments: [{ view: texB.createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
      });
      passRcas.setPipeline(pRcas);
      passRcas.setBindGroup(0, bgRcas);
      passRcas.draw(3);
      passRcas.end();
      return texB;
    },
    encodeRcas(encoder, inputTex, sampler, width, height, strengthNorm) {
      if (!ensurePipelines() || !ensureTargets(width, height) || !pRcas || !uRcas || !texB) {
        return null;
      }
      rcasData[0] = width;
      rcasData[1] = height;
      rcasData[2] = Math.max(0.05, strengthNorm * 1.15);
      rcasData[3] = 0;
      device.queue.writeBuffer(uRcas, 0, rcasData);

      const bg = device.createBindGroup({
        layout: pRcas.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: inputTex.createView() },
          { binding: 1, resource: sampler },
          { binding: 2, resource: { buffer: uRcas } },
        ],
      });
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: texB.createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
      });
      pass.setPipeline(pRcas);
      pass.setBindGroup(0, bg);
      pass.draw(3);
      pass.end();
      return texB;
    },
    encodeAdaptiveSharpen(encoder, inputTex, sampler, width, height, strengthNorm, clarityNorm) {
      if (!ensurePipelines() || !ensureTargets(width, height) || !pAdaptive || !uAdaptive || !texB) {
        return null;
      }
      adaptiveData[0] = width;
      adaptiveData[1] = height;
      adaptiveData[2] = strengthNorm;
      adaptiveData[3] = clarityNorm;
      device.queue.writeBuffer(uAdaptive, 0, adaptiveData);

      const bg = device.createBindGroup({
        layout: pAdaptive.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: inputTex.createView() },
          { binding: 1, resource: sampler },
          { binding: 2, resource: { buffer: uAdaptive } },
        ],
      });
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: texB.createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
      });
      pass.setPipeline(pAdaptive);
      pass.setBindGroup(0, bg);
      pass.draw(3);
      pass.end();
      return texB;
    },
    destroy() {
      texA?.destroy();
      texB?.destroy();
      texA = null;
      texB = null;
      allocW = 0;
      allocH = 0;
      uEasu?.destroy();
      uRcas?.destroy();
      uAdaptive?.destroy();
      uEasu = null;
      uRcas = null;
      uAdaptive = null;
      pEasu = null;
      pRcas = null;
      pAdaptive = null;
    },
  };
}
