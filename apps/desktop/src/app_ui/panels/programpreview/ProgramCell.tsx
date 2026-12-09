/**
 * 程序预览的**磁贴单元**（D262 / 规划 §7.3）。
 *
 * `memo` + 恒定引用回调：一页几十个格子，父面板每次重渲染（滚动、选中变化）都重建
 * 内联箭头函数会让 `memo` 完全失效。回调由 `ProgramPreviewPanel` 用
 * `useStableCallback` 包好后传进来。
 */

import { memo, type DragEvent, type JSX } from "react";

import { ProgramIcon } from "./ProgramIcon";
import { formatRunDuration, orPlaceholder } from "./programView";

/** 单元格渲染所需的字段（`ProgramItem` 的子集 + 两条视图开关）。 */
export interface ProgramCellProps {
  repoId: string;
  fileId: string;
  name: string;
  version: string | null;
  iconSize: number;
  showName: boolean;
  iconStatus: number;
  selected: boolean;
  refreshToken: number;
  onSelect: (fileId: string, event: { ctrlKey: boolean; shiftKey: boolean }) => void;
  onOpen: (fileId: string) => void;
  onContextMenu: (fileId: string, x: number, y: number) => void;
  /**
   * 拖拽起始：写 `application/x-hp-files` 载荷（与媒体预览同一套协议，
   * tag 表与相册面板因此**零改动**即可接收程序行）。
   */
  onDragStart: (fileId: string, e: DragEvent<HTMLDivElement>) => void;
}

export const ProgramCell = memo(function ProgramCell({
  repoId,
  fileId,
  name,
  version,
  iconSize,
  showName,
  iconStatus,
  selected,
  refreshToken,
  onSelect,
  onOpen,
  onContextMenu,
  onDragStart,
}: ProgramCellProps): JSX.Element {
  return (
    <div
      className={`pp-cell${selected ? " selected" : ""}`}
      style={{ width: iconSize }}
      // 单元格整体可聚焦：键盘（Enter 打开 / 空格选中）与鼠标走同一条路径。
      tabIndex={0}
      role="button"
      aria-label={name}
      aria-pressed={selected}
      // 可拖拽：拖到 tag 表 = 打标，拖到相册 = 加成员（载荷协议见 `programDrag.ts`）。
      // 与媒体预览的单元同款：图标本身 `draggable={false}`（`ProgramIcon` 里），
      // 否则拖的是图片而不是格子。
      draggable
      onClick={(e) => onSelect(fileId, { ctrlKey: e.ctrlKey, shiftKey: e.shiftKey })}
      onDoubleClick={() => onOpen(fileId)}
      onDragStart={(e) => onDragStart(fileId, e)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onOpen(fileId);
        } else if (e.key === " ") {
          e.preventDefault();
          onSelect(fileId, { ctrlKey: true, shiftKey: false });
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
        size={iconSize}
        showName={false}
        status={iconStatus}
        refreshToken={refreshToken}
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
    </div>
  );
});

/** 磁贴尾部的统计小字（列表视图用；网格视图不显示，见 `ProgramPreviewPanel`）。 */
export function cellStatsText(totalRunSeconds: number, launchCount: number): string {
  if (launchCount <= 0) return orPlaceholder(null);
  return `${launchCount} 次 · ${formatRunDuration(totalRunSeconds)}`;
}
