/**
 * Anime4K WebGPU 超分/复原阶段封装（基于本地依赖 `anime4k-webgpu`，MIT 协议）。
 *
 * 支持官方 v4.0.1 全部 6 种预设模式（Mode A / B / C / A+A / B+B / C+A）与 ClampHighlights 高光保护。
 * 按 `(mode, clampHighlights, srcW, srcH, dstW, dstH)` 缓存实例；任何初始化或运行时异常
 * 均安全返回 `null`，交由 `videoPipeline.ts` 回退标准缩放，绝不黑屏或崩溃。
 */

import {
  ClampHighlights,
  ModeA,
  ModeAA,
  ModeB,
  ModeBB,
  ModeC,
  ModeCA,
  type Anime4KPipeline,
} from "anime4k-webgpu";

import type { GpuCommandEncoderLike, GpuDeviceLike, GpuTextureLike } from "../webgpu";
import type { VideoAnime4kMode } from "./types";

const TEX_USAGE_ANIME4K_IN = 0x04 | 0x08 | 0x02; // TEXTURE_BINDING | STORAGE_BINDING | COPY_DST

const MODE_LABELS: Readonly<Record<VideoAnime4kMode, string>> = {
  modeA: "Anime4K Mode A",
  modeB: "Anime4K Mode B",
  modeC: "Anime4K Mode C",
  modeAA: "Anime4K Mode A+A",
  modeBB: "Anime4K Mode B+B",
  modeCA: "Anime4K Mode C+A",
};

export function anime4kLabelOf(mode: VideoAnime4kMode): string {
  return MODE_LABELS[mode];
}

export interface Anime4kStage {
  encode(
    encoder: GpuCommandEncoderLike,
    inputTex: GpuTextureLike,
    srcW: number,
    srcH: number,
    dstW: number,
    dstH: number,
    mode: VideoAnime4kMode,
    clampHighlights: boolean,
  ): GpuTextureLike | null;
  destroy(): void;
}

function buildPresetPipeline(
  mode: VideoAnime4kMode,
  device: unknown,
  inputTexture: unknown,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Anime4KPipeline {
  const desc = {
    device: device as ConstructorParameters<typeof ModeA>[0]["device"],
    inputTexture: inputTexture as ConstructorParameters<typeof ModeA>[0]["inputTexture"],
    nativeDimensions: { width: srcW, height: srcH },
    targetDimensions: { width: dstW, height: dstH },
  };
  switch (mode) {
    case "modeA":
      return new ModeA(desc);
    case "modeB":
      return new ModeB(desc);
    case "modeC":
      return new ModeC(desc);
    case "modeAA":
      return new ModeAA(desc);
    case "modeBB":
      return new ModeBB(desc);
    case "modeCA":
      return new ModeCA(desc);
  }
}

export function createAnime4kStage(device: GpuDeviceLike): Anime4kStage {
  let cacheKey = "";
  let disabledReason: string | null = null;
  let stagingTex: GpuTextureLike | null = null;
  let clampPipeline: Anime4KPipeline | null = null;
  let modePipeline: Anime4KPipeline | null = null;

  const clear = () => {
    stagingTex?.destroy();
    stagingTex = null;
    clampPipeline = null;
    modePipeline = null;
    cacheKey = "";
  };

  return {
    encode(encoder, inputTex, srcW, srcH, dstW, dstH, mode, clampHighlights) {
      if (disabledReason) return null;
      if (typeof encoder.copyTextureToTexture !== "function") {
        disabledReason = "no-copy-tex-to-tex";
        return null;
      }
      if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0) return null;

      const nextKey = `${mode}|${clampHighlights ? 1 : 0}|${srcW}x${srcH}|${dstW}x${dstH}`;
      if (nextKey !== cacheKey || !stagingTex || !modePipeline) {
        clear();
        try {
          stagingTex = device.createTexture({
            size: [srcW, srcH, 1],
            format: "rgba16float",
            usage: TEX_USAGE_ANIME4K_IN,
          });
          let pipelineInput: unknown = stagingTex;
          if (clampHighlights) {
            clampPipeline = new ClampHighlights({
              device: device as ConstructorParameters<typeof ClampHighlights>[0]["device"],
              inputTexture: stagingTex as ConstructorParameters<typeof ClampHighlights>[0]["inputTexture"],
            });
            pipelineInput = clampPipeline.getOutputTexture();
          }
          modePipeline = buildPresetPipeline(mode, device, pipelineInput, srcW, srcH, dstW, dstH);
          cacheKey = nextKey;
        } catch (err) {
          disabledReason = err instanceof Error ? err.message : "anime4k-init-failed";
          clear();
          return null;
        }
      }

      try {
        encoder.copyTextureToTexture(
          { texture: inputTex },
          { texture: stagingTex },
          [srcW, srcH, 1],
        );
        if (clampPipeline) {
          clampPipeline.pass(encoder as unknown as Parameters<Anime4KPipeline["pass"]>[0]);
        }
        modePipeline.pass(encoder as unknown as Parameters<Anime4KPipeline["pass"]>[0]);
        return modePipeline.getOutputTexture() as unknown as GpuTextureLike;
      } catch (err) {
        disabledReason = err instanceof Error ? err.message : "anime4k-pass-failed";
        clear();
        return null;
      }
    },
    destroy() {
      clear();
      disabledReason = null;
    },
  };
}
