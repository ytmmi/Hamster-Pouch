/**
 * 程序预览的**磁贴单元**（D262 / 规划 §7.3；信息密度见 D266 阶段 2 / P5）。
 *
 * `memo` + 恒定引用回调：一页几十个格子，父面板每次重渲染（滚动、选中变化）都重建
 * 内联箭头函数会让 `memo` 完全失效。回调由 `ProgramPreviewPanel` 包好后传进来。
 *
 * ## P5：信息密度
 *
 * 补三样（都是"数据已经在手、只是没画"）：
 *
 * - **标记小点**：`row.marks` 早就随 `ProgramItem` 回来了，此前**零使用**。
 *   `game` / `tool` 各一种颜色（与标记 chip 的 warning 色系同源），其余标记不画
 *   （程序上的标记就是这两个细分 + `program` 本身，把 `program` 也画出来等于每个
 *   格子都有点，没有信息量）。
 * - **运行中指示**：`program.launched` / `.exited` 驱动的那个点。
 * - **统计小字**：`cellStatsText` 早已写好但**零调用方**——它只出现在统计开关打开
 *   且真的启动过时（否则每个格子都挂一行「—」，把网格撑高）。
 */

import { memo, type DragEvent, type JSX } from "react";

import { useApp } from "../../core/AppContext";
import { ProgramIcon } from "./ProgramIcon";
import { formatRunDuration, orPlaceholder } from "./programView";
import type { ProgramFocusKey, ProgramSelectModifiers } from "./programSelection";

/** 单元格渲染所需的字段（`ProgramItem` 的子集 + 视图开关）。 */
export interface ProgramCellProps {
  repoId: string;
  fileId: string;
  name: string;
  version: string | null;
  iconSize: number;
  showName: boolean;
  iconStatus: number;
  /** 该程序的标记集合（`program` / `game` / `tool` …）。 */
  marks: readonly string[];
  /** 这个程序现在是否在运行（`program.launched` / `.exited` 驱动）。 */
  running: boolean;
  launchCount: number;
  totalRunSeconds: number;
  selected: boolean;
  /**
   * **按格子**的图标刷新种子（P4）：变化即让这一格重取一次图标。
   *
   * 旧版是一个全局 `refreshToken`——右键「刷新图标」会让**所有**格子重取一遍。
   */
  refreshSeed: number;
  onSelect: (fileId: string, event: ProgramSelectModifiers) => void;
  onOpen: (fileId: string) => void;
  onContextMenu: (fileId: string, x: number, y: number) => void;
  /**
   * 拖拽起始：写 `application/x-hp-files` 载荷（与媒体预览同一套协议，
   * tag 表与相册面板因此**零改动**即可接收程序行）。
   */
  onDragStart: (fileId: string, e: DragEvent<HTMLDivElement>) => void;
  /** 方向键在网格里移动焦点（roving tabindex 最小版）。 */
  onKeyNav: (fileId: string, key: ProgramFocusKey) => void;
}

/**
 * 磁贴上要画的标记点（顺序即绘制顺序）。
 *
 * **只画 `game` / `tool`**：`program` 是"这是一个程序"的身份标记，而本面板里
 * **每个**条目都是程序——把它也画出来等于每个格子都有点，没有信息量。
 * 这与 `program ⊃ {game, tool}` 的树形分组同一条理由（细分才有区分作用）。
 */
const CELL_MARK_DOTS = ["game", "tool"] as const;

export const ProgramCell = memo(function ProgramCell({
  repoId,
  fileId,
  name,
  version,
  iconSize,
  showName,
  iconStatus,
  marks,
  running,
  launchCount,
  totalRunSeconds,
  selected,
  refreshSeed,
  onSelect,
  onOpen,
  onContextMenu,
  onDragStart,
  onKeyNav,
}: ProgramCellProps): JSX.Element {
  const { t } = useApp();
  const stats = cellStatsText(totalRunSeconds, launchCount);
  const iconDrawSize = Math.max(32, iconSize - 16);
  return (
    <div
      className={`pp-cell${selected ? " selected" : ""}${running ? " running" : ""}`}
      style={{ width: iconSize }}
      // `data-program-id` 是方向键导航定位下一格的锚（`querySelector` 用）。
      data-program-id={fileId}
      // 单元格整体可聚焦：键盘（Enter 打开 / 空格选中 / 方向键移动）与鼠标走同一条路径。
      tabIndex={0}
      role="button"
      aria-label={name}
      aria-pressed={selected}
      // 可拖拽：拖到 tag 表 = 打标，拖到相册 = 加成员（载荷协议见 `programDrag.ts`）。
      // 与媒体预览的单元同款：图标本身 `draggable={false}`（`ProgramIcon` 里），
      // 否则拖的是图片而不是格子。
      draggable
      onClick={(e) => onSelect(fileId, { ctrl: e.ctrlKey, shift: e.shiftKey })}
      onDoubleClick={() => onOpen(fileId)}
      onDragStart={(e) => onDragStart(fileId, e)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onOpen(fileId);
        } else if (e.key === " ") {
          e.preventDefault();
          onSelect(fileId, { ctrl: true, shift: false });
        } else if (
          e.key === "ArrowLeft" ||
          e.key === "ArrowRight" ||
          e.key === "ArrowUp" ||
          e.key === "ArrowDown" ||
          e.key === "Home" ||
          e.key === "End"
        ) {
          e.preventDefault();
          onKeyNav(fileId, e.key);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu(fileId, e.clientX, e.clientY);
      }}
    >
      <ProgramIcon
        repoId={repoId}
        fileId={fileId}
        name={name}
        size={iconDrawSize}
        showName={false}
        status={iconStatus}
        refreshToken={refreshSeed}
      />
      {showName && (
        <span className="pp-cell-name" title={name}>
          {name}
        </span>
      )}
      {/* 版本是"有就显示、没有就**不显示这一行**"——磁贴里的版本是辅助信息，
          与程序档案里"缺值渲染 `—`"不同：档案是资料卡（缺值必须占位），
          磁贴是网格（缺值占位只会把格子撑高、让网格失去对齐）。 */}
      {version !== null && version.trim().length > 0 && (
        <span className="pp-cell-version">{version}</span>
      )}
      {/* 标记点 + 运行中指示：一行小点，位置固定（不因缺项改变格子的高度）。 */}
      {(running || CELL_MARK_DOTS.some((m) => marks.includes(m))) && (
        <span className="pp-cell-badges">
          {running && (
            <span className="pp-cell-running" title={t("program.profile.running")} />
          )}
          {CELL_MARK_DOTS.filter((m) => marks.includes(m)).map((mark) => (
            <span
              key={mark}
              className={`pp-cell-mark pp-cell-mark-${mark}`}
              title={t(`program.filter.${mark}`)}
            />
          ))}
        </span>
      )}
      {/* 统计小字：只在**真的启动过**时出现（否则每格挂一行「—」会把网格撑高）。 */}
      {launchCount > 0 && <span className="pp-cell-stats">{stats}</span>}
    </div>
  );
});

/** 磁贴尾部的统计小字（列表视图用；网格视图不显示，见 `ProgramPreviewPanel`）。 */
export function cellStatsText(totalRunSeconds: number, launchCount: number): string {
  if (launchCount <= 0) return orPlaceholder(null);
  return `${launchCount} 次 · ${formatRunDuration(totalRunSeconds)}`;
}
