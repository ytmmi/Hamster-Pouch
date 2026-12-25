/**
 * 音乐预览网格单元：`card`（默认 1:1 正方形封面 + 曲名/艺人）与 `cover`（纯封面墙 + 悬停信息）。
 */

import type { DragEvent, JSX, MouseEvent } from "react";

import { MusicCoverArt } from "./MusicCoverArt";
import { formatMusicDuration, type MusicTrackEntry } from "./musicPreviewView";

export interface MusicTrackCellProps {
  entry: MusicTrackEntry;
  mode: "card" | "cover";
  selected: boolean;
  favorited: boolean;
  isCurrent: boolean;
  isPlaying: boolean;
  favoriteLabel: string;
  unfavoriteLabel: string;
  onSelect: (e: MouseEvent<HTMLDivElement>) => void;
  onDoubleClick: () => void;
  onContextMenu: (e: MouseEvent<HTMLDivElement>) => void;
  onDragStart: (e: DragEvent<HTMLDivElement>) => void;
  onToggleFavorite: () => void;
  onNeedCover: () => void;
}

export function MusicTrackCell({
  entry,
  mode,
  selected,
  favorited,
  isCurrent,
  isPlaying,
  favoriteLabel,
  unfavoriteLabel,
  onSelect,
  onDoubleClick,
  onContextMenu,
  onDragStart,
  onToggleFavorite,
  onNeedCover,
}: MusicTrackCellProps): JSX.Element {
  const subtitle = entry.artist ?? entry.album ?? entry.ext.toUpperCase();
  return (
    <div
      className={`mup-cell is-${mode}${selected ? " is-selected" : ""}${isCurrent ? " is-current" : ""}`}
      role="option"
      aria-selected={selected}
      draggable
      onClick={onSelect}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      onDragStart={onDragStart}
      title={entry.artist ? `${entry.title} — ${entry.artist}` : entry.title}
    >
      <div className="mup-cover-wrap">
        <MusicCoverArt
          title={entry.title}
          coverPath={entry.coverPath}
          coverColor={entry.coverColor}
          favorited={favorited}
          isCurrent={isCurrent}
          isPlaying={isPlaying}
          favoriteLabel={favoriteLabel}
          unfavoriteLabel={unfavoriteLabel}
          onToggleFavorite={onToggleFavorite}
          onNeedCover={onNeedCover}
        />
        {mode === "cover" && (
          <div className="mup-cover-overlay">
            <span className="mup-cover-overlay-title">{entry.title}</span>
            <span className="mup-cover-overlay-sub">{subtitle}</span>
          </div>
        )}
      </div>

      {mode === "card" && (
        <div className="mup-card-meta">
          <div className="mup-card-title">{entry.title}</div>
          <div className="mup-card-sub">
            <span className="mup-card-artist">{subtitle}</span>
            {entry.durationMs ? (
              <span className="mup-card-dur">{formatMusicDuration(entry.durationMs)}</span>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
