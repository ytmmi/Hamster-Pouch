/**
 * 媒体预览面板：**统一「图标 + 二级菜单」顶部工具条**。
 *
 * 左侧：搜索框 + 计数（选中 / 加载进度 / 总数）+ 有活跃筛选时的「清空筛选」胶囊；
 * 右侧 3 个纯图标按钮：
 * - 筛选（后缀多选 + 色彩预设/自定义 + 最低评分 + 标记多选 + 清空）；
 * - 视图与尺寸（4 种视图单选 + 缩略图尺寸滑条）；
 * - 排序（排序字段 + 升降序）。
 */

import { memo, useState, type JSX } from "react";

import type { Translate, TranslationKey } from "../i18n";
import {
  FilterIcon,
  LayoutGridIcon,
  SortIcon,
} from "./shared/icons";
import {
  PreviewIconMenuButton,
  PreviewMenuCheckItem,
  PreviewMenuRadioItem,
  PreviewMenuSection,
  PreviewMenuSlider,
  PreviewSearchInput,
  PreviewToolbar,
} from "./shared/PreviewIconMenu";
import {
  COLOR_FILTER_PRESETS,
  MEDIA_IMAGE_SIZE_MAX,
  MEDIA_IMAGE_SIZE_MIN,
  MEDIA_IMAGE_SIZE_STEP,
  MEDIA_SORT_KEYS,
  MEDIA_VIEW_MODES,
  SORT_DIRECTIONS,
  normalizeHexColor,
  type ExtensionFacet,
  type MediaPreviewMode,
  type MediaSortKey,
  type MediaViewMode,
  type SortDirection,
} from "./mediaPreviewView";

function viewLabelKey(view: MediaViewMode): TranslationKey {
  return `media.settings.view.${view}`;
}
function sortKeyLabelKey(key: MediaSortKey): TranslationKey {
  return `media.settings.sortKey.${key}`;
}
function sortDirLabelKey(dir: SortDirection): TranslationKey {
  return `media.settings.sortDir.${dir}`;
}
function extensionLabel(ext: string, t: Translate): string {
  return ext === "" ? t("media.filter.extNone") : ext;
}

/** 本会话内添加的自定义色彩列表（模块级，不落库）。 */
let sessionCustomColors: string[] = [];

export interface MediaPreviewToolbarProps {
  previewMode: MediaPreviewMode;
  extensions: readonly ExtensionFacet[];
  selectedExtensions: readonly string[];
  onToggleExtension: (ext: string) => void;
  selectedColors: readonly string[];
  onToggleColor: (hex: string) => void;
  onClearColors: () => void;
  /** 可选：文件名/路径关键词搜索。 */
  searchQuery?: string;
  onSearchChange?: (next: string) => void;
  /** 可选：最低星级评分（0 = 全部）。 */
  minRating?: number;
  onMinRatingChange?: (next: number) => void;
  /** 可选：标记筛选候选与已选集合。 */
  availableMarks?: readonly string[];
  selectedMarks?: readonly string[];
  onToggleMark?: (mark: string) => void;
  /** 一键清空所有筛选。 */
  onClearAllFilters?: () => void;
  selectedCount: number;
  totalCount: number;
  loading: boolean;
  view: MediaViewMode;
  imageSize: number;
  sortKey: MediaSortKey;
  sortDir: SortDirection;
  onChooseView: (next: string) => void;
  onChooseImageSize: (next: number) => void;
  onChooseSort: (next: string) => void;
  t: Translate;
}

export const MediaPreviewToolbar = memo(function MediaPreviewToolbar({
  previewMode,
  extensions,
  selectedExtensions,
  onToggleExtension,
  selectedColors,
  onToggleColor,
  onClearColors,
  searchQuery = "",
  onSearchChange,
  minRating = 0,
  onMinRatingChange,
  availableMarks = [],
  selectedMarks = [],
  onToggleMark,
  onClearAllFilters,
  selectedCount,
  totalCount,
  loading,
  view,
  imageSize,
  sortKey,
  sortDir,
  onChooseView,
  onChooseImageSize,
  onChooseSort,
  t,
}: MediaPreviewToolbarProps): JSX.Element {
  const [extQuery, setExtQuery] = useState("");
  const [customHex, setCustomHex] = useState("#6b9bd2");
  const [customColors, setCustomColors] = useState<string[]>(() => sessionCustomColors);

  const selectedExtSet = new Set(selectedExtensions);
  const selectedColorSet = new Set(selectedColors.map(normalizeHexColor));
  const selectedMarkSet = new Set(selectedMarks);
  const presetSet = new Set(COLOR_FILTER_PRESETS.map((p) => normalizeHexColor(p.hex)));

  const hasFilters =
    selectedExtensions.length > 0 ||
    selectedColors.length > 0 ||
    minRating > 0 ||
    selectedMarks.length > 0 ||
    searchQuery.trim().length > 0;

  const extNeedle = extQuery.trim().toLowerCase();
  const visibleExts = extensions.filter((facet) => {
    if (!extNeedle) return true;
    return extensionLabel(facet.ext, t).toLowerCase().includes(extNeedle);
  });

  const handleAddCustomColor = () => {
    const norm = normalizeHexColor(customHex);
    if (!presetSet.has(norm) && !customColors.includes(norm)) {
      const next = [...customColors, norm];
      sessionCustomColors = next;
      setCustomColors(next);
    }
    if (!selectedColorSet.has(norm)) {
      onToggleColor(norm);
    }
  };

  return (
    <PreviewToolbar
      className="mp-toolbar"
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
          <span className="mp-count" title={loading ? t("media.loadingAllHint") : undefined}>
            {selectedCount > 0
              ? t("media.selectedCount", { selected: selectedCount, total: totalCount })
              : loading
                ? t("media.loadingAll", { count: totalCount })
                : t("media.itemCount", { count: totalCount })}
          </span>
          {hasFilters && onClearAllFilters && (
            <button
              type="button"
              className="pv-clear-pill"
              onClick={() => {
                setExtQuery("");
                onClearAllFilters();
              }}
            >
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
            active={
              selectedExtensions.length > 0 ||
              selectedColors.length > 0 ||
              minRating > 0 ||
              selectedMarks.length > 0
            }
            minWidth={256}
          >
            {() => (
              <>
                <PreviewMenuSection title={t("media.filter.ext")}>
                  <input
                    className="mp-ext-search"
                    type="search"
                    value={extQuery}
                    placeholder={t("media.filter.extSearch")}
                    aria-label={t("media.filter.extSearch")}
                    onChange={(e) => setExtQuery(e.target.value)}
                  />
                  <div className="pv-menu-scroll">
                    {visibleExts.length === 0 ? (
                      <span className="mp-ext-empty">{t("media.filter.extEmpty")}</span>
                    ) : (
                      visibleExts.map((facet) => (
                        <PreviewMenuCheckItem
                          key={facet.ext === "" ? "ext:none" : facet.ext}
                          label={extensionLabel(facet.ext, t)}
                          checked={selectedExtSet.has(facet.ext)}
                          count={facet.count}
                          onToggle={() => onToggleExtension(facet.ext)}
                        />
                      ))
                    )}
                  </div>
                </PreviewMenuSection>

                <PreviewMenuSection title={t("media.filter.color")} ruleBefore>
                  <div className="mp-color-pop">
                    <div className="mp-color-grid">
                      {COLOR_FILTER_PRESETS.map((preset) => {
                        const norm = normalizeHexColor(preset.hex);
                        const on = selectedColorSet.has(norm);
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            className={`mp-color-swatch${on ? " is-selected" : ""}`}
                            style={{ backgroundColor: preset.hex }}
                            title={t(preset.labelKey)}
                            aria-label={t(preset.labelKey)}
                            aria-pressed={on}
                            onClick={() => onToggleColor(preset.hex)}
                          >
                            {on && <span className="mp-color-check">✓</span>}
                          </button>
                        );
                      })}
                    </div>
                    {customColors.length > 0 && (
                      <div className="mp-color-custom-list">
                        {customColors.map((hex) => {
                          const on = selectedColorSet.has(normalizeHexColor(hex));
                          return (
                            <button
                              key={hex}
                              type="button"
                              className={`mp-color-swatch${on ? " is-selected" : ""}`}
                              style={{ backgroundColor: hex }}
                              title={hex}
                              aria-label={hex}
                              aria-pressed={on}
                              onClick={() => onToggleColor(hex)}
                            >
                              {on && <span className="mp-color-check">✓</span>}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    <div className="mp-color-footer">
                      <label className="mp-color-picker-label" title={t("media.filter.colorCustom")}>
                        <input
                          type="color"
                          className="mp-color-picker"
                          value={customHex}
                          onChange={(e) => setCustomHex(e.target.value)}
                        />
                        <span>{t("media.filter.colorCustom")}</span>
                      </label>
                      <button type="button" className="mp-color-btn" onClick={handleAddCustomColor}>
                        {t("media.filter.colorAdd")}
                      </button>
                      {selectedColors.length > 0 && (
                        <button type="button" className="mp-color-btn mp-color-clear" onClick={onClearColors}>
                          {t("media.filter.colorClear")}
                        </button>
                      )}
                    </div>
                  </div>
                </PreviewMenuSection>

                {onMinRatingChange && (
                  <PreviewMenuSection title={t("preview.filter.rating")} ruleBefore>
                    {[0, 1, 2, 3, 4, 5].map((star) => (
                      <PreviewMenuRadioItem
                        key={star}
                        label={
                          star === 0
                            ? t("preview.filter.ratingAll")
                            : t("preview.filter.ratingMin", { n: star })
                        }
                        selected={minRating === star}
                        onSelect={() => onMinRatingChange(star)}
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
                          checked={selectedMarkSet.has(mark)}
                          onToggle={() => onToggleMark(mark)}
                        />
                      ))}
                    </div>
                  </PreviewMenuSection>
                )}

                {hasFilters && onClearAllFilters && (
                  <>
                    <div className="menu-sep" />
                    <button
                      type="button"
                      className="menu-item"
                      onClick={() => {
                        setExtQuery("");
                        onClearAllFilters();
                      }}
                    >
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
                <PreviewMenuSection title={t("media.settings.view")}>
                  {MEDIA_VIEW_MODES.map((mode) => (
                    <PreviewMenuRadioItem
                      key={mode}
                      label={t(viewLabelKey(mode))}
                      selected={view === mode}
                      onSelect={() => onChooseView(mode)}
                    />
                  ))}
                </PreviewMenuSection>
                <div className="menu-sep" />
                <PreviewMenuSlider
                  label={t("media.settings.imageSize")}
                  value={imageSize}
                  min={MEDIA_IMAGE_SIZE_MIN}
                  max={MEDIA_IMAGE_SIZE_MAX}
                  step={MEDIA_IMAGE_SIZE_STEP}
                  disabled={previewMode !== "thumb"}
                  disabledHint={t("media.sizeOnlyInThumb")}
                  onChange={onChooseImageSize}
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
                <PreviewMenuSection title={t("media.settings.sortKey")}>
                  {MEDIA_SORT_KEYS.map((key) => (
                    <PreviewMenuRadioItem
                      key={key}
                      label={t(sortKeyLabelKey(key))}
                      selected={sortKey === key}
                      onSelect={() => onChooseSort(key)}
                    />
                  ))}
                </PreviewMenuSection>
                <PreviewMenuSection title={t("media.settings.sortDir")} ruleBefore>
                  {SORT_DIRECTIONS.map((dir) => (
                    <PreviewMenuRadioItem
                      key={dir}
                      label={t(sortDirLabelKey(dir))}
                      selected={sortDir === dir}
                      onSelect={() => onChooseSort(dir)}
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
