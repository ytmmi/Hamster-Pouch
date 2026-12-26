/**
 * 音乐预览网格单元：`card`（默认 1:1 正方形封面 + 曲名/艺人）与 `cover`（纯封面墙 + 悬停信息）。
 */

import { memo, useCallback, type DragEvent, type JSX, type MouseEvent } from "react";

import { MusicCoverArt } from "./MusicCoverArt";
import { formatMusicDuration, type MusicTrackEntry } from "./musicPreviewView";

export interface MusicTrackCellProps {
  repoId: string;
  entry: MusicTrackEntry;
  mode: "card" | "cover";
  selected: boolean;
  favorited: boolean;
  isCurrent: boolean;
  isPlaying: boolean;
  favoriteLabel: string;
  unfavoriteLabel: string;
  onSelect: (entry: MusicTrackEntry, e: MouseEvent<HTMLDivElement>) => void;
  onDoubleClick: (entry: MusicTrackEntry) => void;
  onContextMenu: (entry: MusicTrackEntry, e: MouseEvent<HTMLDivElement>) => void;
  onDragStart: (entry: MusicTrackEntry, e: DragEvent<HTMLDivElement>) => void;
  onToggleFavorite: (fileId: string) => void;
  onNeedCover: (fileId: string) => void;
}

export const MusicTrackCell = memo(function MusicTrackCell({
  repoId,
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
  const handleToggleFav = useCallback(() => onToggleFavorite(entry.file.id), [onToggleFavorite, entry.file.id]);
  const handleNeedCover = useCallback(() => onNeedCover(entry.file.id), [onNeedCover, entry.file.id]);
  return (
    <div
      className={`mup-cell is-${mode}${selected ? " is-selected" : ""}${isCurrent ? " is-current" : ""}`}
      role="option"
      aria-selected={selected}
      draggable
      onClick={(e) => onSelect(entry, e)}
      onDoubleClick={() => onDoubleClick(entry)}
      onContextMenu={(e) => onContextMenu(entry, e)}
      onDragStart={(e) => onDragStart(entry, e)}
      title={entry.artist ? `${entry.title} — ${entry.artist}` : entry.title}
    >
      <div className="mup-cover-wrap">
        <MusicCoverArt
          repoId={repoId}
          fileId={entry.file.id}
          title={entry.title}
          coverPath={entry.coverPath}
          coverColor={entry.coverColor}
          favorited={favorited}
          isCurrent={isCurrent}
          isPlaying={isPlaying}
          favoriteLabel={favoriteLabel}
          unfavoriteLabel={unfavoriteLabel}
          onToggleFavorite={handleToggleFav}
          onNeedCover={handleNeedCover}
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
});
