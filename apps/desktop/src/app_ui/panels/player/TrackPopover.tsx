/**
 * 控制栏「语言和字幕」按钮与向上浮层（位于音量图标左侧，接 `useDismissableLayer` 统一收起）。
 */

import { useRef, type JSX } from "react";
import { useDismissableLayer } from "../../menu/useDismissableLayer";
import { LanguageSubtitleIcon } from "../shared/icons";
import type { Translate } from "../../i18n";
import type { PlayerAudioTrack, PlayerSubtitleTrack } from "../../shared/api/player";
import { formatAudioTrackLabel, formatCodecUpper, readableLanguage } from "./playerSettings";

export interface TrackPopoverProps {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  disabled?: boolean;
  loading?: boolean;
  audioTracks: readonly PlayerAudioTrack[];
  activeAudioIndex: number;
  onSelectAudio: (audioIndex: number) => void;
  subtitleTracks: readonly PlayerSubtitleTrack[];
  activeSubtitleId: string | null;
  onSelectSubtitle: (track: PlayerSubtitleTrack | null) => void;
  onImportSubtitle: () => void;
  t: Translate;
}

function subtitleLabel(track: PlayerSubtitleTrack, t: Translate): string {
  const parts: string[] = [];
  if (track.language) {
    parts.push(readableLanguage(track.language));
  }
  if (track.title && track.title.trim()) {
    parts.push(track.title.trim());
  }
  if (parts.length === 0) {
    parts.push(formatCodecUpper(track.codec));
  }
  if (track.is_forced) {
    parts.push(`[${t("player.tracks.forcedTag")}]`);
  }
  return parts.join(" · ");
}

export function TrackPopover({
  open,
  onToggle,
  onClose,
  disabled = false,
  loading = false,
  audioTracks,
  activeAudioIndex,
  onSelectAudio,
  subtitleTracks,
  activeSubtitleId,
  onSelectSubtitle,
  onImportSubtitle,
  t,
}: TrackPopoverProps): JSX.Element {
  const boxRef = useRef<HTMLDivElement>(null);

  useDismissableLayer({
    active: open,
    ownRef: boxRef,
    onDismiss: onClose,
  });

  const externalSubs = subtitleTracks.filter((s) => s.source === "external");
  const embeddedSubs = subtitleTracks.filter((s) => s.source === "embedded");
  const hasActiveSub = activeSubtitleId !== null;

  return (
    <div className="player-track" ref={boxRef}>
      <button
        type="button"
        className={`player-track-btn${open ? " is-open" : ""}${hasActiveSub ? " has-sub" : ""}`}
        tabIndex={-1}
        disabled={disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onToggle}
        aria-label={t("player.tracks")}
        aria-expanded={open}
        title={t("player.tracks")}
      >
        <LanguageSubtitleIcon size={18} />
      </button>

      {open && (
        <div className="player-track-pop" role="menu">
          {loading && <div className="player-track-empty dim">{t("player.tracks.loading")}</div>}

          <div className="player-track-section">
            <div className="player-track-head">{t("player.tracks.audio")}</div>
            {audioTracks.length === 0 ? (
              <div className="player-track-empty dim">{t("player.tracks.noAudio")}</div>
            ) : (
              <div className="player-track-list">
                {audioTracks.map((track) => {
                  const selected = track.audio_index === activeAudioIndex;
                  return (
                    <button
                      key={track.stream_index}
                      type="button"
                      className={`player-track-item${selected ? " is-active" : ""}`}
                      onClick={() => {
                        onSelectAudio(track.audio_index);
                        onClose();
                      }}
                    >
                      <span className="player-track-check">{selected ? "✓" : ""}</span>
                      <span className="player-track-name">{formatAudioTrackLabel(track)}</span>
                      {track.is_default && (
                        <span className="player-track-badge">{t("player.tracks.defaultTag")}</span>
                      )}
                    </button>
                  );
                })}
                {audioTracks.length === 1 && (
                  <div className="player-track-hint dim">{t("player.tracks.singleAudio")}</div>
                )}
              </div>
            )}
          </div>

          <div className="player-track-divider" />

          <div className="player-track-section">
            <div className="player-track-head">{t("player.tracks.subtitle")}</div>
            <div className="player-track-list">
              <button
                type="button"
                className={`player-track-item${activeSubtitleId === null ? " is-active" : ""}`}
                onClick={() => {
                  onSelectSubtitle(null);
                  onClose();
                }}
              >
                <span className="player-track-check">{activeSubtitleId === null ? "✓" : ""}</span>
                <span className="player-track-name">{t("player.tracks.subtitleOff")}</span>
              </button>

              {externalSubs.length > 0 && (
                <>
                  <div className="player-track-subhead">{t("player.tracks.subtitleExternal")}</div>
                  {externalSubs.map((track) => {
                    const selected = track.id === activeSubtitleId;
                    return (
                      <button
                        key={track.id}
                        type="button"
                        className={`player-track-item${selected ? " is-active" : ""}`}
                        onClick={() => {
                          onSelectSubtitle(track);
                          onClose();
                        }}
                      >
                        <span className="player-track-check">{selected ? "✓" : ""}</span>
                        <span className="player-track-name">{subtitleLabel(track, t)}</span>
                        <span className="player-track-badge">{formatCodecUpper(track.codec)}</span>
                      </button>
                    );
                  })}
                </>
              )}

              {embeddedSubs.length > 0 && (
                <>
                  <div className="player-track-subhead">{t("player.tracks.subtitleEmbedded")}</div>
                  {embeddedSubs.map((track) => {
                    const selected = track.id === activeSubtitleId;
                    return (
                      <button
                        key={track.id}
                        type="button"
                        className={`player-track-item${selected ? " is-active" : ""}`}
                        onClick={() => {
                          onSelectSubtitle(track);
                          onClose();
                        }}
                      >
                        <span className="player-track-check">{selected ? "✓" : ""}</span>
                        <span className="player-track-name">{subtitleLabel(track, t)}</span>
                        <span className="player-track-badge">{formatCodecUpper(track.codec)}</span>
                      </button>
                    );
                  })}
                </>
              )}

              {subtitleTracks.length === 0 && (
                <div className="player-track-empty dim">{t("player.tracks.noSubtitle")}</div>
              )}
            </div>

            <button
              type="button"
              className="player-track-import"
              onClick={() => {
                onClose();
                onImportSubtitle();
              }}
            >
              {t("player.tracks.importSubtitle")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
