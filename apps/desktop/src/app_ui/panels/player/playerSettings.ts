/**
 * 媒体播放器设置模型、取值范围、预设、几何与增强滤镜纯函数（无 React / Tauri 依赖）。
 */

export type PlayerAspectRatio = "contain" | "cover" | "fill" | "16:9" | "4:3" | "original";
export type PlayerEnhancePreset = "default" | "cinema" | "anime" | "eyeCare";
export type PlayerEqPreset = "default" | "vocal" | "cinema" | "bass" | "bright";
export type PlayerRotation = 0 | 90 | 180 | 270;
export type PlayerRailSectionKey =
  | "playback"
  | "enhance"
  | "pipeline"
  | "video"
  | "audio"
  | "subtitle"
  | "stats";

export type PlayerSuperResEngine = "off" | "anime4k" | "general";
export type PlayerAnime4kMode = "modeA" | "modeB" | "modeC" | "modeAA" | "modeBB" | "modeCA";
export type PlayerGeneralEnhanceMode = "auto" | "fsr" | "detail";

export const PLAYER_SUPER_RES_ENGINES: readonly PlayerSuperResEngine[] = ["off", "anime4k", "general"];
export const PLAYER_ANIME4K_MODES: readonly PlayerAnime4kMode[] = [
  "modeA",
  "modeB",
  "modeC",
  "modeAA",
  "modeBB",
  "modeCA",
];
export const PLAYER_GENERAL_ENHANCE_MODES: readonly PlayerGeneralEnhanceMode[] = [
  "auto",
  "fsr",
  "detail",
];

export type PlayerQualityPreset = "high" | "balanced" | "passthrough" | "custom";
export type PlayerDecodeMode = "auto" | "hw" | "sw";
export type PlayerDeinterlaceMode = "auto" | "off" | "on" | "bob";
export type PlayerDebandPreset = "off" | "light" | "medium" | "strong" | "custom";
export type PlayerUpscaler = "bilinear" | "bicubic" | "lanczos2" | "lanczos3" | "ewa_lanczos";
export type PlayerDownscaler = "hermite" | "mitchell" | "lanczos2";
export type PlayerColorRangeMode = "auto" | "limited" | "full";
export type PlayerDitherMode = "blue_noise" | "ign_tpdf" | "ordered" | "off";
export type PlayerDitherDepth = "auto" | "8" | "10";
export type PlayerFramePacingMode = "oversample_auto" | "cadence_lock" | "off";

export const PLAYER_QUALITY_PRESETS: readonly PlayerQualityPreset[] = ["high", "balanced", "passthrough", "custom"];
export const PLAYER_DECODE_MODES: readonly PlayerDecodeMode[] = ["auto", "hw", "sw"];
export const PLAYER_DEINTERLACE_MODES: readonly PlayerDeinterlaceMode[] = ["auto", "off", "on", "bob"];
export const PLAYER_DEBAND_PRESETS: readonly PlayerDebandPreset[] = ["off", "light", "medium", "strong", "custom"];
export const PLAYER_UPSCALERS: readonly PlayerUpscaler[] = ["bilinear", "bicubic", "lanczos2", "lanczos3", "ewa_lanczos"];
export const PLAYER_DOWNSCALERS: readonly PlayerDownscaler[] = ["hermite", "mitchell", "lanczos2"];
export const PLAYER_COLOR_RANGES: readonly PlayerColorRangeMode[] = ["auto", "limited", "full"];
export const PLAYER_DITHER_MODES: readonly PlayerDitherMode[] = ["blue_noise", "ign_tpdf", "ordered", "off"];
export const PLAYER_DITHER_DEPTHS: readonly PlayerDitherDepth[] = ["auto", "8", "10"];
export const PLAYER_FRAME_PACING_MODES: readonly PlayerFramePacingMode[] = ["oversample_auto", "cadence_lock", "off"];

export const PLAYER_ASPECT_RATIOS: readonly PlayerAspectRatio[] = [
  "contain",
  "cover",
  "fill",
  "16:9",
  "4:3",
  "original",
];

export const PLAYER_ENHANCE_PRESETS: readonly PlayerEnhancePreset[] = [
  "default",
  "cinema",
  "anime",
  "eyeCare",
];

export const PLAYER_EQ_PRESETS: readonly PlayerEqPreset[] = [
  "default",
  "vocal",
  "cinema",
  "bass",
  "bright",
];

export const PLAYER_SPEED_PRESETS: readonly number[] = [0.5, 0.75, 1, 1.25, 1.5, 2];

export const PLAYER_EQ_BANDS = [
  { key: "eqBand31", freq: 31, label: "31Hz" },
  { key: "eqBand62", freq: 62, label: "62Hz" },
  { key: "eqBand125", freq: 125, label: "125Hz" },
  { key: "eqBand250", freq: 250, label: "250Hz" },
  { key: "eqBand500", freq: 500, label: "500Hz" },
  { key: "eqBand1k", freq: 1000, label: "1kHz" },
  { key: "eqBand2k", freq: 2000, label: "2kHz" },
  { key: "eqBand4k", freq: 4000, label: "4kHz" },
  { key: "eqBand8k", freq: 8000, label: "8kHz" },
  { key: "eqBand16k", freq: 16000, label: "16kHz" },
] as const;

export type PlayerEqBandKey = (typeof PLAYER_EQ_BANDS)[number]["key"];

export interface NumberRange {
  min: number;
  max: number;
  step: number;
  default: number;
}

export const PLAYER_RANGES = {
  playbackRate: { min: 0.25, max: 4, step: 0.05, default: 1 },
  audioDelayMs: { min: -1000, max: 1000, step: 50, default: 0 },
  brightness: { min: 50, max: 150, step: 1, default: 100 },
  contrast: { min: 50, max: 150, step: 1, default: 100 },
  saturation: { min: 0, max: 200, step: 1, default: 100 },
  hue: { min: -180, max: 180, step: 1, default: 0 },
  gamma: { min: 50, max: 200, step: 1, default: 100 },
  sharpen: { min: 0, max: 100, step: 1, default: 0 },
  volumeGain: { min: 0, max: 200, step: 1, default: 100 },
  eqBand: { min: -12, max: 12, step: 0.5, default: 0 },
  subtitleDelayMs: { min: -5000, max: 5000, step: 100, default: 0 },
  subtitleScale: { min: 50, max: 200, step: 5, default: 100 },
  subtitleOffsetY: { min: -20, max: 20, step: 1, default: 0 },
  subtitleOpacity: { min: 20, max: 100, step: 1, default: 100 },
  subtitleBgOpacity: { min: 0, max: 100, step: 1, default: 60 },
  debandIterations: { min: 1, max: 4, step: 1, default: 2 },
  debandThreshold: { min: 8, max: 128, step: 1, default: 35 },
  debandRange: { min: 4, max: 32, step: 1, default: 16 },
  debandGrain: { min: 0, max: 24, step: 1, default: 4 },
  sceneCutThreshold: { min: 10, max: 60, step: 1, default: 22 },
  generalEnhanceStrength: { min: 0, max: 100, step: 5, default: 50 },
  generalEnhanceClarity: { min: 0, max: 100, step: 5, default: 20 },
} as const satisfies Record<string, NumberRange>;

export interface PlayerDebandValues {
  debandIterations: number;
  debandThreshold: number;
  debandRange: number;
  debandGrain: number;
}

export const DEBAND_PRESET_VALUES: Readonly<
  Record<Exclude<PlayerDebandPreset, "custom">, PlayerDebandValues>
> = {
  off: { debandIterations: 1, debandThreshold: 24, debandRange: 12, debandGrain: 0 },
  light: { debandIterations: 1, debandThreshold: 28, debandRange: 14, debandGrain: 2 },
  medium: { debandIterations: 2, debandThreshold: 35, debandRange: 16, debandGrain: 4 },
  strong: { debandIterations: 3, debandThreshold: 48, debandRange: 20, debandGrain: 6 },
};

export interface PlayerPipelinePresetValues {
  debandPreset: PlayerDebandPreset;
  debandIterations: number;
  debandThreshold: number;
  debandRange: number;
  debandGrain: number;
  upscaler: PlayerUpscaler;
  downscaler: PlayerDownscaler;
  antiRinging: boolean;
  sigmoidUpscaling: boolean;
  linearDownscaling: boolean;
  ditherMode: PlayerDitherMode;
  ditherDepth: PlayerDitherDepth;
  framePacingMode: PlayerFramePacingMode;
  sceneCutThreshold: number;
  audioClockSync: boolean;
}

export const QUALITY_PRESET_VALUES: Readonly<
  Record<Exclude<PlayerQualityPreset, "custom">, PlayerPipelinePresetValues>
> = {
  high: {
    debandPreset: "medium",
    debandIterations: 2,
    debandThreshold: 35,
    debandRange: 16,
    debandGrain: 4,
    upscaler: "lanczos3",
    downscaler: "mitchell",
    antiRinging: true,
    sigmoidUpscaling: true,
    linearDownscaling: true,
    ditherMode: "blue_noise",
    ditherDepth: "auto",
    framePacingMode: "oversample_auto",
    sceneCutThreshold: 22,
    audioClockSync: true,
  },
  balanced: {
    debandPreset: "light",
    debandIterations: 1,
    debandThreshold: 28,
    debandRange: 14,
    debandGrain: 2,
    upscaler: "bicubic",
    downscaler: "hermite",
    antiRinging: true,
    sigmoidUpscaling: false,
    linearDownscaling: true,
    ditherMode: "ign_tpdf",
    ditherDepth: "auto",
    framePacingMode: "cadence_lock",
    sceneCutThreshold: 22,
    audioClockSync: false,
  },
  passthrough: {
    debandPreset: "off",
    debandIterations: 1,
    debandThreshold: 24,
    debandRange: 12,
    debandGrain: 0,
    upscaler: "bilinear",
    downscaler: "hermite",
    antiRinging: false,
    sigmoidUpscaling: false,
    linearDownscaling: false,
    ditherMode: "off",
    ditherDepth: "auto",
    framePacingMode: "off",
    sceneCutThreshold: 22,
    audioClockSync: false,
  },
};

export interface PlayerVideoEnhanceValues {
  brightness: number;
  contrast: number;
  saturation: number;
  hue: number;
  gamma: number;
  sharpen: number;
}

export const VIDEO_ENHANCE_PRESET_VALUES: Readonly<
  Record<PlayerEnhancePreset, PlayerVideoEnhanceValues>
> = {
  default: { brightness: 100, contrast: 100, saturation: 100, hue: 0, gamma: 100, sharpen: 0 },
  cinema: { brightness: 96, contrast: 112, saturation: 106, hue: 0, gamma: 105, sharpen: 15 },
  anime: { brightness: 103, contrast: 108, saturation: 122, hue: 0, gamma: 100, sharpen: 25 },
  eyeCare: { brightness: 90, contrast: 94, saturation: 85, hue: -8, gamma: 108, sharpen: 0 },
};

export const EQ_PRESET_VALUES: Readonly<Record<PlayerEqPreset, readonly number[]>> = {
  default: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  vocal: [-2, -2, -1, 1, 3, 4, 3, 2, 0, -1],
  cinema: [3, 2, 1, 0, -1, 0, 2, 3, 2, 1],
  bass: [6, 5, 3.5, 2, 0, -1, -1, 0, 0.5, 1],
  bright: [-1, -1, 0, 0, 1, 2, 3, 4, 4.5, 4],
};

export const DEFAULT_RAIL_SECTIONS: Record<PlayerRailSectionKey, boolean> = {
  playback: true,
  enhance: true,
  pipeline: true,
  video: false,
  audio: false,
  subtitle: false,
  stats: false,
};

export function clampPlayerNumber(value: number, range: NumberRange): number {
  if (!Number.isFinite(value)) {
    return range.default;
  }
  const clamped = Math.max(range.min, Math.min(range.max, value));
  if (range.step >= 1) {
    return Math.round(clamped);
  }
  const precision = Math.round(1 / range.step);
  return Math.round(clamped * precision) / precision;
}

export function isPlayerAspectRatio(value: unknown): value is PlayerAspectRatio {
  return typeof value === "string" && (PLAYER_ASPECT_RATIOS as readonly string[]).includes(value);
}

export function isPlayerEnhancePreset(value: unknown): value is PlayerEnhancePreset {
  return (
    typeof value === "string" && (PLAYER_ENHANCE_PRESETS as readonly string[]).includes(value)
  );
}

export function isPlayerEqPreset(value: unknown): value is PlayerEqPreset {
  return typeof value === "string" && (PLAYER_EQ_PRESETS as readonly string[]).includes(value);
}

export function isPlayerQualityPreset(value: unknown): value is PlayerQualityPreset {
  return typeof value === "string" && (PLAYER_QUALITY_PRESETS as readonly string[]).includes(value);
}

export function isPlayerDecodeMode(value: unknown): value is PlayerDecodeMode {
  return typeof value === "string" && (PLAYER_DECODE_MODES as readonly string[]).includes(value);
}

export function isPlayerDeinterlaceMode(value: unknown): value is PlayerDeinterlaceMode {
  return typeof value === "string" && (PLAYER_DEINTERLACE_MODES as readonly string[]).includes(value);
}

export function isPlayerDebandPreset(value: unknown): value is PlayerDebandPreset {
  return typeof value === "string" && (PLAYER_DEBAND_PRESETS as readonly string[]).includes(value);
}

export function isPlayerUpscaler(value: unknown): value is PlayerUpscaler {
  return typeof value === "string" && (PLAYER_UPSCALERS as readonly string[]).includes(value);
}

export function isPlayerDownscaler(value: unknown): value is PlayerDownscaler {
  return typeof value === "string" && (PLAYER_DOWNSCALERS as readonly string[]).includes(value);
}

export function isPlayerColorRangeMode(value: unknown): value is PlayerColorRangeMode {
  return typeof value === "string" && (PLAYER_COLOR_RANGES as readonly string[]).includes(value);
}

export function isPlayerDitherMode(value: unknown): value is PlayerDitherMode {
  return typeof value === "string" && (PLAYER_DITHER_MODES as readonly string[]).includes(value);
}

export function isPlayerDitherDepth(value: unknown): value is PlayerDitherDepth {
  return typeof value === "string" && (PLAYER_DITHER_DEPTHS as readonly string[]).includes(value);
}

export function isPlayerFramePacingMode(value: unknown): value is PlayerFramePacingMode {
  return typeof value === "string" && (PLAYER_FRAME_PACING_MODES as readonly string[]).includes(value);
}

export function isPlayerSuperResEngine(value: unknown): value is PlayerSuperResEngine {
  return typeof value === "string" && (PLAYER_SUPER_RES_ENGINES as readonly string[]).includes(value);
}

export function isPlayerAnime4kMode(value: unknown): value is PlayerAnime4kMode {
  return typeof value === "string" && (PLAYER_ANIME4K_MODES as readonly string[]).includes(value);
}

export function isPlayerGeneralEnhanceMode(value: unknown): value is PlayerGeneralEnhanceMode {
  return (
    typeof value === "string" && (PLAYER_GENERAL_ENHANCE_MODES as readonly string[]).includes(value)
  );
}

export function normalizeRotation(deg: number): PlayerRotation {
  const norm = ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
  if (norm === 90 || norm === 180 || norm === 270) {
    return norm;
  }
  return 0;
}

/** 计算 `object-fit` 与自定义宽高比约束。 */
export function aspectStyleOf(
  ratio: PlayerAspectRatio,
): { objectFit: "contain" | "cover" | "fill" | "none"; aspectRatio?: string } {
  switch (ratio) {
    case "cover":
      return { objectFit: "cover" };
    case "fill":
      return { objectFit: "fill" };
    case "16:9":
      return { objectFit: "fill", aspectRatio: "16 / 9" };
    case "4:3":
      return { objectFit: "fill", aspectRatio: "4 / 3" };
    case "original":
      return { objectFit: "none" };
    case "contain":
    default:
      return { objectFit: "contain" };
  }
}

/**
 * 计算旋转 + 翻转的 CSS `transform`。
 * 90° / 270° 时根据容器与视频宽高比计算防裁切等比缩放系数。
 */
export function geometryTransformOf(
  rotation: PlayerRotation,
  flipH: boolean,
  flipV: boolean,
  stageW: number,
  stageH: number,
  videoW: number,
  videoH: number,
): string {
  const parts: string[] = [];
  if (rotation !== 0) {
    parts.push(`rotate(${rotation}deg)`);
  }
  if ((rotation === 90 || rotation === 270) && stageW > 0 && stageH > 0 && videoW > 0 && videoH > 0) {
    const baseScale = Math.min(stageW / videoW, stageH / videoH);
    const rotScale = Math.min(stageW / videoH, stageH / videoW);
    const factor = baseScale > 0 ? rotScale / baseScale : 1;
    if (Number.isFinite(factor) && factor > 0 && Math.abs(factor - 1) > 0.01) {
      parts.push(`scale(${factor.toFixed(4)})`);
    }
  }
  if (flipH) {
    parts.push("scaleX(-1)");
  }
  if (flipV) {
    parts.push("scaleY(-1)");
  }
  return parts.length > 0 ? parts.join(" ") : "none";
}

/**
 * 生成视频增强的 CSS `filter` 字符串（含可选 SVG Filter id 引用用于伽马/锐化）。
 */
export function videoEnhanceFilterOf(
  enabled: boolean,
  values: PlayerVideoEnhanceValues,
  svgFilterId?: string,
): { cssFilter: string; needsSvgFilter: boolean; gammaExponent: number; sharpenKernel: string } {
  if (!enabled) {
    return {
      cssFilter: "none",
      needsSvgFilter: false,
      gammaExponent: 1,
      sharpenKernel: "0 0 0 0 1 0 0 0 0",
    };
  }
  const f: string[] = [];
  if (values.brightness !== 100) f.push(`brightness(${values.brightness}%)`);
  if (values.contrast !== 100) f.push(`contrast(${values.contrast}%)`);
  if (values.saturation !== 100) f.push(`saturate(${values.saturation}%)`);
  if (values.hue !== 0) f.push(`hue-rotate(${values.hue}deg)`);

  const needsGamma = values.gamma !== 100;
  const needsSharpen = values.sharpen > 0;
  const needsSvgFilter = needsGamma || needsSharpen;
  if (needsSvgFilter && svgFilterId) {
    f.push(`url(#${svgFilterId})`);
  }

  // gamma 100 = 1.0；更高值使暗部更亮（SVG feFunc exponent = 100 / gamma）
  const gammaExponent = Math.max(0.25, Math.min(4, 100 / Math.max(25, values.gamma)));
  // sharpen 0..100 -> strength 0..1.2
  const s = (values.sharpen / 100) * 1.2;
  const center = 1 + 4 * s;
  const sharpenKernel = `0 ${(-s).toFixed(3)} 0 ${(-s).toFixed(3)} ${center.toFixed(3)} ${(-s).toFixed(3)} 0 ${(-s).toFixed(3)} 0`;

  return {
    cssFilter: f.length > 0 ? f.join(" ") : "none",
    needsSvgFilter,
    gammaExponent,
    sharpenKernel,
  };
}

/** 将音轨信息格式化为可读标签（如 `日语 · Japanese 6ch · FLAC 5.1`）。 */
export function formatAudioTrackLabel(track: {
  language: string | null;
  title: string | null;
  codec: string;
  channels: number | null;
  channel_layout: string | null;
}): string {
  const parts: string[] = [];
  if (track.language) {
    parts.push(readableLanguage(track.language));
  }
  if (track.title && track.title.trim() !== "") {
    parts.push(track.title.trim());
  }
  const codec = formatCodecUpper(track.codec);
  const ch = formatChannelCount(track.channels, track.channel_layout);
  parts.push(ch ? `${codec} ${ch}` : codec);
  return parts.join(" · ");
}

export function readableLanguage(code: string): string {
  const c = code.trim().toLowerCase();
  switch (c) {
    case "jpn":
    case "ja":
      return "日语";
    case "chi":
    case "zho":
    case "zh":
    case "chs":
      return "中文";
    case "cht":
      return "繁中";
    case "eng":
    case "en":
      return "英语";
    case "kor":
    case "ko":
      return "韩语";
    case "fre":
    case "fra":
    case "fr":
      return "法语";
    case "ger":
    case "deu":
    case "de":
      return "德语";
    case "spa":
    case "es":
      return "西班牙语";
    case "ita":
    case "it":
      return "意大利语";
    case "rus":
    case "ru":
      return "俄语";
    case "por":
    case "pt":
      return "葡萄牙语";
    case "tha":
    case "th":
      return "泰语";
    case "pol":
    case "pl":
      return "波兰语";
    case "hun":
    case "hu":
      return "匈牙利语";
    case "fil":
      return "菲律宾语";
    default:
      return code.toUpperCase();
  }
}

export function formatCodecUpper(codec: string): string {
  const c = codec.toLowerCase();
  if (c === "eac3") return "E-AC-3";
  if (c === "ac3") return "AC-3";
  if (c === "dca") return "DTS";
  if (c === "truehd") return "TrueHD";
  if (c === "hdmv_pgs_subtitle" || c === "pgssub") return "PGS";
  if (c === "subrip") return "SRT";
  if (c === "webvtt") return "VTT";
  if (c === "hevc") return "HEVC";
  if (c === "h264") return "H.264";
  if (c === "av1") return "AV1";
  if (c === "opus") return "Opus";
  return codec.toUpperCase();
}

function formatChannelCount(channels: number | null, layout: string | null): string {
  if (layout && layout.trim()) {
    const cleaned = layout.replace(/\(side\)/gi, "").trim();
    if (cleaned === "stereo") return "2.0";
    if (cleaned === "mono") return "1.0";
    return cleaned;
  }
  if (channels === 1) return "1.0";
  if (channels === 2) return "2.0";
  if (channels === 6) return "5.1";
  if (channels === 8) return "7.1";
  return channels ? `${channels}ch` : "";
}

export function formatBitrate(bps: number | null | undefined): string {
  if (!bps || !Number.isFinite(bps) || bps <= 0) {
    return "—";
  }
  if (bps >= 1_000_000) {
    return `${(bps / 1_000_000).toFixed(2)} Mbps`;
  }
  return `${Math.round(bps / 1000)} kbps`;
}
