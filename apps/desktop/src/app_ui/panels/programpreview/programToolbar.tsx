/**
 * 程序预览面板：**统一「图标 + 二级菜单」顶部工具条**。
 *
 * 左侧：标题 + 计数 + 搜索框；
 * 右侧 4 个纯图标按钮：
 * - 筛选（范围联动 + 状态/标记筛选 + 重置）；
 * - 视图与尺寸（视图模式 + 图标尺寸滑条）；
 * - 排序（排序字段 + 升降序）；
 * - 忽略清单（打开忽略弹窗）。
 */

import { memo, type JSX } from "react";

import { useApp } from "../../core/AppContext";
import {
  EyeOffIcon,
  FilterIcon,
  LayoutGridIcon,
  SortIcon,
} from "../shared/icons";
import {
  PreviewIconMenuButton,
  PreviewMenuRadioItem,
  PreviewMenuSection,
  PreviewMenuSlider,
  PreviewSearchInput,
  PreviewToolbar,
} from "../shared/PreviewIconMenu";
import {
  ICON_SIZE_MAX,
  ICON_SIZE_MIN,
  PROGRAM_FILTERS,
  PROGRAM_SORT_DIRS,
  PROGRAM_SORT_KEYS,
  PROGRAM_VIEW_MODES,
  type ProgramFilter,
  type ProgramSortDir,
  type ProgramSortKey,
  type ProgramViewMode,
} from "./programView";
import {
  isProgramLinkAvailable,
  PROGRAM_LINK_MODES,
  resolveProgramLinkMode,
  type ProgramBadgeContext,
  type ProgramLinkMode,
} from "./programLink";

export interface ProgramToolbarProps {
  count: number;
  totalCount: number;
  view: ProgramViewMode;
  iconSize: number;
  sortKey: ProgramSortKey;
  sortDir: ProgramSortDir;
  linkMode: ProgramLinkMode;
  filter: ProgramFilter;
  context: ProgramBadgeContext;
  searchQuery: string;
  busy: boolean;
  onView: (next: ProgramViewMode) => void;
  onIconSize: (next: number) => void;
  onSort: (key: ProgramSortKey, dir: ProgramSortDir) => void;
  onLinkMode: (next: ProgramLinkMode) => void;
  onFilter: (next: ProgramFilter) => void;
  onSearch: (query: string) => void;
  onOpenIgnored: () => void;
}

export const ProgramToolbar = memo(function ProgramToolbar({
  count,
  totalCount,
  view,
  iconSize,
  sortKey,
  sortDir,
  linkMode,
  filter,
  context,
  searchQuery,
  busy,
  onView,
  onIconSize,
  onSort,
  onLinkMode,
  onFilter,
  onSearch,
  onOpenIgnored,
}: ProgramToolbarProps): JSX.Element {
  const { t } = useApp();
  const linkModes = PROGRAM_LINK_MODES.filter((mode) => isProgramLinkAvailable(mode, context));
  const activeLinkMode = resolveProgramLinkMode(linkMode, context);
  const filterActive = filter !== "all" || activeLinkMode !== "off";

  return (
    <PreviewToolbar
      className="pp-toolbar"
      left={
        <>
          <span className="pp-title">
            {t("panel.programpreview")}
            <span className="pp-count">{count}</span>
            {count !== totalCount && (
              <span className="pp-count-total">
                {t("program.filter.ofTotal", { total: totalCount })}
              </span>
            )}
          </span>
          <PreviewSearchInput
            value={searchQuery}
            placeholder={t("program.search.placeholder")}
            clearLabel={t("preview.toolbar.clearSearch")}
            onChange={onSearch}
          />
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
                <PreviewMenuSection title={t("preview.filter.scope")}>
                  {linkModes.map((mode) => (
                    <PreviewMenuRadioItem
                      key={mode}
                      label={t(`program.link.${mode}`)}
                      selected={activeLinkMode === mode}
                      onSelect={() => onLinkMode(mode)}
                    />
                  ))}
                </PreviewMenuSection>
                <PreviewMenuSection title={t("preview.toolbar.filter")} ruleBefore>
                  {PROGRAM_FILTERS.map((f) => (
                    <PreviewMenuRadioItem
                      key={f}
                      label={t(`program.filter.${f}`)}
                      selected={filter === f}
                      onSelect={() => onFilter(f)}
                    />
                  ))}
                </PreviewMenuSection>
                {filterActive && (
                  <>
                    <div className="menu-sep" />
                    <button
                      type="button"
                      className="menu-item"
                      onClick={() => {
                        onLinkMode("off");
                        onFilter("all");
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
                <PreviewMenuSection title={t("program.settings.view")}>
                  {PROGRAM_VIEW_MODES.map((mode) => (
                    <PreviewMenuRadioItem
                      key={mode}
                      label={t(`program.settings.view.${mode}`)}
                      selected={view === mode}
                      onSelect={() => onView(mode)}
                    />
                  ))}
                </PreviewMenuSection>
                <div className="menu-sep" />
                <PreviewMenuSlider
                  label={t("program.settings.iconSize")}
                  value={iconSize}
                  min={ICON_SIZE_MIN}
                  max={ICON_SIZE_MAX}
                  step={8}
                  onChange={onIconSize}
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
                <PreviewMenuSection title={t("program.settings.sortKey")}>
                  {PROGRAM_SORT_KEYS.map((key) => (
                    <PreviewMenuRadioItem
                      key={key}
                      label={t(`program.settings.sortKey.${key}`)}
                      selected={sortKey === key}
                      onSelect={() => onSort(key, sortDir)}
                    />
                  ))}
                </PreviewMenuSection>
                <PreviewMenuSection title={t("program.settings.sortDir")} ruleBefore>
                  {PROGRAM_SORT_DIRS.map((dir) => (
                    <PreviewMenuRadioItem
                      key={dir}
                      label={t(`program.settings.sortDir.${dir}`)}
                      selected={sortDir === dir}
                      onSelect={() => onSort(sortKey, dir)}
                    />
                  ))}
                </PreviewMenuSection>
              </>
            )}
          </PreviewIconMenuButton>

          <button
            type="button"
            className="pv-icon-btn"
            onClick={onOpenIgnored}
            disabled={busy}
            title={t("program.ignored.button")}
            aria-label={t("program.ignored.button")}
          >
            <EyeOffIcon size={15} />
          </button>
        </>
      }
    />
  );
});
