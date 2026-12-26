/**
 * 音乐播放器右侧滑出播放队列抽屉（玻璃拟态，自适应 `haze` 深色与 `disc` 浅色主题）。
 *
 * 遵守 D257：统一使用 `useDismissableLayer` 处理点击外部与 `Esc` 关闭。
 * 防焦点窃取处理内聚于本文件，以免影响 `MusicStage.tsx` 的传输按钮计数（D174）。
 */

import { memo, useMemo, useRef, type JSX, type RefObject } from "react";

import type { TranslationKey } from "../../i18n";
import { useDismissableLayer } from "../../menu/useDismissableLayer";
import { useContainerRef, useVariableRowVirtualizer } from "../mediaPreviewVirtualRows";
import type { FileItem } from "../../shared/types";
import { HeartIcon, QueueIcon } from "./icons";
import type { MusicStyle } from "./musicStyle";
import { trackArtistOf, trackTitleOf } from "./trackInfo";

const QUEUE_ROW_HEIGHT = 48;

const preventFocus = (event: { preventDefault: () => void }) => {
  event.preventDefault();
};

const swallowKeys = (event: {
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

const MusicQueueRow = memo(function MusicQueueRow({
  file,
  index,
  isCurrent,
  favorited,
  top,
  onSelectFile,
  onToggleFavorite,
  favLabel,
}: {
  file: FileItem;
  index: number;
  isCurrent: boolean;
  favorited: boolean;
  top: number;
  onSelectFile: (fileId: string) => void;
  onToggleFavorite: (fileId: string) => void;
  favLabel: string;
}) {
  const title = trackTitleOf(file.relative_path);
  const artist = trackArtistOf(file.relative_path);
  return (
    <div
      className={isCurrent ? "player-queue-item is-current" : "player-queue-item"}
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        transform: `translateY(${top}px)`,
      }}
      onClick={() => onSelectFile(file.id)}
    >
      <span className="player-queue-idx">{index + 1}</span>
      <div className="player-queue-meta">
        <div className="player-queue-name">{title}</div>
        {artist ? <div className="player-queue-artist">{artist}</div> : null}
      </div>
      <button
        type="button"
        tabIndex={-1}
        onMouseDown={preventFocus}
        onKeyDown={swallowKeys}
        className={favorited ? "player-queue-fav is-active" : "player-queue-fav"}
        aria-label={favLabel}
        aria-pressed={favorited}
        onClick={(e) => {
          e.stopPropagation();
          onToggleFavorite(file.id);
        }}
      >
        <HeartIcon filled={favorited} />
      </button>
    </div>
  );
});

export function MusicQueueToggleButton({
  open,
  buttonRef,
  onClick,
  t,
}: {
  open: boolean;
  buttonRef: RefObject<HTMLButtonElement | null>;
  onClick: () => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}): JSX.Element {
  return (
    <button
      ref={buttonRef}
      type="button"
      tabIndex={-1}
      onMouseDown={preventFocus}
      onKeyDown={swallowKeys}
      className={open ? "player-queue-toggle is-open" : "player-queue-toggle"}
      aria-label={t("music.queue.toggle")}
      title={t("music.queue.toggle")}
      aria-expanded={open}
      onClick={onClick}
    >
      <QueueIcon />
    </button>
  );
}

export function MusicQueueDrawer({
  open,
  styleVariant,
  triggerRef,
  files,
  currentFileId,
  favoriteIds,
  onClose,
  onSelectFile,
  onToggleFavorite,
  t,
}: {
  open: boolean;
  styleVariant: MusicStyle;
  triggerRef: RefObject<HTMLButtonElement | null>;
  files: readonly FileItem[];
  currentFileId: string | null;
  favoriteIds: ReadonlySet<string>;
  onClose: () => void;
  onSelectFile: (fileId: string) => void;
  onToggleFavorite: (fileId: string) => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}): JSX.Element | null {
  const drawerRef = useRef<HTMLDivElement>(null);
  const listContainer = useContainerRef();

  useDismissableLayer({
    active: open,
    ownRef: drawerRef,
    triggerRef,
    onDismiss: onClose,
  });

  const rowHeights = useMemo(
    () => new Array<number>(files.length).fill(QUEUE_ROW_HEIGHT),
    [files.length],
  );
  const virtual = useVariableRowVirtualizer(
    listContainer.elementRef,
    rowHeights,
    listContainer.version,
  );

  if (!open) return null;

  return (
    <aside
      ref={drawerRef}
      className="player-queue-drawer"
      data-variant={styleVariant}
      aria-label={t("music.queue.title")}
    >
      <div className="player-queue-head">
        <span className="player-queue-title">{t("music.queue.title")}</span>
        <span className="player-queue-count">{t("music.queue.count", { count: files.length })}</span>
      </div>
      <div ref={listContainer.ref} className="player-queue-list">
        {files.length === 0 ? (
          <div className="player-queue-empty">{t("music.queue.empty")}</div>
        ) : (
          <div style={{ position: "relative", height: `${virtual.totalSize}px`, width: "100%" }}>
            {virtual.rows.map((vRow) => {
              const file = files[vRow.index];
              if (!file) return null;
              const favorited = favoriteIds.has(file.id);
              return (
                <MusicQueueRow
                  key={file.id}
                  file={file}
                  index={vRow.index}
                  isCurrent={file.id === currentFileId}
                  favorited={favorited}
                  top={vRow.start}
                  onSelectFile={onSelectFile}
                  onToggleFavorite={onToggleFavorite}
                  favLabel={t(favorited ? "music.favorite.remove" : "music.favorite.add")}
                />
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
}
