/**
 * 音乐预览面板：视图 / 封面尺寸 / 排序的面板设置读取（4 源热更）与本会话覆盖。
 */

import { useEffect, useState } from "react";

import type { PanelRenderCtx } from "../../core/panelRegistry";
import { usePanelSettingValue } from "../../shared/settingValue";
import {
  clampMusicCoverSize,
  normalizeMusicSortDir,
  normalizeMusicSortKey,
  normalizeMusicView,
  type MusicSortDir,
  type MusicSortKey,
  type MusicViewMode,
} from "./musicPreviewView";

export const MUSIC_PREVIEW_PANEL_ID = "musicpreview";

export function useMusicPreviewSession(panelApi?: PanelRenderCtx["api"]) {
  const settingView = normalizeMusicView(
    usePanelSettingValue(MUSIC_PREVIEW_PANEL_ID, "view", panelApi),
  );
  const settingCoverSize = clampMusicCoverSize(
    usePanelSettingValue(MUSIC_PREVIEW_PANEL_ID, "coverSize", panelApi),
  );
  const settingSortKey = normalizeMusicSortKey(
    usePanelSettingValue(MUSIC_PREVIEW_PANEL_ID, "sortKey", panelApi),
  );
  const settingSortDir = normalizeMusicSortDir(
    usePanelSettingValue(MUSIC_PREVIEW_PANEL_ID, "sortDir", panelApi),
  );

  const [sessionView, setSessionView] = useState<MusicViewMode | null>(null);
  const [sessionCoverSize, setSessionCoverSize] = useState<number | null>(null);
  const [sessionSortKey, setSessionSortKey] = useState<MusicSortKey | null>(null);
  const [sessionSortDir, setSessionSortDir] = useState<MusicSortDir | null>(null);

  useEffect(() => setSessionView(null), [settingView]);
  useEffect(() => setSessionCoverSize(null), [settingCoverSize]);
  useEffect(() => setSessionSortKey(null), [settingSortKey]);
  useEffect(() => setSessionSortDir(null), [settingSortDir]);

  return {
    view: sessionView ?? settingView,
    setView: setSessionView,
    coverSize: clampMusicCoverSize(sessionCoverSize ?? settingCoverSize),
    setCoverSize: (next: number) => setSessionCoverSize(clampMusicCoverSize(next)),
    sortKey: sessionSortKey ?? settingSortKey,
    setSortKey: setSessionSortKey,
    sortDir: sessionSortDir ?? settingSortDir,
    setSortDir: setSessionSortDir,
  };
}
