/**
 * 音乐预览面板的设置项声明（从 `panels.ts` 拆出，与 `playerPanelSettings.ts` 同款）。
 */

import type { PanelSettingDecl } from "./panels";

export const MUSIC_PREVIEW_PANEL_SETTINGS: readonly PanelSettingDecl[] = [
  {
    key: "view",
    kind: "select",
    title_key: "musicpreview.settings.view",
    default: "card",
    options: [
      { value: "card", title_key: "musicpreview.settings.view.card" },
      { value: "cover", title_key: "musicpreview.settings.view.cover" },
      { value: "list", title_key: "musicpreview.settings.view.list" },
    ],
  },
  {
    key: "coverSize",
    kind: "numberInput",
    title_key: "musicpreview.settings.coverSize",
    default: 160,
    min: 100,
    max: 260,
    step: 10,
  },
  {
    key: "sortKey",
    kind: "select",
    title_key: "musicpreview.settings.sortKey",
    default: "name",
    divider_before: true,
    options: [
      { value: "name", title_key: "musicpreview.settings.sortKey.name" },
      { value: "title", title_key: "musicpreview.settings.sortKey.title" },
      { value: "artist", title_key: "musicpreview.settings.sortKey.artist" },
      { value: "album", title_key: "musicpreview.settings.sortKey.album" },
      { value: "mtime", title_key: "musicpreview.settings.sortKey.mtime" },
      { value: "size", title_key: "musicpreview.settings.sortKey.size" },
      { value: "duration", title_key: "musicpreview.settings.sortKey.duration" },
      { value: "ext", title_key: "musicpreview.settings.sortKey.ext" },
    ],
  },
  {
    key: "sortDir",
    kind: "select",
    title_key: "musicpreview.settings.sortDir",
    default: "asc",
    options: [
      { value: "asc", title_key: "musicpreview.settings.sortDir.asc" },
      { value: "desc", title_key: "musicpreview.settings.sortDir.desc" },
    ],
  },
];
