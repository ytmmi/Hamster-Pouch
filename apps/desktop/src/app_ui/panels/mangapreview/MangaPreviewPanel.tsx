/**
 * 漫画预览面板（`mangapreview`）：
 * - 极简去框画廊风：封面直接悬浮于画布之上，圆角微阴影 + 悬停轻微浮起 + 毛玻璃格式角标；
 * - 工具条含分段类型筛选、带图标搜索框（可一键清除）、计数、会话封面尺寸滑条与排序下拉；
 * - 单击选中并上报蓝图，双击上报蓝图（由蓝图系统决定跳转，不硬编码 `focusPanel`）。
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type MouseEvent,
} from "react";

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
import { ToolbarDropdown, type DropdownOption } from "../mediaPreviewDropdown";
import { SearchIcon } from "../shared/icons";
import {
  MANGA_COVER_SIZE_DEFAULT,
  MANGA_COVER_SIZE_MAX,
  MANGA_COVER_SIZE_MIN,
  MANGA_COVER_SIZE_STEP,
  clampMangaCoverSize,
  filterAndSortMangaItems,
  type MangaFilter,
  type MangaSortDir,
  type MangaSortKey,
} from "./mangaPreviewHelpers";
import "../workPanels.css";

const FILTER_OPTIONS: ReadonlyArray<readonly [MangaFilter, "manga.preview.filterAll" | "manga.preview.filterFolder" | "manga.preview.filterArchive" | "manga.preview.filterPdf"]> = [
  ["all", "manga.preview.filterAll"],
  ["folder", "manga.preview.filterFolder"],
  ["archive", "manga.preview.filterArchive"],
  ["pdf", "manga.preview.filterPdf"],
];

const SORT_KEY_LABELS: Record<MangaSortKey, "manga.preview.sortName" | "manga.preview.sortTime" | "manga.preview.sortSize"> = {
  name: "manga.preview.sortName",
  mtime: "manga.preview.sortTime",
  size: "manga.preview.sortSize",
};

const SORT_DIR_LABELS: Record<MangaSortDir, "manga.preview.sortAsc" | "manga.preview.sortDesc"> = {
  asc: "manga.preview.sortAsc",
  desc: "manga.preview.sortDesc",
};

export function MangaPreviewPanel(): JSX.Element {
  const app = useApp();
  const { t, repoId, refreshKey } = app;
  const [items, setItems] = useState<MangaListItem[]>([]);
  const [covers, setCovers] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<MangaFilter>("all");
  const [query, setQuery] = useState("");
  const [sortKey, setSortKey] = useState<MangaSortKey>("name");
  const [sortDir, setSortDir] = useState<MangaSortDir>("asc");
  const [coverSize, setCoverSize] = useState<number>(MANGA_COVER_SIZE_DEFAULT);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; item: MangaListItem } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const requestedCoversRef = useRef<Set<string>>(new Set());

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

  useEffect(() => {
    requestedCoversRef.current.clear();
    setCovers({});
  }, [repoId]);

  // 懒加载尚未获取的封面路径。
  useEffect(() => {
    if (!repoId || items.length === 0) return;
    let cancelled = false;
    const missing = items.filter((item) => !requestedCoversRef.current.has(item.id));
    if (missing.length === 0) return;
    void (async () => {
      for (const item of missing) {
        if (cancelled) break;
        requestedCoversRef.current.add(item.id);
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
  }, [repoId, items]);

  const visibleItems = useMemo(
    () => filterAndSortMangaItems(items, filter, query, sortKey, sortDir),
    [items, filter, query, sortKey, sortDir],
  );

  const sortOptions: DropdownOption[] = useMemo(
    () => [
      ...(["name", "mtime", "size"] as const).map((key) => ({
        value: key,
        label: t(SORT_KEY_LABELS[key]),
        selected: sortKey === key,
      })),
      ...(["asc", "desc"] as const).map((dir, index) => ({
        value: dir,
        label: t(SORT_DIR_LABELS[dir]),
        selected: sortDir === dir,
        ruleBefore: index === 0,
      })),
    ],
    [sortKey, sortDir, t],
  );

  const handleChooseSort = useCallback((value: string) => {
    if (value === "asc" || value === "desc") {
      setSortDir(value);
    } else if (value === "name" || value === "mtime" || value === "size") {
      setSortKey(value);
    }
  }, []);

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

  const rangePct = `${((coverSize - MANGA_COVER_SIZE_MIN) / (MANGA_COVER_SIZE_MAX - MANGA_COVER_SIZE_MIN)) * 100}%`;
  const panelStyle = { "--manga-cover-size": `${coverSize}px` } as CSSProperties;
  const hasFilters = filter !== "all" || query.trim().length > 0;

  return (
    <div className="panel-shell manga-preview-panel" style={panelStyle}>
      <div className="manga-preview-toolbar">
        <div className="manga-filter-group">
          {FILTER_OPTIONS.map(([key, labelKey]) => (
            <button
              key={key}
              type="button"
              className={`manga-seg-btn${filter === key ? " active" : ""}`}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {t(labelKey)}
            </button>
          ))}
        </div>

        <div className="manga-search-wrap">
          <span className="manga-search-icon" aria-hidden="true">
            <SearchIcon size={13} />
          </span>
          <input
            type="search"
            className="manga-search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("manga.preview.searchPlaceholder")}
            aria-label={t("manga.preview.searchPlaceholder")}
          />
          {query && (
            <button
              type="button"
              className="manga-search-clear"
              onClick={() => setQuery("")}
              aria-label={t("manga.preview.clearSearch")}
              title={t("manga.preview.clearSearch")}
            >
              ×
            </button>
          )}
        </div>

        <span className="mp-count">{t("manga.preview.count", { count: visibleItems.length })}</span>

        <div className="manga-toolbar-right">
          <span className="mp-size">
            <span className="mp-size-label">{t("manga.preview.coverSize")}</span>
            <input
              type="range"
              className="mp-size-range"
              min={MANGA_COVER_SIZE_MIN}
              max={MANGA_COVER_SIZE_MAX}
              step={MANGA_COVER_SIZE_STEP}
              value={coverSize}
              style={{ "--range-pct": rangePct } as CSSProperties}
              aria-label={t("manga.preview.coverSize")}
              title={`${t("manga.preview.coverSize")} — ${coverSize}px`}
              onChange={(e) => setCoverSize(clampMangaCoverSize(Number(e.target.value)))}
            />
            <span className="mp-size-value">{coverSize}</span>
          </span>
          <ToolbarDropdown
            labelKey="manga.preview.sort"
            currentLabel={`${t(SORT_KEY_LABELS[sortKey])} · ${t(SORT_DIR_LABELS[sortDir])}`}
            options={sortOptions}
            t={t}
            onSelect={handleChooseSort}
          />
        </div>
      </div>

      {error && <div className="pf-error">{error}</div>}

      <div className="manga-preview-body">
        {!loading && visibleItems.length === 0 ? (
          <div className="manga-empty-state">
            <div className="manga-empty-title">
              {hasFilters && items.length > 0
                ? t("manga.preview.emptyFiltered")
                : t("manga.preview.empty")}
            </div>
            {hasFilters && items.length > 0 && (
              <button
                type="button"
                className="manga-empty-reset"
                onClick={() => {
                  setFilter("all");
                  setQuery("");
                }}
              >
                {t("manga.preview.filterAll")}
              </button>
            )}
          </div>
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
