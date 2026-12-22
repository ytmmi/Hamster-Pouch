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
  DEFAULT_RAIL_SECTIONS,
  EQ_PRESET_VALUES,
  PLAYER_EQ_BANDS,
  PLAYER_RANGES,
  VIDEO_ENHANCE_PRESET_VALUES,
  clampPlayerNumber,
  isPlayerAspectRatio,
  isPlayerEnhancePreset,
  isPlayerEqPreset,
  type PlayerAspectRatio,
  type PlayerEnhancePreset,
  type PlayerEqPreset,
  type PlayerRailSectionKey,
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
}

export type PlayerSettingGroup = "playback" | "video" | "audio" | "subtitle" | "stats";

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
};

const GROUP_KEYS: Record<PlayerSettingGroup, readonly (keyof PlayerSettings)[]> = {
  playback: ["playbackRate"],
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
  railSections: Record<PlayerRailSectionKey, boolean>;
  toggleSection: (key: PlayerRailSectionKey) => void;
}

export function usePlayerSettings(panelApi?: PanelRenderCtx["api"]): PlayerSettingsHandle {
  const [settings, setSettings] = useState<PlayerSettings>(DEFAULT_PLAYER_SETTINGS);
  const [railSections, setRailSections] =
    useState<Record<PlayerRailSectionKey, boolean>>(loadRailSections);
  const pendingTimersRef = useRef<Map<keyof PlayerSettings, number>>(new Map());
  const lastLocalWriteRef = useRef(0);

  const reload = useCallback(async () => {
    // 跳过刚由本组件写入触发的回声重读，避免拖动滑块时覆盖未落库的最新状态
    if (Date.now() - lastLocalWriteRef.current < SAVE_DEBOUNCE_MS + 180) {
      return;
    }
    try {
      const next = await readPlayerSettings();
      setSettings(next);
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

  return {
    settings,
    update,
    reset,
    resetGroup,
    resetAll,
    applyVideoPreset,
    applyEqPreset,
    railSections,
    toggleSection,
  };
}
