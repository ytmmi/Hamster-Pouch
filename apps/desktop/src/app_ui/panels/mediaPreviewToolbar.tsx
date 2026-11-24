/**
 * 媒体预览面板：**顶部工具条**（模式切换 / 后缀名筛选 / 计数 / 图片尺寸滑条 / 视图与排序下拉）。
 *
 * 从 `MediaPreviewPanel.tsx` 拆出来的（单文件 1200 行硬上限，`pnpm check:line-count`）。
 *
 * 工具条只渲染、不改语义：两个下拉的清单**由取值域派生**（不写第二份清单，见
 * `mediaPreviewView.ts`），缺省值与「本会话覆盖」的规则在 `mediaPreviewSession.ts`。
 * 「视图」下拉只在「预览图」模式下有效（列表模式置灰并给出原因）——它只改变缩略图的排布方式。
 *
 * ## 后缀名筛选（2026-11-24 / D239）
 *
 * 此前这里是一个 `<select>`：「全部 / 图像 / 视频 / 音频」四档（按 `media_type` 筛）。
 * **四档已整体删除**，改成按**后缀名**多选：
 *
 * - 候选**不是**写死的清单，而是由 `extensionFacet` 从**当前所选源 / 相册的条目**里算出来的
 *   ——相册 a 里只有 png 时，下拉里就只有 png；
 * - 每项后面跟着**这个后缀在当前来源里的条目数**；
 * - 复选框在**后缀名前面**，可多选；**一个都不勾 = 显示全部**（用户口径）；
 * - 顶部有搜索框：后缀一多（一个源里几十种扩展名）时靠它收敛，而不是让人滚。
 *
 * 弹层复用 `ContextMenu`（portal 到 `document.body`）：面板内自行绝对定位会被 dockview
 * 动画期的 `transform` 俘获、再被 `.dv-groupview { overflow: hidden }` 裁掉——本项目已登记过
 * 这个缺陷（`docs/issues/0013`），所以这里不引入第二种做法。关闭判定与工具条下拉共用
 * `shouldCloseDropdown`（按钮外 / 弹层外才算"别处"）。
 */

import { useEffect, useRef, useState, type JSX } from "react";

import { ContextMenu } from "../menu/ContextMenu";
import type { Translate, TranslationKey } from "../i18n";
import { ToolbarDropdown, type DropdownOption } from "./mediaPreviewDropdown";
import {
  MEDIA_IMAGE_SIZE_MAX,
  MEDIA_IMAGE_SIZE_MIN,
  MEDIA_IMAGE_SIZE_STEP,
  MEDIA_SORT_KEYS,
  MEDIA_VIEW_MODES,
  SORT_DIRECTIONS,
  shouldCloseDropdown,
  type ExtensionFacet,
  type MediaSortKey,
  type MediaViewMode,
  type SortDirection,
} from "./mediaPreviewView";

/** 模式：预览图（三种视图）/ 文件名列表。 */
export type MediaPreviewMode = "thumb" | "name";

/** 视图 / 排序键 / 方向 → i18n 键（与注册表候选的 `title_key` 同形）。 */
function viewLabelKey(view: MediaViewMode): TranslationKey {
  return `media.settings.view.${view}`;
}
function sortKeyLabelKey(key: MediaSortKey): TranslationKey {
  return `media.settings.sortKey.${key}`;
}
function sortDirLabelKey(dir: SortDirection): TranslationKey {
  return `media.settings.sortDir.${dir}`;
}

/** 后缀 → 下拉里显示的文案（无后缀的文件单列一项，不用空字符串当标签）。 */
function extensionLabel(ext: string, t: Translate): string {
  return ext === "" ? t("media.filter.extNone") : ext;
}

/** 后缀名筛选下拉：按钮 + portal 弹层（搜索框 + 复选框行 + 每个后缀的条目数）。 */
export function ExtensionFilterDropdown({
  facets,
  selected,
  onToggle,
  t,
}: {
  /** **当前来源/相册**里真实存在的后缀与条目数（`extensionFacet` 的结果）。 */
  facets: readonly ExtensionFacet[];
  /** 已勾选的后缀（空 = 不筛，显示全部）。 */
  selected: readonly string[];
  /** 勾选 / 取消一项（面板负责把新数组写回 state）。 */
  onToggle: (ext: string) => void;
  t: Translate;
}): JSX.Element {
  const btnRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!anchor) return;
    /**
     * 关闭条件：**在按钮与弹层之外**按下（与 `ToolbarDropdown` 同一份判定）。
     *
     * 弹层由 `ContextMenu` portal 到 `document.body`，DOM 上**不在按钮里**，所以两条排除
     * 缺一不可——只排除按钮的话，按在选项上的 `mousedown` 会先关掉弹层并卸载它，
     * 选项的 `click` 根本不会发生（"能开、点了没反应"）。
     */
    const onDown = (e: MouseEvent) => {
      const target = e.target;
      const inButton = target instanceof Node && Boolean(btnRef.current?.contains(target));
      const inPopup = target instanceof Element && Boolean(target.closest(".context-menu"));
      if (!shouldCloseDropdown(inButton, inPopup)) return;
      setAnchor(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAnchor(null);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [anchor]);

  // 关掉弹层即清空搜索词：下次打开从完整清单开始（残留的过滤词会让人以为后缀丢了）。
  useEffect(() => {
    if (!anchor) setQuery("");
  }, [anchor]);

  const selectedSet = new Set(selected);
  const needle = query.trim().toLowerCase();
  const rows = facets.filter((facet) => {
    if (!needle) return true;
    return extensionLabel(facet.ext, t).toLowerCase().includes(needle);
  });

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="mp-dd mp-filter"
        aria-haspopup="menu"
        aria-expanded={anchor ? "true" : "false"}
        title={t("media.filter.extHint")}
        onClick={() => {
          const rect = btnRef.current?.getBoundingClientRect();
          if (!rect) return;
          // 锚在按钮**左下角**：弹层左边缘与按钮左边缘**平齐**（用户口径 2026-11-24；
          // 此前锚右边缘、弹层与按钮右边缘平齐，看起来像被右对齐的"下拉"而不是从按钮展开的筛选窗）。
          // 弹层比按钮宽（252px）：右越界时 `ContextMenu` 仍然会翻到该点左侧兜底。
          setAnchor((prev) => (prev ? null : { x: rect.left, y: rect.bottom + 2 }));
        }}
      >
        {/* 按钮上**只显示「类型」**、不回显已选后缀（用户口径 2026-11-24：选择后顶部类型旁边
            不显示选择的后缀）。勾选状态的唯一去处是弹层里的复选框——与「视图 / 排序」那类
            "永远有一个生效取值"的下拉不同，这里是多选筛，按钮回显会把面板宽度撑成一行后缀清单。 */}
        <span className="mp-dd-label">{t("media.filter.ext")}</span>
        <span className="mp-dd-caret">▾</span>
      </button>
      {anchor && (
        <ContextMenu x={anchor.x} y={anchor.y}>
          <div className="mp-ext-pop">
            <input
              className="mp-ext-search"
              type="search"
              value={query}
              placeholder={t("media.filter.extSearch")}
              aria-label={t("media.filter.extSearch")}
              autoFocus
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="mp-ext-list">
              {rows.length === 0 ? (
                <span className="mp-ext-empty">{t("media.filter.extEmpty")}</span>
              ) : (
                rows.map((facet) => {
                  const on = selectedSet.has(facet.ext);
                  return (
                    <button
                      key={facet.ext === "" ? " ext:none" : facet.ext}
                      type="button"
                      className="mp-ext-row"
                      aria-pressed={on}
                      title={extensionLabel(facet.ext, t)}
                      onClick={() => onToggle(facet.ext)}
                    >
                      {/* 复选框在**后缀名前面**（用户口径）；用方块而不是 ✓，好与菜单里的
                          勾选行区分开：这里是"多选筛选"，不是"打标"。 */}
                      <span className={on ? "mp-ext-box on" : "mp-ext-box"} aria-hidden="true" />
                      <span className="mp-ext-name">{extensionLabel(facet.ext, t)}</span>
                      <span className="mp-ext-count">{facet.count}</span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </ContextMenu>
      )}
    </>
  );
}

export interface MediaPreviewToolbarProps {
  viewMode: MediaPreviewMode;
  onViewModeChange: (mode: MediaPreviewMode) => void;
  /** 当前来源/相册里真实存在的后缀与条目数（下拉候选的唯一来源）。 */
  extensions: readonly ExtensionFacet[];
  /** 已勾选的后缀（空数组 = 不筛，显示全部）。 */
  selectedExtensions: readonly string[];
  /** 勾选 / 取消一个后缀。 */
  onToggleExtension: (ext: string) => void;
  /** 已选中条目数与当前页条目总数（工具条中部的计数文案）。 */
  selectedCount: number;
  totalCount: number;
  /**
   * 是否仍在**后台翻页**（全库可翻之后，取数是"首屏第一页 + 后台继续翻完"）。
   *
   * 为真时计数必须如实说明"还只是已取到的部分"——否则用户看到 `500 项` 会以为
   * 库里只有 500 张，而这正是缺陷 0018 里"只能看到 300 张"的观感来源。
   */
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

/** 面板顶部工具条（受控：所有取值与回调都由面板传入）。 */
export function MediaPreviewToolbar({
  viewMode,
  onViewModeChange,
  extensions,
  selectedExtensions,
  onToggleExtension,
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
  /**
   * 「视图」下拉：**由取值域派生**（不写第二份清单），仅在「预览图」模式下有效
   * （列表模式置灰并给出原因）。
   */
  const viewOptions: DropdownOption[] = MEDIA_VIEW_MODES.map((mode) => ({
    value: mode,
    label: t(viewLabelKey(mode)),
    selected: view === mode,
  }));

  /**
   * 「排序」下拉：四个排序键 + **一条横线** + 正序 / 倒序（用户口径）。
   *
   * 两组都由各自的取值域派生，横线挂在**方向组的第一项**之前（`ruleBefore`），
   * 因此它既不会跑到最上面，也不会在项数变化时错位。
   */
  const sortOptions: DropdownOption[] = [
    ...MEDIA_SORT_KEYS.map((key) => ({
      value: key,
      label: t(sortKeyLabelKey(key)),
      selected: sortKey === key,
    })),
    ...SORT_DIRECTIONS.map((dir, index) => ({
      value: dir,
      label: t(sortDirLabelKey(dir)),
      selected: sortDir === dir,
      ruleBefore: index === 0,
    })),
  ];

  return (
    <div className="mp-toolbar">
      <div className="mp-toggle">
        <button
          className={viewMode === "thumb" ? "active" : ""}
          onClick={() => onViewModeChange("thumb")}
        >
          {t("media.viewThumb")}
        </button>
        <button
          className={viewMode === "name" ? "active" : ""}
          onClick={() => onViewModeChange("name")}
        >
          {t("media.viewName")}
        </button>
      </div>
      {/* 后缀名筛选：候选与计数都来自**当前来源/相册**（`extensions` 由面板算好传进来），
          一个都不勾就是显示全部——因此这里没有"全部"这个特殊选项。 */}
      <ExtensionFilterDropdown
        facets={extensions}
        selected={selectedExtensions}
        onToggle={onToggleExtension}
        t={t}
      />
      <span className="mp-count" title={loading ? t("media.loadingAllHint") : undefined}>
        {selectedCount > 0
          ? t("media.selectedCount", {
              selected: selectedCount,
              total: totalCount,
            })
          : loading
            ? t("media.loadingAll", { count: totalCount })
            : t("media.itemCount", { count: totalCount })}
      </span>
      {/* 图片尺寸滑条：位置固定在「视图」**左边**（用户口径），只影响「预览图」模式。 */}
      <span className="mp-size">
        <span className="mp-size-label">{t("media.settings.imageSize")}</span>
        <input
          type="range"
          className="mp-size-range"
          min={MEDIA_IMAGE_SIZE_MIN}
          max={MEDIA_IMAGE_SIZE_MAX}
          step={MEDIA_IMAGE_SIZE_STEP}
          value={imageSize}
          disabled={viewMode !== "thumb"}
          aria-label={t("media.settings.imageSize")}
          title={`${t("media.imageSizeHint")} — ${imageSize}px`}
          onChange={(e) => onChooseImageSize(Number(e.target.value))}
        />
        <span className="mp-size-value">{imageSize}</span>
      </span>
      <ToolbarDropdown
        labelKey="media.settings.view"
        currentLabel={t(viewLabelKey(view))}
        options={viewOptions}
        disabled={viewMode !== "thumb"}
        disabledHint={t("media.viewOnlyInThumb")}
        t={t}
        onSelect={onChooseView}
      />
      <ToolbarDropdown
        labelKey="media.settings.sortKey"
        currentLabel={`${t(sortKeyLabelKey(sortKey))} · ${t(sortDirLabelKey(sortDir))}`}
        options={sortOptions}
        t={t}
        onSelect={onChooseSort}
      />
    </div>
  );
}
