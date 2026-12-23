import type { JSX } from "react";
import type { Translate } from "../../i18n";
import { ContextMenu } from "../../menu/ContextMenu";
import type { PanelMarksState } from "../../shared/panelMarks";
import type { AlbumItem } from "../../shared/types";
import { MarkMenuTree } from "../markMenu";

export interface AlbumContextMenuState {
  x: number;
  y: number;
  albumId: string;
}

const ALBUM_MEDIA_TYPE_OPTIONS = [
  { value: "unlimited", labelKey: "album.media.unlimited" },
  { value: "multimedia", labelKey: "album.media.media" },
  { value: "image", labelKey: "album.media.image" },
  { value: "video", labelKey: "album.media.video" },
  { value: "audio", labelKey: "album.media.audio" },
  { value: "document", labelKey: "album.media.document" },
  { value: "program", labelKey: "album.media.program" },
] as const;

export interface AlbumContextMenuProps {
  menu: AlbumContextMenuState;
  menuAlbum: AlbumItem | undefined;
  isSyncRoot: boolean;
  renaming: boolean;
  renameValue: string;
  creatingChild: boolean;
  childName: string;
  openMarkSub: boolean;
  openMediaTypeSub: boolean;
  menuAutoMarks: readonly string[];
  menuInheritedMarks: readonly string[];
  marks: PanelMarksState;
  onRenameValueChange: (value: string) => void;
  onStartRename: () => void;
  onCommitRename: (albumId: string, name: string) => void;
  onChildNameChange: (value: string) => void;
  onStartCreateChild: () => void;
  onCommitCreateChild: (parentId: string, name: string) => void;
  onExtractAlbum: (albumId: string) => void;
  onDeleteAlbum: (albumId: string) => void;
  onUnsyncAlbum: (albumId: string) => void;
  onToggleMarkSub: () => void;
  onToggleMediaTypeSub: () => void;
  onPersistMarks: (next: PanelMarksState) => void;
  onSetMediaType: (albumId: string, mediaType: string) => void;
  onClose: () => void;
  t: Translate;
}

export function AlbumContextMenu({
  menu,
  menuAlbum,
  isSyncRoot,
  renaming,
  renameValue,
  creatingChild,
  childName,
  openMarkSub,
  openMediaTypeSub,
  menuAutoMarks,
  menuInheritedMarks,
  marks,
  onRenameValueChange,
  onStartRename,
  onCommitRename,
  onChildNameChange,
  onStartCreateChild,
  onCommitCreateChild,
  onExtractAlbum,
  onDeleteAlbum,
  onUnsyncAlbum,
  onToggleMarkSub,
  onToggleMediaTypeSub,
  onPersistMarks,
  onSetMediaType,
  onClose,
  t,
}: AlbumContextMenuProps): JSX.Element {
  return (
    <ContextMenu x={menu.x} y={menu.y}>
      {renaming ? (
        <div className="menu-item-row">
          <input
            className="menu-input"
            value={renameValue}
            autoFocus
            placeholder={t("album.name")}
            onChange={(e) => onRenameValueChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                onCommitRename(menu.albumId, renameValue);
                onClose();
              }
            }}
          />
          <button
            className="menu-item small"
            onClick={() => {
              onCommitRename(menu.albumId, renameValue);
              onClose();
            }}
          >
            ✓
          </button>
        </div>
      ) : (
        <button className="menu-item" onClick={onStartRename}>
          {t("album.rename")}
        </button>
      )}

      {creatingChild ? (
        <div className="menu-item-row">
          <input
            className="menu-input"
            value={childName}
            autoFocus
            placeholder={t("album.name")}
            onChange={(e) => onChildNameChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                onCommitCreateChild(menu.albumId, childName);
                onClose();
              }
            }}
          />
          <button
            className="menu-item small"
            onClick={() => {
              onCommitCreateChild(menu.albumId, childName);
              onClose();
            }}
          >
            ✓
          </button>
        </div>
      ) : (
        <button className="menu-item" onClick={onStartCreateChild}>
          {t("album.createChild")}
        </button>
      )}

      {menuAlbum !== undefined && menuAlbum.parent_album_id !== null && (
        <button
          className="menu-item"
          onClick={() => {
            onExtractAlbum(menu.albumId);
            onClose();
          }}
        >
          {t("album.extract")}
        </button>
      )}

      <button
        className="menu-item danger"
        onClick={() => {
          onDeleteAlbum(menu.albumId);
          onClose();
        }}
      >
        {t("album.delete")}
      </button>

      {menuAlbum !== undefined && isSyncRoot && (
        <button
          className="menu-item"
          onClick={() => {
            onUnsyncAlbum(menu.albumId);
            onClose();
          }}
        >
          {t("album.unsync")}
        </button>
      )}

      <button className="menu-item has-sub" onClick={onToggleMarkSub}>
        {t("mark.add")} <span className="sub-arrow">{openMarkSub ? "▾" : "▸"}</span>
      </button>
      {openMarkSub && (
        <div className="menu-sub">
          <MarkMenuTree
            scope="albums"
            targetKey={menu.albumId}
            autoMarks={menuAutoMarks}
            inheritedMarks={menuInheritedMarks}
            marks={marks}
            onPersist={onPersistMarks}
            onClose={onClose}
          />
        </div>
      )}

      <button className="menu-item has-sub" onClick={onToggleMediaTypeSub}>
        {t("album.mediaType.set")}{" "}
        <span className="sub-arrow">{openMediaTypeSub ? "▾" : "▸"}</span>
      </button>
      {openMediaTypeSub && (
        <div className="menu-sub">
          {ALBUM_MEDIA_TYPE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              className="menu-item"
              onClick={() => {
                onSetMediaType(menu.albumId, opt.value);
                onClose();
              }}
            >
              {t(opt.labelKey)}
            </button>
          ))}
        </div>
      )}
    </ContextMenu>
  );
}
