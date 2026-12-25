/**
 * 漫画阅读器设置读写 Hook（持久化至 `panel.mangareader.*`）。
 */

import { useCallback, useMemo } from "react";

import { panelSettingStorageKey } from "@hamster-pouch/config";

import type { PanelRenderCtx } from "../../core/panelRegistry";
import { publishSettingChanged } from "../../core/settingChangeStore";
import * as api from "../../shared/api";
import { usePanelSettingValue } from "../../shared/settingValue";
import type {
  MangaCanvasBg,
  MangaDirection,
  MangaFitMode,
  MangaLayoutMode,
} from "./mangaReaderHelpers";

export const MANGA_READER_PANEL_ID = "mangareader";

export interface MangaReaderSettings {
  layoutMode: MangaLayoutMode;
  direction: MangaDirection;
  fitMode: MangaFitMode;
  canvasBg: MangaCanvasBg;
  doubleCoverOffset: boolean;
  preloadAhead: number;
}

function normalizeLayoutMode(raw: unknown): MangaLayoutMode {
  return raw === "double" || raw === "strip" ? raw : "single";
}

function normalizeDirection(raw: unknown): MangaDirection {
  return raw === "ltr" ? "ltr" : "rtl";
}

function normalizeFitMode(raw: unknown): MangaFitMode {
  return raw === "width" || raw === "height" || raw === "original" ? raw : "contain";
}

function normalizeCanvasBg(raw: unknown): MangaCanvasBg {
  return raw === "theme" || raw === "black" ? raw : "dark";
}

function normalizePreloadAhead(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return 3;
  return Math.max(1, Math.min(10, Math.round(n)));
}

export function useMangaReaderSettings(panelApi?: PanelRenderCtx["api"]): {
  settings: MangaReaderSettings;
  updateSetting: <K extends keyof MangaReaderSettings>(
    key: K,
    value: MangaReaderSettings[K],
  ) => void;
} {
  const rawLayoutMode = usePanelSettingValue(MANGA_READER_PANEL_ID, "layoutMode", panelApi);
  const rawDirection = usePanelSettingValue(MANGA_READER_PANEL_ID, "direction", panelApi);
  const rawFitMode = usePanelSettingValue(MANGA_READER_PANEL_ID, "fitMode", panelApi);
  const rawCanvasBg = usePanelSettingValue(MANGA_READER_PANEL_ID, "canvasBg", panelApi);
  const rawDoubleCover = usePanelSettingValue(
    MANGA_READER_PANEL_ID,
    "doubleCoverOffset",
    panelApi,
  );
  const rawPreload = usePanelSettingValue(MANGA_READER_PANEL_ID, "preloadAhead", panelApi);

  const settings = useMemo<MangaReaderSettings>(
    () => ({
      layoutMode: normalizeLayoutMode(rawLayoutMode),
      direction: normalizeDirection(rawDirection),
      fitMode: normalizeFitMode(rawFitMode),
      canvasBg: normalizeCanvasBg(rawCanvasBg),
      doubleCoverOffset: typeof rawDoubleCover === "boolean" ? rawDoubleCover : true,
      preloadAhead: normalizePreloadAhead(rawPreload),
    }),
    [rawLayoutMode, rawDirection, rawFitMode, rawCanvasBg, rawDoubleCover, rawPreload],
  );

  const updateSetting = useCallback(
    <K extends keyof MangaReaderSettings>(key: K, value: MangaReaderSettings[K]) => {
      const storageKey = panelSettingStorageKey(MANGA_READER_PANEL_ID, key);
      void api
        .settingSet({ key: storageKey, value: value as string | number | boolean })
        .then(() => {
          publishSettingChanged(storageKey);
        })
        .catch(() => {
          // 写入失败由下一次读取回落默认值
        });
    },
    [],
  );

  return { settings, updateSetting };
}
