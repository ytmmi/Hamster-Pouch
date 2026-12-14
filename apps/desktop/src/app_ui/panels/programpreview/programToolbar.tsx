/**
 * 程序预览面板的**工具条**（D266 阶段 2 / P6）。
 *
 * 从 `ProgramPreviewPanel.tsx` 拆出来（单文件 ≤ 1200 行硬门禁；面板本体已经把
 * 网格、菜单、事件订阅都装在身上）。本文件**只渲染控件**，判据全在
 * `programView.ts` / `programLink.ts` 的纯函数里——工具条不自己判定"这一档可不可用"。
 *
 * ## 为什么「跟随源」与「只显示」不做成面板设置
 *
 * 两者都是**当前上下文的临时视角**：
 * - 「跟随源」跟着用户在源树上点的目录走，存下来会在下次打开时指向一个早已
 *   不相干的目录；
 * - 「只显示」是一次性的排障视角（"还有哪些没设 exe"）。
 *
 * 因此它们和媒体预览的后缀筛选同一处置：**本会话覆盖**（`programSession.ts` 的
 * 模块级变量），不进「全部设置」。这也是为什么 `panels.ts` 里**没有** `follow` /
 * `filter` 两个设置项——声明了却没人持久化会变成"改了设置下次就没了"。
 */

import type { JSX } from "react";

import { useApp } from "../../core/AppContext";
import {
  PROGRAM_FILTERS,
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
  /** 当前列表是否被筛选过（决定计数旁是否给"共 N 个"的对照）。 */
  totalCount: number;
  view: ProgramViewMode;
  sortKey: ProgramSortKey;
  sortDir: ProgramSortDir;
  linkMode: ProgramLinkMode;
  filter: ProgramFilter;
  /** 当前上下文（与面板取数用的是同一份）。 */
  context: ProgramBadgeContext;
  searchQuery: string;
  busy: boolean;
  onView: (next: ProgramViewMode) => void;
  onSort: (key: ProgramSortKey, dir: ProgramSortDir) => void;
  onLinkMode: (next: ProgramLinkMode) => void;
  onFilter: (next: ProgramFilter) => void;
  onSearch: (query: string) => void;
  onOpenIgnored: () => void;
}

export function ProgramToolbar({
  count,
  totalCount,
  view,
  sortKey,
  sortDir,
  linkMode,
  filter,
  context,
  searchQuery,
  busy,
  onView,
  onSort,
  onLinkMode,
  onFilter,
  onSearch,
  onOpenIgnored,
}: ProgramToolbarProps): JSX.Element {
  const { t } = useApp();
  // **不可用的档位不出现**：没有当前目录就别给「跟随当前目录」——
  // 一个点下去必然退化成别的档位的选项是噪声（与候选抽屉的范围档同一条口径）。
  const linkModes = PROGRAM_LINK_MODES.filter((mode) => isProgramLinkAvailable(mode, context));
  const activeLinkMode = resolveProgramLinkMode(linkMode, context);
  return (
    <div className="pp-toolbar">
      <span className="pp-title">
        {t("panel.programpreview")}
        <span className="pp-count">{count}</span>
        {/* 筛选生效时给一条对照，避免用户以为"程序少了"（与媒体预览的计数同款）。 */}
        {count !== totalCount && (
          <span className="pp-count-total">{t("program.filter.ofTotal", { total: totalCount })}</span>
        )}
      </span>
      <div className="pp-toolbar-right">
        <div className="pp-search-wrap">
          <input
            type="search"
            className="pp-search"
            value={searchQuery}
            placeholder={t("program.search.placeholder")}
            aria-label={t("program.search.placeholder")}
            onChange={(e) => onSearch(e.currentTarget.value)}
          />
          {searchQuery.length > 0 && (
            <button
              type="button"
              className="pp-search-clear"
              onClick={() => onSearch("")}
              aria-label="Clear"
              title="Clear"
            >
              ✕
            </button>
          )}
        </div>
        <div className="pp-toolbar-group">
          <select
            className="pp-select"
            value={activeLinkMode}
            onChange={(e) => onLinkMode(e.currentTarget.value as ProgramLinkMode)}
            title={t("program.link.hint")}
          >
            {linkModes.map((mode) => (
              <option key={mode} value={mode}>
                {t(`program.link.${mode}`)}
              </option>
            ))}
          </select>
          <select
            className="pp-select"
            value={filter}
            onChange={(e) => onFilter(e.currentTarget.value as ProgramFilter)}
            title={t("program.filter.hint")}
          >
            {PROGRAM_FILTERS.map((f) => (
              <option key={f} value={f}>
                {t(`program.filter.${f}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="pp-toolbar-group">
          <select
            className="pp-select"
            value={sortKey}
            onChange={(e) => onSort(e.currentTarget.value as ProgramSortKey, sortDir)}
            title={t("program.settings.sortKey")}
          >
            {PROGRAM_SORT_KEYS.map((key) => (
              <option key={key} value={key}>
                {t(`program.settings.sortKey.${key}`)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="pp-btn pp-btn-icon"
            onClick={() => onSort(sortKey, sortDir === "asc" ? "desc" : "asc")}
            title={t("program.settings.sortDir")}
            aria-label={t("program.settings.sortDir")}
          >
            {sortDir === "asc" ? "↑" : "↓"}
          </button>
          <select
            className="pp-select"
            value={view}
            onChange={(e) => onView(e.currentTarget.value as ProgramViewMode)}
            title={t("program.settings.view")}
          >
            {PROGRAM_VIEW_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {t(`program.settings.view.${mode}`)}
              </option>
            ))}
          </select>
        </div>
        <span className="pp-toolbar-sep" aria-hidden="true" />
        <button type="button" className="pp-btn" onClick={onOpenIgnored} disabled={busy}>
          {t("program.ignored.button")}
        </button>
      </div>
    </div>
  );
}
