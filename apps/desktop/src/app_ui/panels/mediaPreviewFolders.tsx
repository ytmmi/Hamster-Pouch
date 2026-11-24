/**
 * 媒体预览面板：**子文件夹分区**（第一层文件夹卡片 + 分隔线与「显示子文件夹文件」选框）。
 *
 * 用户口径（2026-11-24 / D241）：「面板中加入一条横线，分隔文件和子文件夹，子文件夹在上，
 * 文件在下，横线中加入『显示子文件夹文件』选框，默认选择」；补充：「子文件夹只显示 1 层，
 * 不进行递归，如果无子文件夹，则显示原样，即无分隔线的样子」。
 *
 * 三条都由本组件与它的**唯一调用点**（`MediaPreviewPanel.tsx`）决定：
 *
 * - **在文件之上**：分区挂在工具条与条目容器之间，条目容器因此只负责文件；
 * - **只显示 1 层**：卡片来自 `folderFacet`，它只取相对当前 `dirPath` 的**第一段**
 *   （`topFolderOf`）。更深的层级要等用户点进文件夹——那时它自然成为新的第一层；
 * - **无子文件夹就没有这一块**：`folders.length === 0` 时本组件返回 `null`，
 *   连横线一起消失。这与"没有任何筛选就不该有条筛选器"是同一条判断：一个只画一条
 *   横线、上面什么也没有的分区只是在浪费纵向空间。
 *
 * 卡片是 `<button>`（与缩略图单元、列表行一致）：可聚焦、可回车触发，读屏也能读成按钮。
 * 点击 = 把面板的 `dirPath` 设为这个子目录（`source.panel` 的既有导航口径）。
 *
 * ## 选框为什么是**胶囊开关**而不是原生复选框
 *
 * 用户口径称作「选框」，但宿主只允许**一种**勾选框形态：`shared/SwitchToggle.tsx`
 * 的胶囊开关（`role="switch"` + `aria-checked`），`pnpm check:settings` 断言
 * `app_ui` 内**不得**出现原生复选框输入（该门禁按字面量递归扫描，注释里提到也算）。
 * 图标/卡片这类视觉细节可以按面板定制，"开关长什么样"不行——同一个布尔量在设置、
 * 控件标准与本面板里必须同形。
 */

import type { JSX } from "react";

import type { ThemeName } from "@hamster-pouch/ui";

import type { Translate } from "../i18n";
import { SwitchToggle } from "../shared/SwitchToggle";
import { FolderIcon } from "./shared/icons";
import type { FolderFacet } from "./mediaPreviewView";

export interface MediaPreviewFoldersProps {
  /** **第一层**子文件夹（已过后缀筛选、不受「显示子文件夹文件」影响）。 */
  folders: readonly FolderFacet[];
  /** 「显示子文件夹文件」的勾选态（缺省 `true`：保持面板既有行为）。 */
  includeNested: boolean;
  /** 勾选 / 取消「显示子文件夹文件」。 */
  onToggleNested: (next: boolean) => void;
  /** 打开一个子文件夹（相对当前层级的第一层名字，不含分隔符）。 */
  onOpen: (folder: string) => void;
  /** 当前主题（胶囊开关的取色来自 `@hamster-pouch/ui` 的 token 表）。 */
  theme: ThemeName;
  t: Translate;
}

/**
 * 子文件夹分区：卡片行 + 一条横线（横线右端是「显示子文件夹文件」选框）。
 *
 * 没有子文件夹时返回 `null`——**连横线一起不渲染**（用户口径「如果无子文件夹，
 * 则显示原样，即无分隔线的样子」）。这条判断放在组件内部而不是调用点：调用点若还要
 * 记得包一层 `folders.length > 0`，迟早会在某个分支里漏掉，留下一根孤零零的横线。
 */
export function MediaPreviewFolders({
  folders,
  includeNested,
  onToggleNested,
  onOpen,
  theme,
  t,
}: MediaPreviewFoldersProps): JSX.Element | null {
  if (folders.length === 0) return null;
  return (
    <div className="mp-folders">
      <div className="mp-folder-row">
        {folders.map(({ folder, count }) => (
          <button
            key={folder}
            type="button"
            className="mp-folder"
            title={`${t("media.openFolder", { name: folder })} · ${t(
              "media.folderCount",
              { count },
            )}`}
            onClick={() => onOpen(folder)}
          >
            <FolderIcon />
            <span className="mp-folder-name">{folder}</span>
            <span className="mp-folder-count">{t("media.folderCount", { count })}</span>
          </button>
        ))}
      </div>
      {/* 横线 + 选框：线占满剩余宽度，选框贴在右端（截图里的位置）。
          容器用 `<span>` + 文字节点而不是 `<label>`：`<label>` 不得包住其它可交互元素
          （胶囊开关自己是 `<button role="switch">`），文案改由它的 `label` 属性承载。 */}
      <div className="mp-divider">
        <span className="mp-divider-line" aria-hidden="true" />
        <span className="mp-divider-check">
          <SwitchToggle
            checked={includeNested}
            theme={theme}
            onChange={onToggleNested}
            label={t("media.showNestedFiles")}
          />
          <span>{t("media.showNestedFiles")}</span>
        </span>
      </div>
    </div>
  );
}
