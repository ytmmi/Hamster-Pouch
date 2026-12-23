/**
 * 漫画预览面板（`mangapreview`）：
 * - 显示默认打上 `manga` 标记的含图文件夹、无加密含图压缩包，及手动标记为 `manga` 的对象；
 * - 第一张图像作为封面，文件夹名或文件名作为显示名称；
 * - 单击选中并上报蓝图，双击上报蓝图（由蓝图系统决定跳转，不硬编码 `focusPanel`）。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type JSX, type MouseEvent } from "react";

import { useApp } from "../../core/AppContext";
import { ContextMenu } from "../../menu/ContextMenu";
import { useDismissableLayer } from "../../menu/useDismissableLayer";
import {
  fileSetMarks,
  mangaCover,
  mangaList,
  type MangaListItem,
} from "../../shared/api";
import { assetUrl } from "../../shared/assetUrl";
import { errorTextOf } from "../../shared/api/response";
import "../workPanels.css";

type MangaFilter = "all" | "folder" | "archive" | "pdf";

export function MangaPreviewPanel(): JSX.Element {
  const app = useApp();
  const { t, repoId, refreshKey } = app;
  const [items, setItems] = useState<MangaListItem[]>([]);
  const [covers, setCovers] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<MangaFilter>("all");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; item: MangaListItem } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useDismissableLayer({
    active: menu !== null,
    ownRef: menuRef,
    onDismiss: () => setMenu(null),
  });

  const reload = useCallback(async () => {
    if (!repoId) {
      setItems([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const list = await mangaList(repoId);
      setItems(list);
    } catch (err) {
      setError(errorTextOf(t, err));
    } finally {
      setLoading(false);
    }
  }, [repoId, t]);

  useEffect(() => {
    void reload();
  }, [reload, refreshKey]);

  // 懒加载尚未获取的封面路径。
  useEffect(() => {
    if (!repoId || items.length === 0) return;
    let cancelled = false;
    const missing = items.filter((item) => covers[item.id] === undefined);
    if (missing.length === 0) return;
    void (async () => {
      for (const item of missing.slice(0, 48)) {
        if (cancelled) break;
        try {
          const cover = await mangaCover(repoId, item.id);
          if (cancelled) break;
          setCovers((prev) => ({
            ...prev,
            [item.id]: cover ? assetUrl(cover.path) : "",
          }));
        } catch {
          if (!cancelled) {
            setCovers((prev) => ({ ...prev, [item.id]: "" }));
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [repoId, items, covers]);

  const visibleItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (filter !== "all" && item.media_type !== filter) return false;
      if (q && !item.display_name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [items, filter, query]);

  const selectAndDispatch = useCallback(
    (item: MangaListItem, trigger: "click" | "double_click") => {
      app.setSelectedFile({
        id: item.id,
        source_id: item.source_id,
        relative_path: item.relative_path,
        media_type: item.media_type,
        marks: item.marks,
        size: item.size,
        mtime: item.mtime,
        width: null,
        height: null,
      });
      app.dispatch({
        trigger,
        target: {
          panelId: "mangapreview",
          mediaType: item.media_type,
          fileId: item.id,
          marks: item.marks,
        },
      });
    },
    [app],
  );

  const handleContextMenu = (e: MouseEvent, item: MangaListItem) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, item });
  };

  const removeMangaMark = async (item: MangaListItem) => {
    setMenu(null);
    if (!repoId) return;
    try {
      await fileSetMarks({ repoId, fileIds: [item.id], remove: ["manga"] });
      await reload();
      app.refresh();
    } catch (err) {
      setError(errorTextOf(t, err));
    }
  };

  return (
    <div className="panel-shell manga-preview-panel">
      <div className="manga-preview-toolbar">
        <div className="manga-filter-group">
          {(
            [
              ["all", "manga.preview.filterAll"],
              ["folder", "manga.preview.filterFolder"],
              ["archive", "manga.preview.filterArchive"],
              ["pdf", "manga.preview.filterPdf"],
            ] as const
          ).map(([key, labelKey]) => (
            <button
              key={key}
              type="button"
              className={`menu-item small${filter === key ? " active" : ""}`}
              onClick={() => setFilter(key)}
            >
              {t(labelKey)}
            </button>
          ))}
        </div>
        <input
          type="search"
          className="manga-search-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("panel.mangapreview")}
        />
      </div>

      {error && <div className="pf-error">{error}</div>}

      <div className="manga-preview-body">
        {!loading && visibleItems.length === 0 ? (
          <div className="panel-empty">{t("manga.preview.empty")}</div>
        ) : (
          <div className="manga-card-grid">
            {visibleItems.map((item) => {
              const selected = app.selectedFile?.id === item.id;
              const coverUrl = covers[item.id];
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`manga-card${selected ? " selected" : ""}`}
                  onClick={() => selectAndDispatch(item, "click")}
                  onDoubleClick={() => selectAndDispatch(item, "double_click")}
                  onContextMenu={(e) => handleContextMenu(e, item)}
                  title={item.relative_path}
                >
                  <div className="manga-card-cover">
                    {coverUrl ? (
                      <img src={coverUrl} alt={item.display_name} loading="lazy" />
                    ) : (
                      <div className="manga-card-placeholder">
                        {item.media_type.toUpperCase()}
                      </div>
                    )}
                    <span className="manga-card-badge">{item.media_type.toUpperCase()}</span>
                  </div>
                  <div className="manga-card-title">{item.display_name}</div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {menu && (
        <div ref={menuRef}>
          <ContextMenu x={menu.x} y={menu.y}>
            <button
              type="button"
              className="menu-item"
              onClick={() => void removeMangaMark(menu.item)}
            >
              {t("manga.preview.removeMark")}
            </button>
          </ContextMenu>
        </div>
      )}
    </div>
  );
}
