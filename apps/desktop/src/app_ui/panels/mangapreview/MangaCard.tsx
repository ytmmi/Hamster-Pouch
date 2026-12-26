/**
 * 漫画预览面板卡片单元（`memo` + 按需并发封面加载）。
 */

import { memo, useEffect, useState, type DragEvent, type JSX, type MouseEvent } from "react";

import type { MangaListItem } from "../../shared/api";
import { peekMangaCover, resolveMangaCover } from "./mangaCoverCache";
import type { MangaViewMode } from "./MangaPreviewToolbar";

export interface MangaCardProps {
  repoId: string;
  item: MangaListItem;
  view: MangaViewMode;
  selected: boolean;
  progressPct: number;
  coverSeed: number;
  onSelect: (item: MangaListItem, trigger: "click" | "double_click", e?: MouseEvent) => void;
  onContextMenu: (e: MouseEvent, item: MangaListItem) => void;
  onDragStart: (item: MangaListItem, e: DragEvent<HTMLButtonElement>) => void;
  onDragEnd: () => void;
}

export const MangaCard = memo(function MangaCard({
  repoId,
  item,
  view,
  selected,
  progressPct,
  coverSeed,
  onSelect,
  onContextMenu,
  onDragStart,
  onDragEnd,
}: MangaCardProps): JSX.Element {
  const [coverUrl, setCoverUrl] = useState<string>(
    () => peekMangaCover(repoId, item.id, coverSeed) ?? "",
  );

  useEffect(() => {
    const cached = peekMangaCover(repoId, item.id, coverSeed);
    if (cached !== undefined) {
      setCoverUrl((prev) => (prev === cached ? prev : cached));
      return;
    }
    let cancelled = false;
    void resolveMangaCover(repoId, item.id, coverSeed).then((url) => {
      if (!cancelled) {
        setCoverUrl((prev) => (prev === url ? prev : url));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [repoId, item.id, coverSeed]);

  return (
    <button
      type="button"
      draggable
      className={`manga-card${selected ? " selected" : ""}${view === "list" ? " is-list" : ""}`}
      onClick={(e) => onSelect(item, "click", e)}
      onDoubleClick={() => onSelect(item, "double_click")}
      onContextMenu={(e) => onContextMenu(e, item)}
      onDragStart={(e) => onDragStart(item, e)}
      onDragEnd={onDragEnd}
      title={item.relative_path}
    >
      <div className="manga-card-cover">
        {coverUrl ? (
          <img src={coverUrl} alt={item.display_name} decoding="async" />
        ) : (
          <div className="manga-card-placeholder">{item.media_type.toUpperCase()}</div>
        )}
        <span className="manga-card-badge">{item.media_type.toUpperCase()}</span>
        {progressPct > 0 && (
          <div className="pv-progress-bar" title={`${progressPct}%`}>
            <span style={{ width: `${progressPct}%` }} />
          </div>
        )}
      </div>
      <div className="manga-card-title">{item.display_name}</div>
    </button>
  );
});
