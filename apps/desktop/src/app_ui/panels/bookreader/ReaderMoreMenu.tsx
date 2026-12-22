/**
 * 图书阅读器右上角的**「更多」图标**。
 *
 * 点击直接开合左右两栏：左侧默认显示目录（栏内可切换书签 / 笔记 / 高亮），
 * 右侧显示阅读选项。这里不再弹出第二层项目菜单。
 */

import type { JSX } from "react";
import type { Translate } from "../../i18n";
import { MoreGridIcon } from "../shared/icons";

export { MoreGridIcon };

export interface ReaderMoreMenuProps {
  /** 当前左右两栏是否都已展开（用于按钮的 aria-expanded）。 */
  expanded: boolean;
  /** 是否有任一内置栏展开（决定图标是否高亮）。 */
  anyActive: boolean;
  onToggle: () => void;
  t: Translate;
}

export function ReaderMoreMenu({
  expanded,
  anyActive,
  onToggle,
  t,
}: ReaderMoreMenuProps): JSX.Element {
  return (
    <div className="br-more">
      <button
        type="button"
        className={`br-btn br-more-btn${anyActive ? " br-more-btn-active" : ""}`}
        aria-label={t("bookreader.more")}
        aria-expanded={expanded}
        title={t("bookreader.more")}
        onClick={onToggle}
      >
        <MoreGridIcon />
      </button>
    </div>
  );
}
