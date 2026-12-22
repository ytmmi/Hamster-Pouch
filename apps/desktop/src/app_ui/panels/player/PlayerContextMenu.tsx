/**
 * 媒体播放器自定义右键菜单（复用 `menu/ContextMenu` + `useDismissableLayer`）：
 * 分组：播放控制 / 画面与轨道（含当前帧截图 & 复制当前帧） / 面板与文件。
 */

import { useState, type JSX } from "react";
import { ContextMenu } from "../../menu/ContextMenu";
import { useDismissableLayer } from "../../menu/useDismissableLayer";
import type { TranslationKey, Translate } from "../../i18n";
import type { PlayerAudioTrack, PlayerSubtitleTrack } from "../../shared/api/player";
import {
  PLAYER_ASPECT_RATIOS,
  PLAYER_SPEED_PRESETS,
  formatAudioTrackLabel,
  formatCodecUpper,
  readableLanguage,
  type PlayerAspectRatio,
} from "./playerSettings";

type SubmenuId = "speed" | "ab" | "aspect" | "rotation" | "audio" | "subtitle" | null;

export interface PlayerContextMenuProps {
  menu: { x: number; y: number } | null;
  onClose: () => void;
  paused: boolean;
  onTogglePlay: () => void;
  playbackRate: number;
  onSetSpeed: (rate: number) => void;
  abEnabled: boolean;
  hasAbPoints: boolean;
  onSetPointA: () => void;
  onSetPointB: () => void;
  onToggleAb: () => void;
  onClearAb: () => void;
  aspectRatio: PlayerAspectRatio;
  onSetAspectRatio: (ratio: PlayerAspectRatio) => void;
  onRotateCW: () => void;
  onRotateCCW: () => void;
  onToggleFlipH: () => void;
  onToggleFlipV: () => void;
  onResetGeometry: () => void;
  audioTracks: readonly PlayerAudioTrack[];
  activeAudioIndex: number;
  onSelectAudio: (idx: number) => void;
  subtitleTracks: readonly PlayerSubtitleTrack[];
  activeSubtitleId: string | null;
  onSelectSubtitle: (track: PlayerSubtitleTrack | null) => void;
  onImportSubtitle: () => void;
  onCaptureFrame: () => void;
  onCopyFrame: () => void;
  railOpen: boolean;
  onToggleRail: () => void;
  osdEnabled: boolean;
  onToggleOsd: () => void;
  onCopyPath: () => void;
  onRevealInExplorer: () => void;
  t: Translate;
}

export function PlayerContextMenu({
  menu,
  onClose,
  paused,
  onTogglePlay,
  playbackRate,
  onSetSpeed,
  abEnabled,
  hasAbPoints,
  onSetPointA,
  onSetPointB,
  onToggleAb,
  onClearAb,
  aspectRatio,
  onSetAspectRatio,
  onRotateCW,
  onRotateCCW,
  onToggleFlipH,
  onToggleFlipV,
  onResetGeometry,
  audioTracks,
  activeAudioIndex,
  onSelectAudio,
  subtitleTracks,
  activeSubtitleId,
  onSelectSubtitle,
  onImportSubtitle,
  onCaptureFrame,
  onCopyFrame,
  railOpen,
  onToggleRail,
  osdEnabled,
  onToggleOsd,
  onCopyPath,
  onRevealInExplorer,
  t,
}: PlayerContextMenuProps): JSX.Element | null {
  const [sub, setSub] = useState<SubmenuId>(null);

  useDismissableLayer({
    active: menu !== null,
    onDismiss: () => {
      setSub(null);
      onClose();
    },
  });

  if (!menu) {
    return null;
  }

  const toggleSub = (id: SubmenuId) => setSub((prev) => (prev === id ? null : id));
  const runAndClose = (fn: () => void) => {
    setSub(null);
    onClose();
    fn();
  };

  return (
    <ContextMenu x={menu.x} y={menu.y}>
      {/* 分组 1：播放控制 */}
      <button type="button" className="menu-item" onClick={() => runAndClose(onTogglePlay)}>
        <span>{paused ? t("player.menu.play") : t("player.menu.pause")}</span>
        <span className="menu-shortcut">Space</span>
      </button>

      <button type="button" className="menu-item has-sub" onClick={() => toggleSub("speed")}>
        <span>{t("player.menu.speed")}</span>
        <span className="sub-arrow">{sub === "speed" ? "▾" : "▸"}</span>
      </button>
      {sub === "speed" && (
        <div className="menu-sub">
          {PLAYER_SPEED_PRESETS.map((rate) => (
            <button
              key={rate}
              type="button"
              className="menu-item"
              onClick={() => runAndClose(() => onSetSpeed(rate))}
            >
              {Math.abs(playbackRate - rate) < 0.01 ? "✓ " : "  "}
              {rate}x
            </button>
          ))}
        </div>
      )}

      <button type="button" className="menu-item has-sub" onClick={() => toggleSub("ab")}>
        <span>{t("player.menu.abLoop")}</span>
        <span className="sub-arrow">{sub === "ab" ? "▾" : "▸"}</span>
      </button>
      {sub === "ab" && (
        <div className="menu-sub">
          <button type="button" className="menu-item" onClick={() => runAndClose(onSetPointA)}>
            {t("player.playback.setA")}
          </button>
          <button type="button" className="menu-item" onClick={() => runAndClose(onSetPointB)}>
            {t("player.playback.setB")}
          </button>
          <button
            type="button"
            className="menu-item"
            disabled={!hasAbPoints}
            onClick={() => runAndClose(onToggleAb)}
          >
            {abEnabled ? "✓ " : ""}
            {t("player.playback.abEnable")}
          </button>
          <button type="button" className="menu-item" onClick={() => runAndClose(onClearAb)}>
            {t("player.playback.clearAb")}
          </button>
        </div>
      )}

      <div className="menu-sep" />

      {/* 分组 2：画面与轨道 */}
      <button type="button" className="menu-item has-sub" onClick={() => toggleSub("aspect")}>
        <span>{t("player.menu.aspect")}</span>
        <span className="sub-arrow">{sub === "aspect" ? "▾" : "▸"}</span>
      </button>
      {sub === "aspect" && (
        <div className="menu-sub">
          {PLAYER_ASPECT_RATIOS.map((ratio) => {
            const key = ratio === "16:9" ? "16x9" : ratio === "4:3" ? "4x3" : ratio;
            return (
              <button
                key={ratio}
                type="button"
                className="menu-item"
                onClick={() => runAndClose(() => onSetAspectRatio(ratio))}
              >
                {aspectRatio === ratio ? "✓ " : "  "}
                {t(`player.aspect.${key}` as TranslationKey)}
              </button>
            );
          })}
        </div>
      )}

      <button type="button" className="menu-item has-sub" onClick={() => toggleSub("rotation")}>
        <span>{t("player.menu.rotation")}</span>
        <span className="sub-arrow">{sub === "rotation" ? "▾" : "▸"}</span>
      </button>
      {sub === "rotation" && (
        <div className="menu-sub">
          <button type="button" className="menu-item" onClick={() => runAndClose(onRotateCW)}>
            {t("player.menu.rotateCW")}
          </button>
          <button type="button" className="menu-item" onClick={() => runAndClose(onRotateCCW)}>
            {t("player.menu.rotateCCW")}
          </button>
          <button type="button" className="menu-item" onClick={() => runAndClose(onToggleFlipH)}>
            {t("player.video.flipH")}
          </button>
          <button type="button" className="menu-item" onClick={() => runAndClose(onToggleFlipV)}>
            {t("player.video.flipV")}
          </button>
          <button type="button" className="menu-item" onClick={() => runAndClose(onResetGeometry)}>
            {t("player.video.resetGeometry")}
          </button>
        </div>
      )}

      <button type="button" className="menu-item has-sub" onClick={() => toggleSub("audio")}>
        <span>{t("player.menu.audioTracks")}</span>
        <span className="sub-arrow">{sub === "audio" ? "▾" : "▸"}</span>
      </button>
      {sub === "audio" && (
        <div className="menu-sub">
          {audioTracks.length === 0 ? (
            <div className="menu-item static">{t("player.tracks.noAudio")}</div>
          ) : (
            audioTracks.map((track) => (
              <button
                key={track.stream_index}
                type="button"
                className="menu-item"
                onClick={() => runAndClose(() => onSelectAudio(track.audio_index))}
              >
                {track.audio_index === activeAudioIndex ? "✓ " : "  "}
                {formatAudioTrackLabel(track)}
              </button>
            ))
          )}
        </div>
      )}

      <button type="button" className="menu-item has-sub" onClick={() => toggleSub("subtitle")}>
        <span>{t("player.menu.subtitles")}</span>
        <span className="sub-arrow">{sub === "subtitle" ? "▾" : "▸"}</span>
      </button>
      {sub === "subtitle" && (
        <div className="menu-sub player-menu-scroll">
          <button
            type="button"
            className="menu-item"
            onClick={() => runAndClose(() => onSelectSubtitle(null))}
          >
            {activeSubtitleId === null ? "✓ " : "  "}
            {t("player.tracks.subtitleOff")}
          </button>
          {subtitleTracks.map((track) => (
            <button
              key={track.id}
              type="button"
              className="menu-item"
              onClick={() => runAndClose(() => onSelectSubtitle(track))}
            >
              {track.id === activeSubtitleId ? "✓ " : "  "}
              {track.language ? `${readableLanguage(track.language)} · ` : ""}
              {track.title ?? formatCodecUpper(track.codec)}
            </button>
          ))}
          <button type="button" className="menu-item" onClick={() => runAndClose(onImportSubtitle)}>
            {t("player.tracks.importSubtitle")}
          </button>
        </div>
      )}

      <button type="button" className="menu-item" onClick={() => runAndClose(onCaptureFrame)}>
        <span>{t("player.menu.captureFrame")}</span>
        <span className="menu-shortcut">Ctrl+Shift+S</span>
      </button>
      <button type="button" className="menu-item" onClick={() => runAndClose(onCopyFrame)}>
        <span>{t("player.menu.copyFrame")}</span>
        <span className="menu-shortcut">Ctrl+Shift+C</span>
      </button>

      <div className="menu-sep" />

      {/* 分组 3：面板与文件 */}
      <button type="button" className="menu-item" onClick={() => runAndClose(onToggleRail)}>
        {railOpen ? "✓ " : ""}
        {t("player.menu.toggleRail")}
      </button>
      <button type="button" className="menu-item" onClick={() => runAndClose(onToggleOsd)}>
        {osdEnabled ? "✓ " : ""}
        {t("player.menu.toggleOsd")}
      </button>
      <button type="button" className="menu-item" onClick={() => runAndClose(onCopyPath)}>
        {t("player.menu.copyPath")}
      </button>
      <button type="button" className="menu-item" onClick={() => runAndClose(onRevealInExplorer)}>
        {t("player.menu.revealInExplorer")}
      </button>
    </ContextMenu>
  );
}
