/**
 * 漫画预览面板：视图 / 封面尺寸 / 排序的面板设置读取与本会话覆盖。
 */

import { useEffect, useState } from "react";

import type { PanelRenderCtx } from "../../core/panelRegistry";
import { usePanelSettingValue } from "../../shared/settingValue";
import {
  clampMangaCoverSize,
  type MangaSortDir,
  type MangaSortKey,
} from "./mangaPreviewHelpers";
import type { MangaViewMode } from "./MangaPreviewToolbar";

export const MANGA_PREVIEW_PANEL_ID = "mangapreview";

function resolveView(raw: unknown): MangaViewMode {
  return raw === "list" || raw === "cover" || raw === "card" ? raw : "card";
}

function resolveSortKey(raw: unknown): MangaSortKey {
  return raw === "mtime" || raw === "size" || raw === "lastRead" || raw === "name" ? raw : "name";
}

function resolveSortDir(raw: unknown): MangaSortDir {
  return raw === "desc" || raw === "asc" ? raw : "asc";
}

export function useMangaPreviewSession(panelApi?: PanelRenderCtx["api"]) {
  const settingView = resolveView(
    usePanelSettingValue(MANGA_PREVIEW_PANEL_ID, "view", panelApi),
  );
  const settingCoverSize = Number(
    usePanelSettingValue(MANGA_PREVIEW_PANEL_ID, "coverSize", panelApi),
  );
  const settingSortKey = resolveSortKey(
    usePanelSettingValue(MANGA_PREVIEW_PANEL_ID, "sortKey", panelApi),
  );
  const settingSortDir = resolveSortDir(
    usePanelSettingValue(MANGA_PREVIEW_PANEL_ID, "sortDir", panelApi),
  );

  const [sessionView, setSessionView] = useState<MangaViewMode | null>(null);
  const [sessionCoverSize, setSessionCoverSize] = useState<number | null>(null);
  const [sessionSortKey, setSessionSortKey] = useState<MangaSortKey | null>(null);
  const [sessionSortDir, setSessionSortDir] = useState<MangaSortDir | null>(null);

  useEffect(() => setSessionView(null), [settingView]);
  useEffect(() => setSessionCoverSize(null), [settingCoverSize]);
  useEffect(() => setSessionSortKey(null), [settingSortKey]);
  useEffect(() => setSessionSortDir(null), [settingSortDir]);

  return {
    view: sessionView ?? settingView,
    setView: setSessionView,
    coverSize: clampMangaCoverSize(sessionCoverSize ?? settingCoverSize),
    setCoverSize: (next: number) => setSessionCoverSize(clampMangaCoverSize(next)),
    sortKey: sessionSortKey ?? settingSortKey,
    setSortKey: setSessionSortKey,
    sortDir: sessionSortDir ?? settingSortDir,
    setSortDir: setSessionSortDir,
  };
}
