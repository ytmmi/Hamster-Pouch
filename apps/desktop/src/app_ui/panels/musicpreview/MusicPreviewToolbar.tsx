/**
 * 音乐预览面板工具条：复用统一 `PreviewToolbar` / `PreviewIconMenuButton` 原语。
 */

import { memo, type JSX } from "react";

import type { Translate, TranslationKey } from "../../i18n";
import {
  PreviewIconMenuButton,
  PreviewMenuCheckItem,
  PreviewMenuRadioItem,
  PreviewMenuSection,
  PreviewMenuSlider,
  PreviewSearchInput,
  PreviewToolbar,
} from "../shared/PreviewIconMenu";
import { LayoutGridIcon, FilterIcon, SortIcon } from "../shared/icons";
import {
  MUSIC_COVER_SIZE_MAX,
  MUSIC_COVER_SIZE_MIN,
  MUSIC_COVER_SIZE_STEP,
  MUSIC_SCOPE_MODES,
  MUSIC_SORT_DIRS,
  MUSIC_SORT_KEYS,
  MUSIC_VIEW_MODES,
  type MusicScopeMode,
  type MusicSortDir,
  type MusicSortKey,
  type MusicViewMode,
} from "./musicPreviewView";

export interface MusicPreviewToolbarProps {
  t: Translate;
  totalCount: number;
  visibleCount: number;
  query: string;
  onQueryChange: (next: string) => void;
  view: MusicViewMode;
  onViewChange: (next: MusicViewMode) => void;
  coverSize: number;
  onCoverSizeChange: (next: number) => void;
  sortKey: MusicSortKey;
  onSortKeyChange: (next: MusicSortKey) => void;
  sortDir: MusicSortDir;
  onSortDirChange: (next: MusicSortDir) => void;
  scopeMode: MusicScopeMode;
  onScopeModeChange: (next: MusicScopeMode) => void;
  onlyMusicMark: boolean;
  onOnlyMusicMarkChange: (next: boolean) => void;
  onlyFavorites: boolean;
  onOnlyFavoritesChange: (next: boolean) => void;
  availableExts: readonly string[];
  selectedExts: readonly string[];
  onToggleExt: (ext: string) => void;
  availableMarks: readonly string[];
  selectedMarks: readonly string[];
  onToggleMark: (mark: string) => void;
  onClearFilters: () => void;
}

export const MusicPreviewToolbar = memo(function MusicPreviewToolbar({
  t,
  totalCount,
  visibleCount,
  query,
  onQueryChange,
  view,
  onViewChange,
  coverSize,
  onCoverSizeChange,
  sortKey,
  onSortKeyChange,
  sortDir,
  onSortDirChange,
  scopeMode,
  onScopeModeChange,
  onlyMusicMark,
  onOnlyMusicMarkChange,
  onlyFavorites,
  onOnlyFavoritesChange,
  availableExts,
  selectedExts,
  onToggleExt,
  availableMarks,
  selectedMarks,
  onToggleMark,
  onClearFilters,
}: MusicPreviewToolbarProps): JSX.Element {
  const hasFilter =
    scopeMode !== "auto" ||
    onlyMusicMark ||
    onlyFavorites ||
    selectedExts.length > 0 ||
    selectedMarks.length > 0;

  return (
    <PreviewToolbar
      left={
        <>
          <PreviewSearchInput
            value={query}
            placeholder={t("musicpreview.searchPlaceholder")}
            clearLabel={t("musicpreview.clearSearch")}
            onChange={onQueryChange}
          />
          <span className="pv-count">
            {visibleCount === totalCount
              ? t("musicpreview.count", { count: totalCount })
              : t("musicpreview.countFiltered", { shown: visibleCount, total: totalCount })}
          </span>
        </>
      }
      right={
        <>
          <PreviewIconMenuButton
            icon={<FilterIcon size={14} />}
            title={t("musicpreview.filter")}
            active={hasFilter}
            minWidth={228}
          >
            {(close) => (
              <>
                <PreviewMenuSection title={t("musicpreview.scope")}>
                  {MUSIC_SCOPE_MODES.map((mode) => (
                    <PreviewMenuRadioItem
                      key={mode}
                      label={t(`musicpreview.scope.${mode}` as TranslationKey)}
                      selected={scopeMode === mode}
                      onSelect={() => {
                        onScopeModeChange(mode);
                        close();
                      }}
                    />
                  ))}
                </PreviewMenuSection>
                <PreviewMenuSection title={t("musicpreview.quickFilter")} ruleBefore>
                  <PreviewMenuCheckItem
                    label={t("musicpreview.onlyMusicMark")}
                    checked={onlyMusicMark}
                    onToggle={() => onOnlyMusicMarkChange(!onlyMusicMark)}
                  />
                  <PreviewMenuCheckItem
                    label={t("musicpreview.onlyFavorites")}
                    checked={onlyFavorites}
                    onToggle={() => onOnlyFavoritesChange(!onlyFavorites)}
                  />
                </PreviewMenuSection>
                {availableExts.length > 0 && (
                  <PreviewMenuSection title={t("musicpreview.format")} ruleBefore>
                    {availableExts.map((ext) => (
                      <PreviewMenuCheckItem
                        key={ext}
                        label={ext.toUpperCase()}
                        checked={selectedExts.includes(ext)}
                        onToggle={() => onToggleExt(ext)}
                      />
                    ))}
                  </PreviewMenuSection>
                )}
                {availableMarks.length > 0 && (
                  <PreviewMenuSection title={t("musicpreview.marks")} ruleBefore>
                    {availableMarks.map((mark) => (
                      <PreviewMenuCheckItem
                        key={mark}
                        label={mark}
                        checked={selectedMarks.includes(mark)}
                        onToggle={() => onToggleMark(mark)}
                      />
                    ))}
                  </PreviewMenuSection>
                )}
                {hasFilter && (
                  <>
                    <div className="menu-sep" />
                    <button
                      type="button"
                      className="menu-item"
                      onClick={() => {
                        onClearFilters();
                        close();
                      }}
                    >
                      {t("musicpreview.clearFilters")}
                    </button>
                  </>
                )}
              </>
            )}
          </PreviewIconMenuButton>

          <PreviewIconMenuButton
            icon={<LayoutGridIcon size={14} />}
            title={t("musicpreview.view")}
            minWidth={210}
          >
            {(close) => (
              <>
                <PreviewMenuSection title={t("musicpreview.view")}>
                  {MUSIC_VIEW_MODES.map((mode) => (
                    <PreviewMenuRadioItem
                      key={mode}
                      label={t(`musicpreview.settings.view.${mode}` as TranslationKey)}
                      selected={view === mode}
                      onSelect={() => {
                        onViewChange(mode);
                        close();
                      }}
                    />
                  ))}
                </PreviewMenuSection>
                <PreviewMenuSection title={t("musicpreview.settings.coverSize")} ruleBefore>
                  <PreviewMenuSlider
                    label={t("musicpreview.settings.coverSize")}
                    value={coverSize}
                    min={MUSIC_COVER_SIZE_MIN}
                    max={MUSIC_COVER_SIZE_MAX}
                    step={MUSIC_COVER_SIZE_STEP}
                    disabled={view === "list"}
                    disabledHint={t("musicpreview.sizeListHint")}
                    onChange={onCoverSizeChange}
                  />
                </PreviewMenuSection>
              </>
            )}
          </PreviewIconMenuButton>

          <PreviewIconMenuButton
            icon={<SortIcon size={14} />}
            title={t("musicpreview.settings.sortKey")}
            minWidth={200}
          >
            {(close) => (
              <>
                <PreviewMenuSection title={t("musicpreview.settings.sortKey")}>
                  {MUSIC_SORT_KEYS.map((key) => (
                    <PreviewMenuRadioItem
                      key={key}
                      label={t(`musicpreview.settings.sortKey.${key}` as TranslationKey)}
                      selected={sortKey === key}
                      onSelect={() => {
                        onSortKeyChange(key);
                        close();
                      }}
                    />
                  ))}
                </PreviewMenuSection>
                <PreviewMenuSection title={t("musicpreview.settings.sortDir")} ruleBefore>
                  {MUSIC_SORT_DIRS.map((dir) => (
                    <PreviewMenuRadioItem
                      key={dir}
                      label={t(`musicpreview.settings.sortDir.${dir}` as TranslationKey)}
                      selected={sortDir === dir}
                      onSelect={() => {
                        onSortDirChange(dir);
                        close();
                      }}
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
