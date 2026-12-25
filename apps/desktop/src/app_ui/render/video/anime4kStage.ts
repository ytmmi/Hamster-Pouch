/**
 * Anime4K WebGPU 超分/复原阶段封装（基于本地依赖 `anime4k-webgpu`，MIT 协议）。
 *
 * 支持官方 v4.0.1 全部 6 种预设模式（Mode A / B / C / A+A / B+B / C+A）与 ClampHighlights 高光保护。
 * 按 `(mode, clampHighlights, srcW, srcH, dstW, dstH)` 缓存实例；任何初始化或运行时异常
 * 均安全返回 `null`，交由 `videoPipeline.ts` 回退标准缩放，绝不黑屏或崩溃。
 */

import {
  CNNM,
  CNNSoftM,
  CNNSoftVL,
  CNNVL,
  CNNx2M,
  CNNx2VL,
  DenoiseCNNx2VL,
  Downscale,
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

type PresetDesc = ConstructorParameters<typeof ModeA>[0];
type NativeGpuDevice = PresetDesc["device"];
type NativeGpuTexture = PresetDesc["inputTexture"];

function buildUnclampedPipeline(
  mode: VideoAnime4kMode,
  device: NativeGpuDevice,
  inputTexture: NativeGpuTexture,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Anime4KPipeline {
  const pipelines: Anime4KPipeline[] = [];
  let curW = srcW;
  let curH = srcH;
  let tex = inputTexture;

  const push = (stage: Anime4KPipeline) => {
    pipelines.push(stage);
    tex = stage.getOutputTexture();
  };

  const maybeDownscale = () => {
    if (dstW > 1.2 * srcW && dstH > 1.2 * srcH && dstW < 2 * srcW && dstH < 2 * srcH) {
      push(
        new Downscale({
          device,
          inputTexture: tex,
          targetDimensions: { width: dstW, height: dstH },
        }),
      );
      curW = dstW;
      curH = dstH;
    }
    if (dstW > 2.4 * srcW && dstH > 2.4 * srcH && dstW < 4 * srcW && dstH < 4 * srcH) {
      const halfW = Math.ceil(dstW / 2);
      const halfH = Math.ceil(dstH / 2);
      push(
        new Downscale({
          device,
          inputTexture: tex,
          targetDimensions: { width: halfW, height: halfH },
        }),
      );
      curW = halfW;
      curH = halfH;
    }
  };

  const maybeUpscale = (factory: (t: NativeGpuTexture) => Anime4KPipeline) => {
    if (dstW > 1.2 * curW && dstH > 1.2 * curH) {
      push(factory(tex));
      curW *= 2;
      curH *= 2;
    }
  };

  switch (mode) {
    case "modeA":
      push(new CNNVL({ device, inputTexture: tex }));
      maybeUpscale((t) => new CNNx2VL({ device, inputTexture: t }));
      maybeDownscale();
      maybeUpscale((t) => new CNNx2M({ device, inputTexture: t }));
      break;
    case "modeB":
      push(new CNNSoftVL({ device, inputTexture: tex }));
      maybeUpscale((t) => new CNNx2VL({ device, inputTexture: t }));
      maybeDownscale();
      maybeUpscale((t) => new CNNx2M({ device, inputTexture: t }));
      break;
    case "modeC":
      maybeUpscale((t) => new DenoiseCNNx2VL({ device, inputTexture: t }));
      maybeDownscale();
      maybeUpscale((t) => new CNNx2M({ device, inputTexture: t }));
      break;
    case "modeAA":
      push(new CNNVL({ device, inputTexture: tex }));
      maybeUpscale((t) => new CNNx2VL({ device, inputTexture: t }));
      push(new CNNM({ device, inputTexture: tex }));
      maybeDownscale();
      maybeUpscale((t) => new CNNx2M({ device, inputTexture: t }));
      break;
    case "modeBB":
      push(new CNNSoftVL({ device, inputTexture: tex }));
      maybeUpscale((t) => new CNNx2VL({ device, inputTexture: t }));
      maybeDownscale();
      push(new CNNSoftM({ device, inputTexture: tex }));
      maybeUpscale((t) => new CNNx2M({ device, inputTexture: t }));
      break;
    case "modeCA":
      maybeUpscale((t) => new DenoiseCNNx2VL({ device, inputTexture: t }));
      maybeDownscale();
      push(new CNNM({ device, inputTexture: tex }));
      maybeUpscale((t) => new CNNx2M({ device, inputTexture: t }));
      break;
  }

  return {
    updateParam() {
      throw new Error("Preset has no param");
    },
    pass(encoder) {
      for (const stage of pipelines) {
        stage.pass(encoder);
      }
    },
    getOutputTexture() {
      return tex;
    },
  };
}

function buildPresetPipeline(
  mode: VideoAnime4kMode,
  device: unknown,
  inputTexture: unknown,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  clampHighlights: boolean,
): Anime4KPipeline {
  const nativeDevice = device as NativeGpuDevice;
  const nativeInput = inputTexture as NativeGpuTexture;
  if (!clampHighlights) {
    return buildUnclampedPipeline(mode, nativeDevice, nativeInput, srcW, srcH, dstW, dstH);
  }
  // 官方 ModeA..ModeCA 构造函数内部已自带首步 ClampHighlights，开启时直接实例化避免重复执行。
  const desc: PresetDesc = {
    device: nativeDevice,
    inputTexture: nativeInput,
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
  let modePipeline: Anime4KPipeline | null = null;

  const clear = () => {
    stagingTex?.destroy();
    stagingTex = null;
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
          modePipeline = buildPresetPipeline(
            mode,
            device,
            stagingTex,
            srcW,
            srcH,
            dstW,
            dstH,
            clampHighlights,
          );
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
