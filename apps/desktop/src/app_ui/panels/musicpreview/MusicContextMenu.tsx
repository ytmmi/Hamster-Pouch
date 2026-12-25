/**
 * 音乐预览面板右键菜单（遵守 D257：统一 `ContextMenu` + `useDismissableLayer`）。
 */

import { useRef, useState, type JSX } from "react";

import type { Translate } from "../../i18n";
import { ContextMenu } from "../../menu/ContextMenu";
import { useDismissableLayer } from "../../menu/useDismissableLayer";
import type { PanelMarksState } from "../../shared/panelMarks";
import { ObjectMarkMenuTree } from "../markMenu";
import type { MusicTrackEntry } from "./musicPreviewView";

const COVER_COLOR_PRESETS = [
  "#3b82f6",
  "#8b5cf6",
  "#ec4899",
  "#ef4444",
  "#f59e0b",
  "#10b981",
  "#06b6d4",
  "#475569",
] as const;

export interface MusicContextMenuProps {
  t: Translate;
  x: number;
  y: number;
  entry: MusicTrackEntry;
  selectedIds: readonly string[];
  favorited: boolean;
  panelMarks: PanelMarksState;
  inAlbum: boolean;
  onClose: () => void;
  onPlay: () => void;
  onToggleFavorite: () => void;
  onBatchFavorite: (favorited: boolean) => void;
  onPickCoverImage: () => void;
  onSetCoverColor: (hex: string) => void;
  onClearCover: () => void;
  onPersistMarks: (next: PanelMarksState) => void;
  onToggleMark: (mark: string, add: boolean) => void;
  onReveal: () => void;
  onDelete: () => void;
}

export function MusicContextMenu({
  t,
  x,
  y,
  entry,
  selectedIds,
  favorited,
  panelMarks,
  inAlbum,
  onClose,
  onPlay,
  onToggleFavorite,
  onBatchFavorite,
  onPickCoverImage,
  onSetCoverColor,
  onClearCover,
  onPersistMarks,
  onToggleMark,
  onReveal,
  onDelete,
}: MusicContextMenuProps): JSX.Element {
  const menuRef = useRef<HTMLDivElement>(null);
  const [showColors, setShowColors] = useState(false);

  useDismissableLayer({
    active: true,
    ownRef: menuRef,
    onDismiss: onClose,
  });

  const multi = selectedIds.length > 1;

  return (
    <ContextMenu x={x} y={y}>
      <div ref={menuRef} className="mup-context-menu">
        <button
          type="button"
          className="menu-item first"
          onClick={() => {
            onPlay();
            onClose();
          }}
        >
          {t("musicpreview.menu.play")}
        </button>

        {!multi ? (
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              onToggleFavorite();
              onClose();
            }}
          >
            {favorited ? t("music.favorite.remove") : t("music.favorite.add")}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                onBatchFavorite(true);
                onClose();
              }}
            >
              {t("musicpreview.menu.favoriteSelected", { count: selectedIds.length })}
            </button>
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                onBatchFavorite(false);
                onClose();
              }}
            >
              {t("musicpreview.menu.unfavoriteSelected", { count: selectedIds.length })}
            </button>
          </>
        )}

        <div className="menu-sep" />

        <button
          type="button"
          className="menu-item"
          onClick={() => {
            onPickCoverImage();
            onClose();
          }}
        >
          {t("musicpreview.menu.setCoverImage")}
        </button>
        <button
          type="button"
          className="menu-item"
          onClick={() => setShowColors((prev) => !prev)}
        >
          {t("musicpreview.menu.setCoverColor")}
        </button>
        {showColors && (
          <div className="mup-color-swatches">
            {COVER_COLOR_PRESETS.map((hex) => (
              <button
                key={hex}
                type="button"
                className="mup-color-swatch"
                style={{ backgroundColor: hex }}
                aria-label={hex}
                title={hex}
                onClick={() => {
                  onSetCoverColor(hex);
                  onClose();
                }}
              />
            ))}
          </div>
        )}
        {entry.hasCoverOverride && (
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              onClearCover();
              onClose();
            }}
          >
            {t("musicpreview.menu.clearCover")}
          </button>
        )}

        <div className="menu-sep" />

        <ObjectMarkMenuTree
          ownMarks={entry.file.marks}
          marks={panelMarks}
          onPersistMarks={onPersistMarks}
          onToggleObjectMark={(mark, add) => onToggleMark(mark, add)}
          onClose={onClose}
        />

        <div className="menu-sep" />
        <button
          type="button"
          className="menu-item"
          onClick={() => {
            onReveal();
            onClose();
          }}
        >
          {t("musicpreview.menu.reveal")}
        </button>
        <button
          type="button"
          className="menu-item"
          onClick={() => {
            onDelete();
            onClose();
          }}
        >
          {inAlbum
            ? t("media.removeFromAlbumAction")
            : multi
              ? t("media.deleteCount", { count: selectedIds.length })
              : t("media.delete")}
        </button>
      </div>
    </ContextMenu>
  );
}
