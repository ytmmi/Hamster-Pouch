/**
 * 媒体播放器设置读写 Hook：逐项对齐 `packages/config/src/panels.ts` 的 `panel.player.*` 声明，
 * 与「全部设置 → 面板 → 媒体播放器」双向热同步。
 *
 * 优化：
 * - 单次 `setting.list` 读取全部 28 项设置并接入 `useSettingReload`（与 `useViewerSettings` 同构），
 *   避免每次滑块拖动触发 28 次 IPC 重读；
 * - 本地 state 同步立即生效（滑块 60fps 零卡顿），落库按 key 防抖 120ms；
 * - 切换非默认视频增强/EQ 预设时自动开启对应总开关，确保点击预设即时可见。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { panelSettingStorageKey } from "@hamster-pouch/config";

import * as api from "../../shared/api";
import { publishSettingChanged } from "../../core/settingChangeStore";
import { useSettingReload } from "../../shared/settingValue";
import type { PanelRenderCtx } from "../../core/panelRegistry";
import {
  DEBAND_PRESET_VALUES,
  DEFAULT_RAIL_SECTIONS,
  EQ_PRESET_VALUES,
  PLAYER_EQ_BANDS,
  PLAYER_RANGES,
  QUALITY_PRESET_VALUES,
  VIDEO_ENHANCE_PRESET_VALUES,
  clampPlayerNumber,
  isPlayerAnime4kMode,
  isPlayerAspectRatio,
  isPlayerColorRangeMode,
  isPlayerDebandPreset,
  isPlayerDecodeMode,
  isPlayerDeinterlaceMode,
  isPlayerDitherDepth,
  isPlayerDitherMode,
  isPlayerDownscaler,
  isPlayerEnhancePreset,
  isPlayerEqPreset,
  isPlayerFramePacingMode,
  isPlayerGeneralEnhanceMode,
  isPlayerQualityPreset,
  isPlayerSuperResEngine,
  isPlayerUpscaler,
  type PlayerAnime4kMode,
  type PlayerAspectRatio,
  type PlayerColorRangeMode,
  type PlayerDebandPreset,
  type PlayerDecodeMode,
  type PlayerDeinterlaceMode,
  type PlayerDitherDepth,
  type PlayerDitherMode,
  type PlayerDownscaler,
  type PlayerEnhancePreset,
  type PlayerEqPreset,
  type PlayerFramePacingMode,
  type PlayerGeneralEnhanceMode,
  type PlayerQualityPreset,
  type PlayerRailSectionKey,
  type PlayerSuperResEngine,
  type PlayerUpscaler,
} from "./playerSettings";

const RAIL_SECTIONS_STORAGE_KEY = "hp.player.railSections";
const SAVE_DEBOUNCE_MS = 120;
const PLAYER_PREFIX = "panel.player.";

export interface PlayerSettings {
  playbackRate: number;
  aspectRatio: PlayerAspectRatio;
  videoEnhanceEnabled: boolean;
  videoEnhancePreset: PlayerEnhancePreset;
  brightness: number;
  contrast: number;
  saturation: number;
  hue: number;
  gamma: number;
  sharpen: number;
  volumeGain: number;
  eqEnabled: boolean;
  eqPreset: PlayerEqPreset;
  eqBand31: number;
  eqBand62: number;
  eqBand125: number;
  eqBand250: number;
  eqBand500: number;
  eqBand1k: number;
  eqBand2k: number;
  eqBand4k: number;
  eqBand8k: number;
  eqBand16k: number;
  subtitleScale: number;
  subtitleOffsetY: number;
  subtitleOpacity: number;
  subtitleBgOpacity: number;
  showPerformanceOsd: boolean;
  // 渲染与画质链路（首批）
  qualityPreset: PlayerQualityPreset;
  decodeMode: PlayerDecodeMode;
  deinterlace: PlayerDeinterlaceMode;
  debandPreset: PlayerDebandPreset;
  debandIterations: number;
  debandThreshold: number;
  debandRange: number;
  debandGrain: number;
  colorRange: PlayerColorRangeMode;
  upscaler: PlayerUpscaler;
  downscaler: PlayerDownscaler;
  antiRinging: boolean;
  sigmoidUpscaling: boolean;
  linearDownscaling: boolean;
  ditherMode: PlayerDitherMode;
  ditherDepth: PlayerDitherDepth;
  // 插帧对齐（帧节拍稳定）与音频时钟微同步（第二批）
  framePacingMode: PlayerFramePacingMode;
  sceneCutThreshold: number;
  audioClockSync: boolean;
  // 视频增强（Anime4K + 通用增强 FSR 1.0 / Adaptive Sharpen）
  superResEngine: PlayerSuperResEngine;
  anime4kMode: PlayerAnime4kMode;
  anime4kClampHighlights: boolean;
  generalEnhanceMode: PlayerGeneralEnhanceMode;
  generalEnhanceStrength: number;
  generalEnhanceClarity: number;
}

export type PlayerSettingGroup =
  | "playback"
  | "enhance"
  | "pipeline"
  | "video"
  | "audio"
  | "subtitle"
  | "stats";

const DEFAULT_PLAYER_SETTINGS: PlayerSettings = {
  playbackRate: PLAYER_RANGES.playbackRate.default,
  aspectRatio: "contain",
  videoEnhanceEnabled: false,
  videoEnhancePreset: "default",
  brightness: PLAYER_RANGES.brightness.default,
  contrast: PLAYER_RANGES.contrast.default,
  saturation: PLAYER_RANGES.saturation.default,
  hue: PLAYER_RANGES.hue.default,
  gamma: PLAYER_RANGES.gamma.default,
  sharpen: PLAYER_RANGES.sharpen.default,
  volumeGain: PLAYER_RANGES.volumeGain.default,
  eqEnabled: false,
  eqPreset: "default",
  eqBand31: 0,
  eqBand62: 0,
  eqBand125: 0,
  eqBand250: 0,
  eqBand500: 0,
  eqBand1k: 0,
  eqBand2k: 0,
  eqBand4k: 0,
  eqBand8k: 0,
  eqBand16k: 0,
  subtitleScale: PLAYER_RANGES.subtitleScale.default,
  subtitleOffsetY: PLAYER_RANGES.subtitleOffsetY.default,
  subtitleOpacity: PLAYER_RANGES.subtitleOpacity.default,
  subtitleBgOpacity: PLAYER_RANGES.subtitleBgOpacity.default,
  showPerformanceOsd: false,
  qualityPreset: "high",
  decodeMode: "auto",
  deinterlace: "auto",
  debandPreset: "medium",
  debandIterations: PLAYER_RANGES.debandIterations.default,
  debandThreshold: PLAYER_RANGES.debandThreshold.default,
  debandRange: PLAYER_RANGES.debandRange.default,
  debandGrain: PLAYER_RANGES.debandGrain.default,
  colorRange: "auto",
  upscaler: "lanczos3",
  downscaler: "mitchell",
  antiRinging: true,
  sigmoidUpscaling: true,
  linearDownscaling: true,
  ditherMode: "blue_noise",
  ditherDepth: "auto",
  framePacingMode: "oversample_auto",
  sceneCutThreshold: PLAYER_RANGES.sceneCutThreshold.default,
  audioClockSync: true,
  superResEngine: "off",
  anime4kMode: "modeA",
  anime4kClampHighlights: true,
  generalEnhanceMode: "auto",
  generalEnhanceStrength: PLAYER_RANGES.generalEnhanceStrength.default,
  generalEnhanceClarity: PLAYER_RANGES.generalEnhanceClarity.default,
};

const GROUP_KEYS: Record<PlayerSettingGroup, readonly (keyof PlayerSettings)[]> = {
  playback: ["playbackRate"],
  enhance: [
    "superResEngine",
    "anime4kMode",
    "anime4kClampHighlights",
    "generalEnhanceMode",
    "generalEnhanceStrength",
    "generalEnhanceClarity",
  ],
  pipeline: [
    "qualityPreset",
    "decodeMode",
    "deinterlace",
    "debandPreset",
    "debandIterations",
    "debandThreshold",
    "debandRange",
    "debandGrain",
    "colorRange",
    "upscaler",
    "downscaler",
    "antiRinging",
    "sigmoidUpscaling",
    "linearDownscaling",
    "ditherMode",
    "ditherDepth",
    "framePacingMode",
    "sceneCutThreshold",
    "audioClockSync",
  ],
  video: [
    "aspectRatio",
    "videoEnhanceEnabled",
    "videoEnhancePreset",
    "brightness",
    "contrast",
    "saturation",
    "hue",
    "gamma",
    "sharpen",
  ],
  audio: [
    "volumeGain",
    "eqEnabled",
    "eqPreset",
    "eqBand31",
    "eqBand62",
    "eqBand125",
    "eqBand250",
    "eqBand500",
    "eqBand1k",
    "eqBand2k",
    "eqBand4k",
    "eqBand8k",
    "eqBand16k",
  ],
  subtitle: ["subtitleScale", "subtitleOffsetY", "subtitleOpacity", "subtitleBgOpacity"],
  stats: ["showPerformanceOsd"],
};

const ALL_KEYS = (Object.keys(GROUP_KEYS) as PlayerSettingGroup[]).flatMap(
  (group) => GROUP_KEYS[group],
);

function readNum(
  raw: unknown,
  range: { min: number; max: number; step: number; default: number },
): number {
  return clampPlayerNumber(typeof raw === "number" ? raw : Number.NaN, range);
}

function readBool(raw: unknown, fallback: boolean): boolean {
  if (typeof raw === "boolean") return raw;
  if (raw === "true") return true;
  if (raw === "false") return false;
  return fallback;
}

function parsePlayerSettings(raw: Partial<Record<keyof PlayerSettings, unknown>>): PlayerSettings {
  const qualityPreset = isPlayerQualityPreset(raw.qualityPreset) ? raw.qualityPreset : "high";
  const presetFallback =
    qualityPreset !== "custom" ? QUALITY_PRESET_VALUES[qualityPreset] : QUALITY_PRESET_VALUES.high;
  return {
    playbackRate: readNum(raw.playbackRate, PLAYER_RANGES.playbackRate),
    aspectRatio: isPlayerAspectRatio(raw.aspectRatio) ? raw.aspectRatio : "contain",
    videoEnhanceEnabled: readBool(raw.videoEnhanceEnabled, false),
    videoEnhancePreset: isPlayerEnhancePreset(raw.videoEnhancePreset)
      ? raw.videoEnhancePreset
      : "default",
    brightness: readNum(raw.brightness, PLAYER_RANGES.brightness),
    contrast: readNum(raw.contrast, PLAYER_RANGES.contrast),
    saturation: readNum(raw.saturation, PLAYER_RANGES.saturation),
    hue: readNum(raw.hue, PLAYER_RANGES.hue),
    gamma: readNum(raw.gamma, PLAYER_RANGES.gamma),
    sharpen: readNum(raw.sharpen, PLAYER_RANGES.sharpen),
    volumeGain: readNum(raw.volumeGain, PLAYER_RANGES.volumeGain),
    eqEnabled: readBool(raw.eqEnabled, false),
    eqPreset: isPlayerEqPreset(raw.eqPreset) ? raw.eqPreset : "default",
    eqBand31: readNum(raw.eqBand31, PLAYER_RANGES.eqBand),
    eqBand62: readNum(raw.eqBand62, PLAYER_RANGES.eqBand),
    eqBand125: readNum(raw.eqBand125, PLAYER_RANGES.eqBand),
    eqBand250: readNum(raw.eqBand250, PLAYER_RANGES.eqBand),
    eqBand500: readNum(raw.eqBand500, PLAYER_RANGES.eqBand),
    eqBand1k: readNum(raw.eqBand1k, PLAYER_RANGES.eqBand),
    eqBand2k: readNum(raw.eqBand2k, PLAYER_RANGES.eqBand),
    eqBand4k: readNum(raw.eqBand4k, PLAYER_RANGES.eqBand),
    eqBand8k: readNum(raw.eqBand8k, PLAYER_RANGES.eqBand),
    eqBand16k: readNum(raw.eqBand16k, PLAYER_RANGES.eqBand),
    subtitleScale: readNum(raw.subtitleScale, PLAYER_RANGES.subtitleScale),
    subtitleOffsetY: readNum(raw.subtitleOffsetY, PLAYER_RANGES.subtitleOffsetY),
    subtitleOpacity: readNum(raw.subtitleOpacity, PLAYER_RANGES.subtitleOpacity),
    subtitleBgOpacity: readNum(raw.subtitleBgOpacity, PLAYER_RANGES.subtitleBgOpacity),
    showPerformanceOsd: readBool(raw.showPerformanceOsd, false),
    qualityPreset,
    decodeMode: isPlayerDecodeMode(raw.decodeMode) ? raw.decodeMode : "auto",
    deinterlace: isPlayerDeinterlaceMode(raw.deinterlace) ? raw.deinterlace : "auto",
    debandPreset: isPlayerDebandPreset(raw.debandPreset)
      ? raw.debandPreset
      : presetFallback.debandPreset,
    debandIterations:
      raw.debandIterations !== undefined
        ? readNum(raw.debandIterations, PLAYER_RANGES.debandIterations)
        : presetFallback.debandIterations,
    debandThreshold:
      raw.debandThreshold !== undefined
        ? readNum(raw.debandThreshold, PLAYER_RANGES.debandThreshold)
        : presetFallback.debandThreshold,
    debandRange:
      raw.debandRange !== undefined
        ? readNum(raw.debandRange, PLAYER_RANGES.debandRange)
        : presetFallback.debandRange,
    debandGrain:
      raw.debandGrain !== undefined
        ? readNum(raw.debandGrain, PLAYER_RANGES.debandGrain)
        : presetFallback.debandGrain,
    colorRange: isPlayerColorRangeMode(raw.colorRange) ? raw.colorRange : "auto",
    upscaler: isPlayerUpscaler(raw.upscaler) ? raw.upscaler : presetFallback.upscaler,
    downscaler: isPlayerDownscaler(raw.downscaler) ? raw.downscaler : presetFallback.downscaler,
    antiRinging: readBool(raw.antiRinging, presetFallback.antiRinging),
    sigmoidUpscaling: readBool(raw.sigmoidUpscaling, presetFallback.sigmoidUpscaling),
    linearDownscaling: readBool(raw.linearDownscaling, presetFallback.linearDownscaling),
    ditherMode: isPlayerDitherMode(raw.ditherMode) ? raw.ditherMode : presetFallback.ditherMode,
    ditherDepth: isPlayerDitherDepth(raw.ditherDepth)
      ? raw.ditherDepth
      : presetFallback.ditherDepth,
    framePacingMode: isPlayerFramePacingMode(raw.framePacingMode)
      ? raw.framePacingMode
      : presetFallback.framePacingMode,
    sceneCutThreshold:
      raw.sceneCutThreshold !== undefined
        ? readNum(raw.sceneCutThreshold, PLAYER_RANGES.sceneCutThreshold)
        : presetFallback.sceneCutThreshold,
    audioClockSync: readBool(raw.audioClockSync, presetFallback.audioClockSync),
    superResEngine: isPlayerSuperResEngine(raw.superResEngine) ? raw.superResEngine : "off",
    anime4kMode: isPlayerAnime4kMode(raw.anime4kMode) ? raw.anime4kMode : "modeA",
    anime4kClampHighlights: readBool(raw.anime4kClampHighlights, true),
    generalEnhanceMode: isPlayerGeneralEnhanceMode(raw.generalEnhanceMode)
      ? raw.generalEnhanceMode
      : "auto",
    generalEnhanceStrength: readNum(
      raw.generalEnhanceStrength,
      PLAYER_RANGES.generalEnhanceStrength,
    ),
    generalEnhanceClarity: readNum(
      raw.generalEnhanceClarity,
      PLAYER_RANGES.generalEnhanceClarity,
    ),
  };
}

async function readPlayerSettings(): Promise<PlayerSettings> {
  const result = await api.settingList();
  const raw: Partial<Record<keyof PlayerSettings, unknown>> = {};
  for (const row of result.items) {
    if (row.key.startsWith(PLAYER_PREFIX)) {
      const shortKey = row.key.slice(PLAYER_PREFIX.length) as keyof PlayerSettings;
      if (ALL_KEYS.includes(shortKey)) {
        raw[shortKey] = row.value;
      }
    }
  }
  return parsePlayerSettings(raw);
}

function loadRailSections(): Record<PlayerRailSectionKey, boolean> {
  try {
    const raw = window.localStorage.getItem(RAIL_SECTIONS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_RAIL_SECTIONS };
    const parsed = JSON.parse(raw) as Partial<Record<PlayerRailSectionKey, unknown>>;
    return {
      playback:
        typeof parsed.playback === "boolean" ? parsed.playback : DEFAULT_RAIL_SECTIONS.playback,
      enhance:
        typeof parsed.enhance === "boolean" ? parsed.enhance : DEFAULT_RAIL_SECTIONS.enhance,
      pipeline:
        typeof parsed.pipeline === "boolean" ? parsed.pipeline : DEFAULT_RAIL_SECTIONS.pipeline,
      video: typeof parsed.video === "boolean" ? parsed.video : DEFAULT_RAIL_SECTIONS.video,
      audio: typeof parsed.audio === "boolean" ? parsed.audio : DEFAULT_RAIL_SECTIONS.audio,
      subtitle:
        typeof parsed.subtitle === "boolean" ? parsed.subtitle : DEFAULT_RAIL_SECTIONS.subtitle,
      stats: typeof parsed.stats === "boolean" ? parsed.stats : DEFAULT_RAIL_SECTIONS.stats,
    };
  } catch {
    return { ...DEFAULT_RAIL_SECTIONS };
  }
}

export interface PlayerSettingsHandle {
  settings: PlayerSettings;
  update: <K extends keyof PlayerSettings>(key: K, value: PlayerSettings[K]) => void;
  reset: (key: keyof PlayerSettings) => void;
  resetGroup: (group: PlayerSettingGroup) => void;
  resetAll: () => void;
  applyVideoPreset: (preset: PlayerEnhancePreset) => void;
  applyEqPreset: (preset: PlayerEqPreset) => void;
  applyQualityPreset: (preset: PlayerQualityPreset) => void;
  applyDebandPreset: (preset: PlayerDebandPreset) => void;
  updatePipelineParam: <K extends keyof PlayerSettings>(key: K, value: PlayerSettings[K]) => void;
  railSections: Record<PlayerRailSectionKey, boolean>;
  toggleSection: (key: PlayerRailSectionKey) => void;
}

export function usePlayerSettings(panelApi?: PanelRenderCtx["api"]): PlayerSettingsHandle {
  const [settings, setSettings] = useState<PlayerSettings>(DEFAULT_PLAYER_SETTINGS);
  const [railSections, setRailSections] =
    useState<Record<PlayerRailSectionKey, boolean>>(loadRailSections);
  const pendingTimersRef = useRef<Map<keyof PlayerSettings, number>>(new Map());
  const lastLocalWriteRef = useRef(0);
  const lastPresetRef = useRef<PlayerQualityPreset | null>(null);

  const reload = useCallback(async () => {
    // 跳过刚由本组件写入触发的回声重读，避免拖动滑块时覆盖未落库的最新状态
    if (Date.now() - lastLocalWriteRef.current < SAVE_DEBOUNCE_MS + 180) {
      return;
    }
    try {
      const next = await readPlayerSettings();
      // 若外部（「全部设置」/ MCP setting_set）切换了画质预设档位，同步展开对应参数
      const prevPreset = lastPresetRef.current;
      lastPresetRef.current = next.qualityPreset;
      if (
        prevPreset !== null &&
        next.qualityPreset !== prevPreset &&
        next.qualityPreset !== "custom"
      ) {
        setSettings({ ...next, ...QUALITY_PRESET_VALUES[next.qualityPreset] });
      } else {
        setSettings(next);
      }
    } catch {
      /* 保持当前值 */
    }
  }, []);

  useSettingReload(reload, panelApi);

  useEffect(() => {
    const timers = pendingTimersRef.current;
    return () => {
      timers.forEach((id) => window.clearTimeout(id));
      timers.clear();
    };
  }, []);

  const persistKey = useCallback(<K extends keyof PlayerSettings>(key: K, value: PlayerSettings[K]) => {
    const prev = pendingTimersRef.current.get(key);
    if (prev !== undefined) {
      window.clearTimeout(prev);
    }
    lastLocalWriteRef.current = Date.now();
    const timer = window.setTimeout(() => {
      pendingTimersRef.current.delete(key);
      const storageKey = panelSettingStorageKey("player", key);
      lastLocalWriteRef.current = Date.now();
      void api
        .settingSet({ key: storageKey, value })
        .then(() => publishSettingChanged(storageKey))
        .catch(() => undefined);
    }, SAVE_DEBOUNCE_MS);
    pendingTimersRef.current.set(key, timer);
  }, []);

  const update = useCallback(
    <K extends keyof PlayerSettings>(key: K, value: PlayerSettings[K]) => {
      setSettings((prev) => (prev[key] === value ? prev : { ...prev, [key]: value }));
      persistKey(key, value);
    },
    [persistKey],
  );

  const resetKeys = useCallback((keys: readonly (keyof PlayerSettings)[]) => {
    setSettings((prev) => {
      const next = { ...prev };
      for (const k of keys) {
        (next as Record<keyof PlayerSettings, PlayerSettings[keyof PlayerSettings]>)[k] =
          DEFAULT_PLAYER_SETTINGS[k];
      }
      return next;
    });
    lastLocalWriteRef.current = Date.now();
    for (const k of keys) {
      const prevTimer = pendingTimersRef.current.get(k);
      if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer);
        pendingTimersRef.current.delete(k);
      }
      const storageKey = panelSettingStorageKey("player", k);
      void api
        .settingReset({ key: storageKey })
        .then(() => publishSettingChanged(storageKey))
        .catch(() => undefined);
    }
  }, []);

  const reset = useCallback(
    (key: keyof PlayerSettings) => {
      resetKeys([key]);
    },
    [resetKeys],
  );

  const resetGroup = useCallback(
    (group: PlayerSettingGroup) => {
      resetKeys(GROUP_KEYS[group]);
    },
    [resetKeys],
  );

  const resetAll = useCallback(() => {
    resetKeys(ALL_KEYS);
  }, [resetKeys]);

  const applyVideoPreset = useCallback(
    (preset: PlayerEnhancePreset) => {
      const vals = VIDEO_ENHANCE_PRESET_VALUES[preset];
      const autoEnable = preset !== "default";
      setSettings((prev) => ({
        ...prev,
        videoEnhanceEnabled: autoEnable ? true : prev.videoEnhanceEnabled,
        videoEnhancePreset: preset,
        brightness: vals.brightness,
        contrast: vals.contrast,
        saturation: vals.saturation,
        hue: vals.hue,
        gamma: vals.gamma,
        sharpen: vals.sharpen,
      }));
      if (autoEnable) {
        persistKey("videoEnhanceEnabled", true);
      }
      persistKey("videoEnhancePreset", preset);
      persistKey("brightness", vals.brightness);
      persistKey("contrast", vals.contrast);
      persistKey("saturation", vals.saturation);
      persistKey("hue", vals.hue);
      persistKey("gamma", vals.gamma);
      persistKey("sharpen", vals.sharpen);
    },
    [persistKey],
  );

  const applyEqPreset = useCallback(
    (preset: PlayerEqPreset) => {
      const vals = EQ_PRESET_VALUES[preset];
      const autoEnable = preset !== "default";
      setSettings((prev) => {
        const next: PlayerSettings = {
          ...prev,
          eqEnabled: autoEnable ? true : prev.eqEnabled,
          eqPreset: preset,
        };
        PLAYER_EQ_BANDS.forEach((band, i) => {
          next[band.key] = vals[i] ?? 0;
        });
        return next;
      });
      if (autoEnable) {
        persistKey("eqEnabled", true);
      }
      persistKey("eqPreset", preset);
      PLAYER_EQ_BANDS.forEach((band, i) => {
        persistKey(band.key, vals[i] ?? 0);
      });
    },
    [persistKey],
  );

  const toggleSection = useCallback((key: PlayerRailSectionKey) => {
    setRailSections((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        window.localStorage.setItem(RAIL_SECTIONS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* 忽略存储失败 */
      }
      return next;
    });
  }, []);

  const applyQualityPreset = useCallback(
    (preset: PlayerQualityPreset) => {
      if (preset === "custom") {
        setSettings((prev) => ({ ...prev, qualityPreset: "custom" }));
        persistKey("qualityPreset", "custom");
        return;
      }
      const vals = QUALITY_PRESET_VALUES[preset];
      lastPresetRef.current = preset;
      setSettings((prev) => ({ ...prev, qualityPreset: preset, ...vals }));
      persistKey("qualityPreset", preset);
      persistKey("debandPreset", vals.debandPreset);
      persistKey("debandIterations", vals.debandIterations);
      persistKey("debandThreshold", vals.debandThreshold);
      persistKey("debandRange", vals.debandRange);
      persistKey("debandGrain", vals.debandGrain);
      persistKey("upscaler", vals.upscaler);
      persistKey("downscaler", vals.downscaler);
      persistKey("antiRinging", vals.antiRinging);
      persistKey("sigmoidUpscaling", vals.sigmoidUpscaling);
      persistKey("linearDownscaling", vals.linearDownscaling);
      persistKey("ditherMode", vals.ditherMode);
      persistKey("ditherDepth", vals.ditherDepth);
      persistKey("framePacingMode", vals.framePacingMode);
      persistKey("sceneCutThreshold", vals.sceneCutThreshold);
      persistKey("audioClockSync", vals.audioClockSync);
    },
    [persistKey],
  );

  const applyDebandPreset = useCallback(
    (preset: PlayerDebandPreset) => {
      if (preset === "custom") {
        setSettings((prev) => ({ ...prev, debandPreset: "custom", qualityPreset: "custom" }));
        persistKey("debandPreset", "custom");
        persistKey("qualityPreset", "custom");
        return;
      }
      const vals = DEBAND_PRESET_VALUES[preset];
      setSettings((prev) => ({ ...prev, debandPreset: preset, qualityPreset: "custom", ...vals }));
      persistKey("debandPreset", preset);
      persistKey("qualityPreset", "custom");
      persistKey("debandIterations", vals.debandIterations);
      persistKey("debandThreshold", vals.debandThreshold);
      persistKey("debandRange", vals.debandRange);
      persistKey("debandGrain", vals.debandGrain);
    },
    [persistKey],
  );

  const updatePipelineParam = useCallback(
    <K extends keyof PlayerSettings>(key: K, value: PlayerSettings[K]) => {
      const isDebandSub =
        key === "debandIterations" ||
        key === "debandThreshold" ||
        key === "debandRange" ||
        key === "debandGrain";
      setSettings((prev) => {
        const next: PlayerSettings = {
          ...prev,
          [key]: value,
          qualityPreset: "custom",
          ...(isDebandSub ? { debandPreset: "custom" as const } : {}),
        };
        lastPresetRef.current = "custom";
        return next;
      });
      persistKey(key, value);
      persistKey("qualityPreset", "custom");
      if (isDebandSub) {
        persistKey("debandPreset", "custom");
      }
    },
    [persistKey],
  );

  return {
    settings,
    update,
    reset,
    resetGroup,
    resetAll,
    applyVideoPreset,
    applyEqPreset,
    applyQualityPreset,
    applyDebandPreset,
    updatePipelineParam,
    railSections,
    toggleSection,
  };
}
