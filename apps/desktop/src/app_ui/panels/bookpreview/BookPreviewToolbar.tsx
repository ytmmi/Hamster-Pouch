/**
 * 图书预览面板：**统一「图标 + 二级菜单」顶部工具条**。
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
  BOOK_COVER_SIZE_MAX,
  BOOK_COVER_SIZE_MIN,
  BOOK_COVER_SIZE_STEP,
  BOOK_VIEW_MODES,
  type BookViewMode,
} from "./bookPreviewView";

export type BookSortKey = "name" | "mtime" | "size" | "lastRead";
export type BookSortDir = "asc" | "desc";
export type BookReadStatusFilter = "all" | "unread" | "reading" | "finished";

export const BOOK_FORMAT_OPTIONS = ["txt", "md", "epub", "pdf"] as const;

export interface BookPreviewToolbarProps {
  count: number;
  searchQuery?: string;
  onSearchChange?: (next: string) => void;
  selectedFormats?: readonly string[];
  onToggleFormat?: (fmt: string) => void;
  readStatus?: BookReadStatusFilter;
  onReadStatusChange?: (next: BookReadStatusFilter) => void;
  availableMarks?: readonly string[];
  selectedMarks?: readonly string[];
  onToggleMark?: (mark: string) => void;
  onClearFilters?: () => void;
  view: BookViewMode;
  onViewChange: (next: BookViewMode) => void;
  coverSize: number;
  onCoverSizeChange: (next: number) => void;
  sortKey?: BookSortKey;
  sortDir?: BookSortDir;
  onSortKeyChange?: (next: BookSortKey) => void;
  onSortDirChange?: (next: BookSortDir) => void;
  t: Translate;
}

const SORT_LABELS: Record<BookSortKey, "manga.preview.sortName" | "manga.preview.sortTime" | "manga.preview.sortSize" | "preview.sort.lastRead"> = {
  name: "manga.preview.sortName",
  mtime: "manga.preview.sortTime",
  size: "manga.preview.sortSize",
  lastRead: "preview.sort.lastRead",
};

const READ_STATUS_LABELS: Record<BookReadStatusFilter, "preview.filter.readAll" | "preview.filter.readUnread" | "preview.filter.readReading" | "preview.filter.readFinished"> = {
  all: "preview.filter.readAll",
  unread: "preview.filter.readUnread",
  reading: "preview.filter.readReading",
  finished: "preview.filter.readFinished",
};

export const BookPreviewToolbar = memo(function BookPreviewToolbar({
  count,
  searchQuery = "",
  onSearchChange,
  selectedFormats = [],
  onToggleFormat,
  readStatus = "all",
  onReadStatusChange,
  availableMarks = [],
  selectedMarks = [],
  onToggleMark,
  onClearFilters,
  view,
  onViewChange,
  coverSize,
  onCoverSizeChange,
  sortKey = "name",
  sortDir = "asc",
  onSortKeyChange,
  onSortDirChange,
  t,
}: BookPreviewToolbarProps): JSX.Element {
  const filterActive =
    selectedFormats.length > 0 || readStatus !== "all" || selectedMarks.length > 0;
  const hasAnyFilter = filterActive || searchQuery.trim().length > 0;

  return (
    <PreviewToolbar
      className="bp-toolbar"
      left={
        <>
          {onSearchChange && (
            <PreviewSearchInput
              value={searchQuery}
              placeholder={t("preview.toolbar.searchPlaceholder")}
              clearLabel={t("preview.toolbar.clearSearch")}
              onChange={onSearchChange}
            />
          )}
          <span className="bp-count dim">{t("book.count", { n: count })}</span>
          {hasAnyFilter && onClearFilters && (
            <button type="button" className="pv-clear-pill" onClick={onClearFilters}>
              {t("preview.toolbar.clearAll")}
            </button>
          )}
        </>
      }
      right={
        <>
          {(onToggleFormat || onReadStatusChange || onToggleMark) && (
            <PreviewIconMenuButton
              icon={<FilterIcon size={15} />}
              title={t("preview.toolbar.filter")}
              active={filterActive}
              minWidth={210}
            >
              {() => (
                <>
                  {onToggleFormat && (
                    <PreviewMenuSection title={t("preview.filter.formats")}>
                      {BOOK_FORMAT_OPTIONS.map((fmt) => (
                        <PreviewMenuCheckItem
                          key={fmt}
                          label={fmt.toUpperCase()}
                          checked={selectedFormats.includes(fmt)}
                          onToggle={() => onToggleFormat(fmt)}
                        />
                      ))}
                    </PreviewMenuSection>
                  )}
                  {onReadStatusChange && (
                    <PreviewMenuSection title={t("preview.filter.readStatus")} ruleBefore={Boolean(onToggleFormat)}>
                      {(["all", "unread", "reading", "finished"] as const).map((status) => (
                        <PreviewMenuRadioItem
                          key={status}
                          label={t(READ_STATUS_LABELS[status])}
                          selected={readStatus === status}
                          onSelect={() => onReadStatusChange(status)}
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
          )}

          <PreviewIconMenuButton
            icon={<LayoutGridIcon size={15} />}
            title={t("preview.toolbar.view")}
            minWidth={210}
          >
            {() => (
              <>
                <PreviewMenuSection title={t("book.settings.view")}>
                  {BOOK_VIEW_MODES.map((mode) => (
                    <PreviewMenuRadioItem
                      key={mode}
                      label={t(`book.settings.view.${mode}`)}
                      selected={view === mode}
                      onSelect={() => onViewChange(mode)}
                    />
                  ))}
                </PreviewMenuSection>
                <div className="menu-sep" />
                <PreviewMenuSlider
                  label={t("book.settings.coverSize")}
                  value={coverSize}
                  min={BOOK_COVER_SIZE_MIN}
                  max={BOOK_COVER_SIZE_MAX}
                  step={BOOK_COVER_SIZE_STEP}
                  onChange={onCoverSizeChange}
                />
              </>
            )}
          </PreviewIconMenuButton>

          {(onSortKeyChange || onSortDirChange) && (
            <PreviewIconMenuButton
              icon={<SortIcon size={15} />}
              title={t("preview.toolbar.sort")}
              minWidth={190}
            >
              {() => (
                <>
                  {onSortKeyChange && (
                    <PreviewMenuSection title={t("manga.preview.sort")}>
                      {(["name", "mtime", "size", "lastRead"] as const).map((key) => (
                        <PreviewMenuRadioItem
                          key={key}
                          label={t(SORT_LABELS[key])}
                          selected={sortKey === key}
                          onSelect={() => onSortKeyChange(key)}
                        />
                      ))}
                    </PreviewMenuSection>
                  )}
                  {onSortDirChange && (
                    <PreviewMenuSection title={t("media.settings.sortDir")} ruleBefore>
                      {(["asc", "desc"] as const).map((dir) => (
                        <PreviewMenuRadioItem
                          key={dir}
                          label={t(dir === "asc" ? "manga.preview.sortAsc" : "manga.preview.sortDesc")}
                          selected={sortDir === dir}
                          onSelect={() => onSortDirChange(dir)}
                        />
                      ))}
                    </PreviewMenuSection>
                  )}
                </>
              )}
            </PreviewIconMenuButton>
          )}
        </>
      }
    />
  );
});
