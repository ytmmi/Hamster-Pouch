/**
 * 漫画预览面板右键上下文菜单：打开阅读 / 打开档案 / 自定义与恢复封面 / 标记管理 / 取消漫画标记。
 */

import { useState, type JSX } from "react";

import type { Translate } from "../../i18n";
import { ContextMenu } from "../../menu/ContextMenu";
import type { PanelMarksState } from "../../shared/panelMarks";
import { ObjectMarkMenuTree } from "../markMenu";

export interface MangaContextMenuProps {
  x: number;
  y: number;
  selectedCount: number;
  marks: readonly string[];
  availableMarks: readonly string[];
  panelMarks: PanelMarksState;
  onPersistPanelMarks: (next: PanelMarksState) => void;
  onToggleMark: (mark: string, on: boolean) => void;
  onOpenRead: () => void;
  onOpenProfile: () => void;
  onSetCover: () => void;
  onClearCover: () => void;
  onRemoveMangaMark: () => void;
  onClose: () => void;
  t: Translate;
}

export function MangaContextMenu({
  x,
  y,
  selectedCount,
  marks,
  availableMarks,
  panelMarks,
  onPersistPanelMarks,
  onToggleMark,
  onOpenRead,
  onOpenProfile,
  onSetCover,
  onClearCover,
  onRemoveMangaMark,
  onClose,
  t,
}: MangaContextMenuProps): JSX.Element {
  const [markOpen, setMarkOpen] = useState(false);

  return (
    <ContextMenu x={x} y={y}>
      {selectedCount === 1 && (
        <>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              onOpenRead();
              onClose();
            }}
          >
            {t("work.profile.startReading")}
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              onOpenProfile();
              onClose();
            }}
          >
            {t("panel.mangaprofile")}
          </button>
          <div className="menu-sep" />
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              onSetCover();
              onClose();
            }}
          >
            {t("book.cover.pickImage")}
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              onClearCover();
              onClose();
            }}
          >
            {t("book.cover.reset")}
          </button>
          <div className="menu-sep" />
        </>
      )}

      <button
        type="button"
        className="menu-item has-sub"
        onClick={() => setMarkOpen((v) => !v)}
      >
        {t("preview.filter.marks")} <span className="sub-arrow">▸</span>
      </button>
      {markOpen && (
        <div className="menu-sub">
          <ObjectMarkMenuTree
            ownMarks={marks}
            partialMarks={[]}
            inheritedMarks={[]}
            extraMarks={availableMarks}
            marks={panelMarks}
            onPersistMarks={onPersistPanelMarks}
            onToggleObjectMark={onToggleMark}
            onClose={onClose}
          />
        </div>
      )}

      <div className="menu-sep" />
      <button
        type="button"
        className="menu-item danger"
        onClick={() => {
          onRemoveMangaMark();
          onClose();
        }}
      >
        {t("manga.preview.removeMark")}
      </button>
    </ContextMenu>
  );
}
