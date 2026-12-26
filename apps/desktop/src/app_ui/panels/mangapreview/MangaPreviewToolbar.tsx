/**
 * 漫画预览面板：**统一「图标 + 二级菜单」顶部工具条**。
 */

import { memo, type JSX } from "react";

import type { Translate } from "../../i18n";
import { FilterIcon, LayoutGridIcon, SortIcon } from "../shared/icons";
import {
  PreviewIconMenuButton,
  PreviewMenuCheckItem,
  PreviewMenuRadioItem,
  PreviewMenuSection,
  PreviewMenuSlider,
  PreviewSearchInput,
  PreviewToolbar,
} from "../shared/PreviewIconMenu";
import {
  MANGA_COVER_SIZE_MAX,
  MANGA_COVER_SIZE_MIN,
  MANGA_COVER_SIZE_STEP,
  type MangaFilter,
  type MangaSortDir,
  type MangaSortKey,
} from "./mangaPreviewHelpers";

export type MangaViewMode = "card" | "list" | "cover";
export type MangaScopeMode = "all" | "source" | "dir";
export type MangaReadStatusFilter = "all" | "unread" | "reading" | "finished";

export interface MangaPreviewToolbarProps {
  count: number;
  searchQuery: string;
  onSearchChange: (next: string) => void;
  filter: MangaFilter;
  onFilterChange: (next: MangaFilter) => void;
  scope?: MangaScopeMode;
  onScopeChange?: (next: MangaScopeMode) => void;
  readStatus?: MangaReadStatusFilter;
  onReadStatusChange?: (next: MangaReadStatusFilter) => void;
  availableMarks?: readonly string[];
  selectedMarks?: readonly string[];
  onToggleMark?: (mark: string) => void;
  onClearFilters?: () => void;
  view?: MangaViewMode;
  onViewChange?: (next: MangaViewMode) => void;
  coverSize: number;
  onCoverSizeChange: (next: number) => void;
  sortKey: MangaSortKey;
  sortDir: MangaSortDir;
  onSortKeyChange: (next: MangaSortKey) => void;
  onSortDirChange: (next: MangaSortDir) => void;
  t: Translate;
}

const FILTER_LABELS: Record<MangaFilter, "manga.preview.filterAll" | "manga.preview.filterFolder" | "manga.preview.filterArchive" | "manga.preview.filterPdf"> = {
  all: "manga.preview.filterAll",
  folder: "manga.preview.filterFolder",
  archive: "manga.preview.filterArchive",
  pdf: "manga.preview.filterPdf",
};

const SCOPE_LABELS: Record<MangaScopeMode, "preview.filter.scopeAll" | "preview.filter.scopeSource" | "preview.filter.scopeDir"> = {
  all: "preview.filter.scopeAll",
  source: "preview.filter.scopeSource",
  dir: "preview.filter.scopeDir",
};

const READ_STATUS_LABELS: Record<MangaReadStatusFilter, "preview.filter.readAll" | "preview.filter.readUnread" | "preview.filter.readReading" | "preview.filter.readFinished"> = {
  all: "preview.filter.readAll",
  unread: "preview.filter.readUnread",
  reading: "preview.filter.readReading",
  finished: "preview.filter.readFinished",
};

const SORT_LABELS: Record<MangaSortKey, "manga.preview.sortName" | "manga.preview.sortTime" | "manga.preview.sortSize" | "preview.sort.lastRead"> = {
  name: "manga.preview.sortName",
  mtime: "manga.preview.sortTime",
  size: "manga.preview.sortSize",
  lastRead: "preview.sort.lastRead",
};

export const MangaPreviewToolbar = memo(function MangaPreviewToolbar({
  count,
  searchQuery,
  onSearchChange,
  filter,
  onFilterChange,
  scope = "all",
  onScopeChange,
  readStatus = "all",
  onReadStatusChange,
  availableMarks = [],
  selectedMarks = [],
  onToggleMark,
  onClearFilters,
  view = "card",
  onViewChange,
  coverSize,
  onCoverSizeChange,
  sortKey,
  sortDir,
  onSortKeyChange,
  onSortDirChange,
  t,
}: MangaPreviewToolbarProps): JSX.Element {
  const filterActive =
    filter !== "all" || scope !== "all" || readStatus !== "all" || selectedMarks.length > 0;
  const hasAnyFilter = filterActive || searchQuery.trim().length > 0;

  return (
    <PreviewToolbar
      className="manga-preview-toolbar"
      left={
        <>
          <PreviewSearchInput
            value={searchQuery}
            placeholder={t("manga.preview.searchPlaceholder")}
            clearLabel={t("manga.preview.clearSearch")}
            onChange={onSearchChange}
          />
          <span className="mp-count">{t("manga.preview.count", { count })}</span>
          {hasAnyFilter && onClearFilters && (
            <button type="button" className="pv-clear-pill" onClick={onClearFilters}>
              {t("preview.toolbar.clearAll")}
            </button>
          )}
        </>
      }
      right={
        <>
          <PreviewIconMenuButton
            icon={<FilterIcon size={15} />}
            title={t("preview.toolbar.filter")}
            active={filterActive}
            minWidth={210}
          >
            {() => (
              <>
                <PreviewMenuSection title={t("preview.filter.formats")}>
                  {(["all", "folder", "archive", "pdf"] as const).map((k) => (
                    <PreviewMenuRadioItem
                      key={k}
                      label={t(FILTER_LABELS[k])}
                      selected={filter === k}
                      onSelect={() => onFilterChange(k)}
                    />
                  ))}
                </PreviewMenuSection>

                {onScopeChange && (
                  <PreviewMenuSection title={t("preview.filter.scope")} ruleBefore>
                    {(["all", "source", "dir"] as const).map((s) => (
                      <PreviewMenuRadioItem
                        key={s}
                        label={t(SCOPE_LABELS[s])}
                        selected={scope === s}
                        onSelect={() => onScopeChange(s)}
                      />
                    ))}
                  </PreviewMenuSection>
                )}

                {onReadStatusChange && (
                  <PreviewMenuSection title={t("preview.filter.readStatus")} ruleBefore>
                    {(["all", "unread", "reading", "finished"] as const).map((rs) => (
                      <PreviewMenuRadioItem
                        key={rs}
                        label={t(READ_STATUS_LABELS[rs])}
                        selected={readStatus === rs}
                        onSelect={() => onReadStatusChange(rs)}
                      />
                    ))}
                  </PreviewMenuSection>
                )}

                {onToggleMark && availableMarks.length > 0 && (
                  <PreviewMenuSection title={t("preview.filter.marks")} ruleBefore>
                    <div className="pv-menu-scroll">
                      {availableMarks.map((mark) => (
                        <PreviewMenuCheckItem
                          key={mark}
                          label={mark}
                          checked={selectedMarks.includes(mark)}
                          onToggle={() => onToggleMark(mark)}
                        />
                      ))}
                    </div>
                  </PreviewMenuSection>
                )}

                {hasAnyFilter && onClearFilters && (
                  <>
                    <div className="menu-sep" />
                    <button type="button" className="menu-item" onClick={onClearFilters}>
                      {t("preview.toolbar.clearAll")}
                    </button>
                  </>
                )}
              </>
            )}
          </PreviewIconMenuButton>

          <PreviewIconMenuButton
            icon={<LayoutGridIcon size={15} />}
            title={t("preview.toolbar.view")}
            minWidth={210}
          >
            {() => (
              <>
                {onViewChange && (
                  <PreviewMenuSection title={t("book.settings.view")}>
                    {(["card", "list", "cover"] as const).map((mode) => (
                      <PreviewMenuRadioItem
                        key={mode}
                        label={t(`book.settings.view.${mode}`)}
                        selected={view === mode}
                        onSelect={() => onViewChange(mode)}
                      />
                    ))}
                  </PreviewMenuSection>
                )}
                {onViewChange && <div className="menu-sep" />}
                <PreviewMenuSlider
                  label={t("manga.preview.coverSize")}
                  value={coverSize}
                  min={MANGA_COVER_SIZE_MIN}
                  max={MANGA_COVER_SIZE_MAX}
                  step={MANGA_COVER_SIZE_STEP}
                  onChange={onCoverSizeChange}
                />
              </>
            )}
          </PreviewIconMenuButton>

          <PreviewIconMenuButton
            icon={<SortIcon size={15} />}
            title={t("preview.toolbar.sort")}
            minWidth={190}
          >
            {() => (
              <>
                <PreviewMenuSection title={t("manga.preview.sort")}>
                  {(["name", "mtime", "size", "lastRead"] as const).map((k) => (
                    <PreviewMenuRadioItem
                      key={k}
                      label={t(SORT_LABELS[k])}
                      selected={sortKey === k}
                      onSelect={() => onSortKeyChange(k)}
                    />
                  ))}
                </PreviewMenuSection>
                <PreviewMenuSection title={t("media.settings.sortDir")} ruleBefore>
                  {(["asc", "desc"] as const).map((d) => (
                    <PreviewMenuRadioItem
                      key={d}
                      label={t(d === "asc" ? "manga.preview.sortAsc" : "manga.preview.sortDesc")}
                      selected={sortDir === d}
                      onSelect={() => onSortDirChange(d)}
                    />
                  ))}
                </PreviewMenuSection>
              </>
            )}
          </PreviewIconMenuButton>
        </>
      }
    />
  );
});
