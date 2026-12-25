/**
 * 音乐播放器的内联字形（D211）：传输控件、随机/循环、收藏、星标与队列图标。
 *
 * 收藏按钮（`FavoriteIcon`）支持真实交互切换与空心/实心双态（持久化到 `file_favorites`），
 * 防焦点窃取处理内聚在此文件中，以免干扰 `MusicStage.tsx` 对 5 个传输按钮的焦点门禁计数（D174）。
 */

import type { TranslationKey } from "../../i18n";

const preventButtonFocus = (event: { preventDefault: () => void }) => {
  event.preventDefault();
};

const blockButtonKeys = (event: {
  key: string;
  preventDefault: () => void;
  stopPropagation: () => void;
}) => {
  const blocked =
    event.key === " " ||
    event.key === "Enter" ||
    event.key === "Spacebar" ||
    event.key.startsWith("Arrow");
  if (!blocked) return;
  event.preventDefault();
  event.stopPropagation();
};

/** 交互式收藏按钮（暖金星标 / 玫瑰红心，实时同步 `favoriteStore`）。 */
export function FavoriteIcon({
  shape,
  favorited = false,
  disabled = false,
  onToggle,
  t,
}: {
  shape: "star" | "heart";
  favorited?: boolean;
  disabled?: boolean;
  onToggle?: () => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}) {
  const label = t(favorited ? "music.favorite.remove" : "music.favorite.add");
  return (
    <button
      type="button"
      tabIndex={-1}
      onMouseDown={preventButtonFocus}
      onKeyDown={blockButtonKeys}
      className={favorited ? "player-fav is-active" : "player-fav"}
      data-shape={shape}
      data-favorited={favorited ? "true" : "false"}
      aria-label={label}
      title={label}
      aria-pressed={favorited}
      disabled={disabled || !onToggle}
      onClick={() => onToggle?.()}
    >
      {shape === "star" ? <StarIcon filled={favorited} /> : <HeartIcon filled={favorited} />}
    </button>
  );
}

export function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path d="M8 5.5v13l11-6.5z" fill="currentColor" />
    </svg>
  );
}

export function PauseIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <rect x="7" y="5" width="3.5" height="14" rx="1" fill="currentColor" />
      <rect x="13.5" y="5" width="3.5" height="14" rx="1" fill="currentColor" />
    </svg>
  );
}

export function PrevIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path d="M19 5.5v13L8.5 12z" fill="currentColor" />
      <rect x="5" y="5.5" width="2.6" height="13" rx="1" fill="currentColor" />
    </svg>
  );
}

export function NextIcon() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path d="M5 5.5v13L15.5 12z" fill="currentColor" />
      <rect x="16.4" y="5.5" width="2.6" height="13" rx="1" fill="currentColor" />
    </svg>
  );
}

export function ShuffleIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path
        d="M4 7h3.2l8 10H20M4 17h3.2l3.1-3.9M15.4 7H20M20 7l-2.6-2.4M20 7l-2.6 2.4M20 17l-2.6-2.4M20 17l-2.6 2.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function RepeatIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path
        d="M7 6h9a3.5 3.5 0 0 1 3.5 3.5V12M17 18H8a3.5 3.5 0 0 1-3.5-3.5V12M7 6L9.6 3.6M7 6l2.6 2.4M17 18l-2.6 2.4M17 18l-2.6-2.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function RepeatOneIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path
        d="M7 6h9a3.5 3.5 0 0 1 3.5 3.5V12M17 18H8a3.5 3.5 0 0 1-3.5-3.5V12M7 6L9.6 3.6M7 6l2.6 2.4M17 18l-2.6 2.4M17 18l-2.6-2.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <text x="12" y="15.4" textAnchor="middle" fontSize="8.5" fill="currentColor">
        1
      </text>
    </svg>
  );
}

export function QueueIcon() {
  return (
    <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
      <path
        d="M4 6h16M4 12h12M4 18h8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <path d="M16 14.5l4.5 2.75L16 20v-5.5z" fill="currentColor" />
    </svg>
  );
}

export function StarIcon({ filled = false }: { filled?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true">
      <path
        d="M12 3.6l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.8l5.9-.9z"
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** 收藏爱心：未收藏为空心描边，已收藏为实心填充。 */
export function HeartIcon({ filled = false }: { filled?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path
        d="M12 20.5s-7.6-4.7-7.6-9.7A4.3 4.3 0 0 1 12 7.9a4.3 4.3 0 0 1 7.6 2.9c0 5-7.6 9.7-7.6 9.7z"
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}
