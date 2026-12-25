/**
 * 面板共用的内联图标：折叠箭头与文件夹（D210）、音量（D211）。
 *
 * 为什么要单独一个文件：相册树、媒体源树与打标菜单曾各自复制同一段 SVG——
 * 三份 `tree-chevron-icon`、两份 `tree-folder-icon`。尺寸、线宽、路径任何一处调整
 * 都得改三四遍，漏一处就是两棵树的箭头长得不一样。图标只认 `currentColor`，
 * 配色仍由 CSS 决定（`.tree-chevron-icon` / `.tree-folder-icon`）。
 */

import type { JSX } from "react";

/** 折叠箭头（展开时旋转 90°，样式复用 `.tree-arrow.on`）。 */
export function ChevronIcon(): JSX.Element {
  return (
    <svg
      className="tree-chevron-icon"
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

/** 文件夹图标（相册与媒体源共用）。 */
export function FolderIcon(): JSX.Element {
  return (
    <svg
      className="tree-folder-icon"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 5a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5z" />
    </svg>
  );
}

/**
 * 「程序」角标（**叠加**在文件夹图标上，不是换掉它）——D272 / 规划 §15.8。
 *
 * ## 三档形态（判据在 `programLink.ts` 的 `programBadgeTier`，这里只负责画）
 *
 * | `tier` | 形态 | 说的是 |
 * | --- | --- | --- |
 * | `root` | **实心**三角 + 10px | 这个目录**自己就是**某个已登记程序根 |
 * | `inner` | 半透明（`.pb-badge-inner`）+ 9px | 在某个程序根**之下**，但不是根 |
 * | `solid` | 实心（与 `root` 同形） | 媒体预览的**目录卡片**用它：那张卡片没有源树节点，判据只有 `source.programRoots` |
 * | `hollow` | **空心**（描边不填充） | 相册节点的角标：「本相册的子树里**含**已登记的程序」——它不是"这个相册是程序" |
 *
 * `none` 由调用方**不渲染**（不在这里返回 `null`：调用点要能看见"这一档不该画"的判据在
 * `programBadgeTier` 里，而不是被一个组件悄悄吞掉）。
 *
 * ## 为什么是角标而不是换图标
 *
 * 换掉 `FolderIcon` 会让 `check:tree-panels` 的"三个树面板都从 `shared/icons` 取图标"
 * 失去意义（图标不再是文件夹），用户也再分不清"这是目录"还是"这是别的东西"。
 * 角标是**叠加**语义——原有信息全在，只是多了一个身份（`sourceMenuKind` 的既有分档
 * 也是同构的：登记与否是一个附加事实，不是一种新的目录类型）。
 *
 * ## 尺寸与配色
 *
 * 10px（`FolderIcon` 是 14px），右下角叠加，**只认 `currentColor`**——配色由 CSS 的
 * `.pb-badge` 决定（沿用本文件开头的纪律）。三档的可辨性靠 CSS 的不透明度与描边，
 * 不靠这里写死颜色。
 */
export type ProgramBadgeForm = "root" | "inner" | "hollow";

export function ProgramBadgeIcon({ form }: { form: ProgramBadgeForm }): JSX.Element {
  const inner = form === "inner";
  // 空心档不填充（描边就是它的全部语义：**含**程序，不是**是**程序）。
  const hollow = form === "hollow";
  return (
    <svg
      className={`pb-badge pb-badge-${form}`}
      width={inner ? 9 : 10}
      height={inner ? 9 : 10}
      viewBox="0 0 24 24"
      fill={hollow ? "none" : "currentColor"}
      stroke="currentColor"
      strokeWidth={hollow ? 3 : 0}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/*
        一个"程序窗口"的极简形：外框 + 一条标题栏分隔线。它是**几何形**而不是某个
        具体应用的图标——角标只说明"这是程序"，不该暗示是哪一类程序（游戏 / 工具
        的分流由标记表达，不由这个图标表达）。

        实心档用 `fillRule="evenodd"` 把标题栏挖成**负形**：这样它在深色底上也是
        一个可辨认的"窗口"，而不用往 SVG 里写死一个背景色（本文件的纪律是
        "图标只认 currentColor，配色由 CSS 决定"）。
      */}
      <path
        d="M3 7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7zm3 3h12v-1H6v1z"
        fillRule="evenodd"
      />
    </svg>
  );
}

/**
 * 音量图标（三态：静音 / 一道声波 / 两道声波）。
 *
 * 视频面板与音乐面板各有一份时，尺寸、线宽、静音叉的路径都各自漂移过；现在只认
 * 这一份：`size` 决定边长（视频 18、音乐 15），`muteMark` 决定静音时是否画那道叉
 * （音乐面板的喇叭本来就不画叉）。颜色仍随 `currentColor`。
 */
export function VolumeIcon({
  volume,
  size = 18,
  muteMark = true,
}: {
  volume: number;
  size?: number;
  muteMark?: boolean;
}): JSX.Element {
  const muted = volume === 0;
  const loud = volume >= 50;
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false">
      <path d="M4 9v6h4l5 4V5L8 9H4z" fill="currentColor" />
      {!muted && (
        <path
          d="M16 8.5a4.5 4.5 0 0 1 0 7"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      )}
      {!muted && loud && (
        <path
          d="M18.5 6.5a7.5 7.5 0 0 1 0 11"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      )}
      {muted && muteMark && (
        <path
          d="M16 9.5l5 5M21 9.5l-5 5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}

/**
 * 「更多」图标（2×2 四个圆角方块，图书阅读器与媒体播放器共用）。
 */
export function MoreGridIcon(): JSX.Element {
  return (
    <svg
      className="br-more-icon"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="1" y="1" width="6" height="6" rx="1.4" />
      <rect x="9" y="1" width="6" height="6" rx="1.4" />
      <rect x="1" y="9" width="6" height="6" rx="1.4" />
      <rect x="9" y="9" width="6" height="6" rx="1.4" />
    </svg>
  );
}

/**
 * 「语言和字幕」图标（圆角屏幕框 + 底部两行错落横条：上行左长右短、下行左短右长）。
 */
export function LanguageSubtitleIcon({ size = 18 }: { size?: number }): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="2.5" y="4.5" width="19" height="15" rx="2.6" />
      <line x1="6" y1="13.2" x2="13.8" y2="13.2" />
      <line x1="16.2" y1="13.2" x2="18" y2="13.2" />
      <line x1="6" y1="16.4" x2="8.8" y2="16.4" />
      <line x1="11.2" y1="16.4" x2="18" y2="16.4" />
    </svg>
  );
}

/** 搜索图标（1.5px 线性风格）。 */
export function SearchIcon({ size = 14 }: { size?: number }): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-3.6-3.6" />
    </svg>
  );
}

/** 左翻页箭头（1.5px 线性风格）。 */
export function ChevronLeftIcon({ size = 16 }: { size?: number }): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M15 6l-6 6 6 6" />
    </svg>
  );
}

/** 右翻页箭头（1.5px 线性风格）。 */
export function ChevronRightIcon({ size = 16 }: { size?: number }): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

/** 升序排列图标（1.5px 线性风格）。 */
export function SortAscIcon({ size = 14 }: { size?: number }): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4 18h8M4 12h6M4 6h4" />
      <path d="M17 18V6m0 0l-3 3m3-3l3 3" />
    </svg>
  );
}

/** 降序排列图标（1.5px 线性风格）。 */
export function SortDescIcon({ size = 14 }: { size?: number }): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4 6h8M4 12h6M4 18h4" />
      <path d="M17 6v12m0 0l-3-3m3 3l3-3" />
    </svg>
  );
}

/** 放大图标（1.5px 线性风格）。 */
export function ZoomInIcon({ size = 15 }: { size?: number }): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-3.6-3.6M11 8v6M8 11h6" />
    </svg>
  );
}

/** 缩小图标（1.5px 线性风格）。 */
export function ZoomOutIcon({ size = 15 }: { size?: number }): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-3.6-3.6M8 11h6" />
    </svg>
  );
}

/** 展开书本图标（1.5px 线性风格）。 */
export function BookOpenIcon({ size = 15 }: { size?: number }): JSX.Element {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M2 5.5A2.5 2.5 0 0 1 4.5 3H10a2 2 0 0 1 2 2v15a2 2 0 0 0-2-2H4.5A2.5 2.5 0 0 0 2 20.5V5.5z" />
      <path d="M22 5.5A2.5 2.5 0 0 0 19.5 3H14a2 2 0 0 0-2 2v15a2 2 0 0 1 2-2h5.5a2.5 2.5 0 0 1 2.5 2.5V5.5z" />
    </svg>
  );
}

/** 筛选漏斗图标（预览面板统一工具条）。 */
export function FilterIcon({ size = 15 }: { size?: number }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M3 5h18l-7 8v5l-4 2v-7L3 5z" />
    </svg>
  );
}

/** 视图网格图标（预览面板统一工具条）。 */
export function LayoutGridIcon({ size = 15 }: { size?: number }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </svg>
  );
}

/** 排序双箭头图标（预览面板统一工具条）。 */
export function SortIcon({ size = 15 }: { size?: number }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M7 4v16M7 4L4 7M7 4l3 3" />
      <path d="M17 20V4M17 20l-3-3M17 20l3-3" />
    </svg>
  );
}

/** 隐藏/忽略图标（程序忽略清单）。 */
export function EyeOffIcon({ size = 15 }: { size?: number }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M3 3l18 18" />
      <path d="M10.6 10.6a2 2 0 0 0 2.8 2.8" />
      <path d="M9.9 5.1A10.4 10.4 0 0 1 12 5c5 0 9.3 3.1 10.5 7a11.3 11.3 0 0 1-3.1 4.8" />
      <path d="M6.6 6.6A11.4 11.4 0 0 0 1.5 12c1.2 3.9 5.5 7 10.5 7a10.4 10.4 0 0 0 4-.8" />
    </svg>
  );
}

/** 全屏展开图标。 */
export function MaximizeIcon({ size = 15 }: { size?: number }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M16 21h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" />
    </svg>
  );
}

/** 退出全屏图标。 */
export function MinimizeIcon({ size = 15 }: { size?: number }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M8 3v3a2 2 0 0 1-2 2H3M21 8h-3a2 2 0 0 1-2-2V3M3 16h3a2 2 0 0 1 2 2v3M16 21v-3a2 2 0 0 1 2-2h3" />
    </svg>
  );
}

/** 顺时针旋转图标。 */
export function RotateCwIcon({ size = 15 }: { size?: number }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
      <path d="M21 3v5h-5" />
    </svg>
  );
}

/** 书签图标。 */
export function BookmarkIcon({ size = 15, filled = false }: { size?: number; filled?: boolean }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M6 3h12a1 1 0 0 1 1 1v17l-7-4-7 4V4a1 1 0 0 1 1-1z" />
    </svg>
  );
}

/** 文件夹定位图标。 */
export function FolderOpenIcon({ size = 14 }: { size?: number }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3V7z" />
      <path d="M3 10h18l-1.5 8a2 2 0 0 1-2 1.6H6.5a2 2 0 0 1-2-1.6L3 10z" />
    </svg>
  );
}

/** 星标图标（评分 / 收藏）。 */
export function RatingStarIcon({ size = 14, filled = false }: { size?: number; filled?: boolean }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M12 3l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.8 6.2 20.9l1.1-6.5-4.7-4.6 6.5-.9L12 3z" />
    </svg>
  );
}

/** 标签图标。 */
export function TagIcon({ size = 14 }: { size?: number }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z" />
      <circle cx="8" cy="8" r="1.4" />
    </svg>
  );
}

/** 复位/刷新图标。 */
export function RotateCcwIcon({ size = 14 }: { size?: number }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </svg>
  );
}
