/**
 * 音乐预览列表行（`list` 视图：迷你 1:1 封面 + 曲名 / 艺人 / 专辑 / 格式 / 时长 / 收藏）。
 */

import { memo, useCallback, type DragEvent, type JSX, type MouseEvent } from "react";

import { MusicCoverArt } from "./MusicCoverArt";
import { formatMusicDuration, type MusicTrackEntry } from "./musicPreviewView";

export interface MusicTrackRowProps {
  repoId: string;
  entry: MusicTrackEntry;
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

export const MusicTrackRow = memo(function MusicTrackRow({
  repoId,
  entry,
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
}: MusicTrackRowProps): JSX.Element {
  const handleNeedCover = useCallback(() => onNeedCover(entry.file.id), [onNeedCover, entry.file.id]);
  return (
    <div
      className={`mup-row${selected ? " is-selected" : ""}${isCurrent ? " is-current" : ""}`}
      role="option"
      aria-selected={selected}
      draggable
      onClick={(e) => onSelect(entry, e)}
      onDoubleClick={() => onDoubleClick(entry)}
      onContextMenu={(e) => onContextMenu(entry, e)}
      onDragStart={(e) => onDragStart(entry, e)}
    >
      <div className="mup-row-cover">
        <MusicCoverArt
          repoId={repoId}
          fileId={entry.file.id}
          title={entry.title}
          coverPath={entry.coverPath}
          coverColor={entry.coverColor}
          favorited={favorited}
          isCurrent={isCurrent}
          isPlaying={isPlaying}
          showBadges={false}
          favoriteLabel={favoriteLabel}
          unfavoriteLabel={unfavoriteLabel}
          onNeedCover={handleNeedCover}
        />
      </div>
      <div className="mup-row-title">{entry.title}</div>
      <div className="mup-row-artist">{entry.artist ?? "—"}</div>
      <div className="mup-row-album">{entry.album ?? "—"}</div>
      <div className="mup-row-ext">{entry.ext ? entry.ext.toUpperCase() : "—"}</div>
      <div className="mup-row-dur">{formatMusicDuration(entry.durationMs)}</div>
      <button
        type="button"
        className={`mup-row-fav${favorited ? " is-active" : ""}`}
        aria-label={favorited ? unfavoriteLabel : favoriteLabel}
        title={favorited ? unfavoriteLabel : favoriteLabel}
        aria-pressed={favorited}
        onMouseDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onToggleFavorite(entry.file.id);
        }}
      >
        <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
          <path
            d="M12 20.5c-.3 0-.6-.1-.8-.3-3.6-3.1-7.2-6.2-7.2-10.1 0-2.7 2.1-4.8 4.7-4.8 1.5 0 2.9.8 3.3 1.7.4-.9 1.8-1.7 3.3-1.7 2.6 0 4.7 2.1 4.7 4.8 0 3.9-3.6 7-7.2 10.1-.2.2-.5.3-.8.3z"
            fill={favorited ? "currentColor" : "none"}
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinejoin="round"
          />
        </svg>
      </button>
    </div>
  );
});
