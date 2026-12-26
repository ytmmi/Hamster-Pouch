/**
 * 媒体预览面板：**子树分区**（上一级卡片 + 第一层文件夹卡片 + 分隔线与「显示子树文件」选框）。
 *
 * 用户口径（2026-11-24 / D241）：「面板中加入一条横线，分隔文件和子文件夹，子文件夹在上，
 * 文件在下，横线中加入『显示子文件夹文件』选框，默认选择」；补充：「子文件夹只显示 1 层，
 * 不进行递归，如果无子文件夹，则显示原样，即无分隔线的样子」。
 *
 * 同日追加（D244，用户指令）：
 *
 * 1. 「进入子文件夹后，在最左边显示上一级文件夹」——卡片行的**第一张**是上一级，
 *    位于所有子文件夹卡片之前（用户口径「在最左边」）；
 * 2. 「『子文件夹』表述更改为『子树』」——分区表述与复选框文案一并改成「子树」：
 *    它表达的是"当前层级之下的整棵目录树"，而不是只看一层；卡片本身仍只列出**一层**
 *    （上一层的口径不变），"子树"说的是这个分区管辖的范围，不是它摊开了几层。
 *
 * 三条结构口径都由本组件与它的**唯一调用点**（`MediaPreviewPanel.tsx`）决定：
 *
 * - **在文件之上**：分区挂在工具条与条目容器之间，条目容器因此只负责文件；
 * - **只显示 1 层**：卡片来自 `folderFacet`，它只取相对当前 `dirPath` 的**第一段**
 *   （`topFolderOf`）。更深的层级要等用户点进文件夹——那时它自然成为新的第一层；
 * - **无子树就没有这一块**：既没有上一级、也没有子文件夹时本组件返回 `null`，
 *   连横线一起消失。这与"没有任何筛选就不该有条筛选器"是同一条判断：一个只画一条
 *   横线、上面什么也没有的分区只是在浪费纵向空间。
 *
 * 卡片是 `<button>`（与缩略图单元、列表行一致）：可聚焦、可回车触发，读屏也能读成按钮。
 * 点击 = 把面板的 `dirPath` 设为那个目录（`source.panel` 的既有导航口径）；上一级那张
 * 走的是同一个回调，传的是 `parentPrefixOf(dirPath)` 算出来的父前缀——**不是**另开一条
 * 导航路径，否则"进去"与"回来"迟早会在某个边界（根目录、反斜杠路径）上给出不同结果。
 *
 * ## 选框用**原生复选框**（用户口径 2026-11-24 明确）
 *
 * 胶囊开关（`shared/SwitchToggle.tsx`）的适用范围是**设置项**：立即生效的偏好、
 * 控件标准里的 `switch` / `checkbox`、菜单与蓝图里的布尔项。它们表达的是"某个
 * 长期状态现在是开还是关"，用胶囊能一眼读出状态。
 *
 * 本处是**列表筛选器的一部分**：它只决定文件区这一次列出哪些条目，不是一条要长期
 * 保存的偏好。这类"勾选一组条目"的表单式布尔值用原生复选框——勾选框与文案在同一行，
 * 点文字也能切换，观感与「类型」筛选弹层一致（同属本面板的筛选面）。
 */

import { memo, useState, type JSX } from "react";

import type { Translate } from "../i18n";
import { hasDraggedFiles, readDraggedFileIds } from "../shared/dragFiles";
import { FolderIcon, ProgramBadgeIcon } from "./shared/icons";
import type { ProgramBadgeTier } from "./programpreview/programLink";
import type { FolderFacet } from "./mediaPreviewView";

export interface MediaPreviewFoldersProps {
  /** **第一层**子文件夹（已过后缀筛选、不受「显示子树文件」影响）。 */
  folders: readonly FolderFacet[];
  /**
   * 有没有**上一级**可退（`false` = 已在根 / 没有上一级，不画那张卡片）。
   *
   * 目录视图 = `parentPrefixOf(dirPath) !== null`（D244）；相册视图 = 当前相册有**父相册**
   * （D246）——相册的层级是相册树，"上一级"就是父相册，与文件路径无关。组件只认这个
   * 布尔值，判据留在调用点（两套层级各有各的纯函数）。
   */
  hasParent: boolean;
  /** 「显示子树文件」的勾选态（缺省 `true`：保持面板既有行为）。 */
  includeNested: boolean;
  /** 勾选 / 取消「显示子树文件」。 */
  onToggleNested: (next: boolean) => void;
  /** 打开一个**第一层**子文件夹（只传名字，前缀由调用点按当前层级拼）。 */
  onOpen: (folder: string) => void;
  /** 回到上一级（调用点按 `parentPrefixOf` 的前缀导航）。 */
  onOpenParent: () => void;
  /**
   * 这张卡片该画哪一档**程序角标**（D272 / 规划 §15.8.5 裁决 1 的 (b)）。
   *
   * **判据不在本组件**：卡片只有"当前层级下的第一段名"（`folder`），拼完整相对路径
   * 需要调用点手里的 `scopePath` 与源 id——本组件不持有那两样，也不该去猜。
   * 调用点传一个**按 `folder` 求档位**的函数（内部走 `programBadgeTier`，与源树
   * **同一个判据**）。
   *
   * **相册视图必须传"恒 `none`"**（或不传）：那里的 `folder` 是**相册 id**、不是路径，
   * 拿去比程序根会把一串 uuid 当成相对路径。
   *
   * 省略 = 不画任何角标（既有行为零回归）。
   */
  badgeTierOf?: (folder: string) => ProgramBadgeTier;
  /** 拖放文件到文件夹卡片（`folder = null` 表示上一级；`copy = true` 表示复制，否则移动）。 */
  onDropFiles?: (folder: string | null, fileIds: string[], copy: boolean) => void;
  t: Translate;
}

/**
 * 子树分区：上一级卡片 + 卡片行 + 一条横线（横线右端是「显示子树文件」选框）。
 *
 * 既没有上一级、也没有子文件夹时返回 `null`——**连横线一起不渲染**（用户口径
 * 「如果无子文件夹，则显示原样，即无分隔线的样子」）。这条判断放在组件内部而不是
 * 调用点：调用点若还要记得包一层判断，迟早会在某个分支里漏掉，留下一根孤零零的横线。
 */
export const MediaPreviewFolders = memo(function MediaPreviewFolders({
  folders,
  hasParent,
  includeNested,
  onToggleNested,
  onOpen,
  onOpenParent,
  badgeTierOf,
  onDropFiles,
  t,
}: MediaPreviewFoldersProps): JSX.Element | null {
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  if (!hasParent && folders.length === 0) return null;

  const dropHandlers = (targetKey: string, folderArg: string | null) =>
    onDropFiles
      ? {
          onDragOver: (e: React.DragEvent<HTMLButtonElement>) => {
            if (!hasDraggedFiles(e)) return;
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = e.ctrlKey ? "copy" : "move";
            setDropTarget(targetKey);
          },
          onDragLeave: (e: React.DragEvent<HTMLButtonElement>) => {
            const related = e.relatedTarget;
            if (related instanceof Node && e.currentTarget.contains(related)) return;
            setDropTarget((cur) => (cur === targetKey ? null : cur));
          },
          onDrop: (e: React.DragEvent<HTMLButtonElement>) => {
            if (!hasDraggedFiles(e)) return;
            e.preventDefault();
            e.stopPropagation();
            setDropTarget(null);
            const ids = readDraggedFileIds(e);
            if (ids.length > 0) {
              onDropFiles(folderArg, ids, e.ctrlKey);
            }
          },
        }
      : {};

  return (
    <div className="mp-folders">
      <div className="mp-folder-row">
        {/* 上一级恒在**最左边**（用户口径）：它不是"某个子文件夹"，而是这一层的出口，
            因此排在全部卡片之前而不是跟着名字排序。 */}
        {hasParent && (
          <button
            type="button"
            className={`mp-folder mp-folder-up${dropTarget === "__parent__" ? " drop-target" : ""}`}
            title={t("media.openParentFolder")}
            onClick={onOpenParent}
            {...dropHandlers("__parent__", null)}
          >
            <FolderIcon />
            <span className="mp-folder-name">{t("media.parentFolder")}</span>
          </button>
        )}
        {folders.map(({ folder, label, count }) => {
          const tier = badgeTierOf?.(folder) ?? "none";
          return (
            <button
              key={folder}
              type="button"
              className={`mp-folder${dropTarget === folder ? " drop-target" : ""}`}
              title={`${t("media.openSubtree", { name: label ?? folder })} · ${t(
                "media.folderCount",
                { count },
              )}`}
              onClick={() => onOpen(folder)}
              {...dropHandlers(folder, folder)}
            >
              {/*
                图标单独包一层 `.tree-folder`：角标是**绝对定位到右下角**的，
                而 `.mp-folder` 是整张卡片（图标 + 名称 + 计数）。直接放在卡片里，
                角标会贴到**卡片**的右下角而不是**图标**的右下角。
                源树那边 `.tree-folder` 本来就只包图标，因此这里复用同一个类名，
                两处的角标落点由同一条 CSS 决定。
              */}
              <span className="tree-folder">
                <FolderIcon />
                {/* 程序角标**叠加**在文件夹图标上（不换掉它）；`none` 档不渲染。 */}
                {tier !== "none" ? <ProgramBadgeIcon form={tier} /> : null}
              </span>
              <span className="mp-folder-name">{label ?? folder}</span>
              <span className="mp-folder-count">{t("media.folderCount", { count })}</span>
            </button>
          );
        })}
      </div>
      {/* 横线 + 选框：线占满剩余宽度，选框贴在右端（截图里的位置）。
          原生复选框包在 `<label>` 里：点文字也能切换，且它就是"勾选一组条件"的表单控件
          （胶囊开关留给设置项，见文件头的说明）。 */}
      <div className="mp-divider">
        <span className="mp-divider-line" aria-hidden="true" />
        <label className="mp-divider-check">
          <input
            type="checkbox"
            checked={includeNested}
            onChange={(e) => onToggleNested(e.target.checked)}
          />
          <span>{t("media.showNestedFiles")}</span>
        </label>
      </div>
    </div>
  );
});
