/**
 * 1:1 正方形音乐封面组件（`musicpreview` 面板核心视觉单元）。
 *
 * 优先级：用户自定义/内嵌/同目录图片 → 用户自定义纯色 → 曲名渐变占位块。
 */

import { memo, useEffect, useState, type JSX, type MouseEvent } from "react";

import { assetUrl } from "../../shared/assetUrl";
import { useMusicCover } from "./musicCoverStore";
import { placeholderGradientForTitle } from "./musicPreviewView";

export interface MusicCoverArtProps {
  repoId?: string;
  fileId?: string;
  title: string;
  coverPath: string | null;
  coverColor: string | null;
  favorited: boolean;
  isCurrent: boolean;
  isPlaying: boolean;
  showBadges?: boolean;
  favoriteLabel: string;
  unfavoriteLabel: string;
  onToggleFavorite?: (e: MouseEvent<HTMLButtonElement>) => void;
  onNeedCover?: () => void;
  className?: string;
}

export const MusicCoverArt = memo(function MusicCoverArt({
  repoId = "",
  fileId = "",
  title,
  coverPath: propCoverPath,
  coverColor: propCoverColor,
  favorited,
  isCurrent,
  isPlaying,
  showBadges = true,
  favoriteLabel,
  unfavoriteLabel,
  onToggleFavorite,
  onNeedCover,
  className,
}: MusicCoverArtProps): JSX.Element {
  const { coverPath, coverColor } = useMusicCover(repoId, fileId, propCoverPath, propCoverColor);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [coverPath]);

  useEffect(() => {
    if (!coverPath && !coverColor && onNeedCover) {
      onNeedCover();
    }
  }, [coverPath, coverColor, onNeedCover]);

  const showImage = Boolean(coverPath && !imgFailed);
  const bgStyle = showImage
    ? undefined
    : coverColor
      ? { background: coverColor }
      : { background: placeholderGradientForTitle(title) };

  return (
    <div
      className={`mup-cover${showImage ? " has-image" : " is-placeholder"}${className ? ` ${className}` : ""}`}
      style={bgStyle}
    >
      {showImage ? (
        <img
          src={assetUrl(coverPath!)}
          alt={title}
          decoding="async"
          draggable={false}
          onError={() => setImgFailed(true)}
        />
      ) : (
        <span className="mup-cover-placeholder-text">{title}</span>
      )}

      {showBadges && isCurrent && (
        <span
          className={`mup-playing-badge${isPlaying ? " is-playing" : ""}`}
          aria-hidden="true"
        >
          <span />
          <span />
          <span />
        </span>
      )}

      {showBadges && onToggleFavorite && (
        <button
          type="button"
          className={`mup-fav-badge${favorited ? " is-active" : ""}`}
          aria-label={favorited ? unfavoriteLabel : favoriteLabel}
          title={favorited ? unfavoriteLabel : favoriteLabel}
          aria-pressed={favorited}
          onMouseDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavorite(e);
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
      )}
    </div>
  );
});
