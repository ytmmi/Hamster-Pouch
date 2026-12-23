import type { JSX } from "react";
import type { Translate } from "../../i18n";
import { needsRelocateHint } from "../../core/sourceHealthStore";
import { ContextMenu } from "../../menu/ContextMenu";
import type { PanelMarksState } from "../../shared/panelMarks";
import type { SourceTreeNode } from "../../shared/types";
import { MarkMenuTree, ObjectMarkMenuTree } from "../markMenu";
import type { ProgramScanScope, SourceMenuKind } from "../sourceMenu";
import { ProgramMenuItems } from "../sourceMenuItems";
import type { SourceContextMenuState } from "./sourceHelpers";

export interface SourceContextMenuProps {
  menu: SourceContextMenuState;
  nodes: SourceTreeNode[];
  taskActive: boolean;
  menuKind: SourceMenuKind;
  openMarkSub: boolean;
  marks: PanelMarksState;
  inheritedMarks: readonly string[];
  programOwnMarks?: readonly string[];
  onToggleProgramMark: (fileId: string, token: string, nextOn: boolean) => void;
  onToggleMarkSub: () => void;
  markTargetKey: (sourceId: string, relativePath: string | null) => string;
  onPersistMarks: (next: PanelMarksState) => void;
  hasExclusions: (sourceId: string) => boolean;
  onClose: () => void;
  onScan: (sourceId: string, full: boolean) => void;
  onCreateSnapshotAlbum: (sourceId: string, relativePath: string | null, name: string) => void;
  onCreateSyncAlbum: (sourceId: string, relativePath: string | null, name: string) => void;
  onBeginRename: (node: SourceTreeNode) => void;
  onRelocate: (sourceId: string, name: string) => void;
  onOpenUnexclude: (sourceId: string) => void;
  onUnmount: (sourceId: string) => void;
  onRegisterProgram: (sourceId: string, relativePath: string, name: string) => void;
  onUnregisterProgram: (fileId: string, name: string, ignore: boolean) => void;
  onPromoteParentProgram: (fileId: string) => void;
  onScanProgram: (sourceId: string, relativePath: string, name: string, scope: ProgramScanScope) => void;
  onExcludeDir: (sourceId: string, relativePath: string, name: string) => void;
  t: Translate;
}

export function SourceContextMenu({
  menu,
  nodes,
  taskActive,
  menuKind,
  openMarkSub,
  marks,
  inheritedMarks,
  programOwnMarks,
  onToggleProgramMark,
  onToggleMarkSub,
  markTargetKey,
  onPersistMarks,
  hasExclusions,
  onClose,
  onScan,
  onCreateSnapshotAlbum,
  onCreateSyncAlbum,
  onBeginRename,
  onRelocate,
  onOpenUnexclude,
  onUnmount,
  onRegisterProgram,
  onUnregisterProgram,
  onPromoteParentProgram,
  onScanProgram,
  onExcludeDir,
  t,
}: SourceContextMenuProps): JSX.Element {
  return (
    <ContextMenu x={menu.x} y={menu.y}>
      <button
        className="menu-item"
        disabled={taskActive}
        onClick={() => {
          onScan(menu.sourceId, false);
          onClose();
        }}
      >
        {t("common.scan")}
      </button>
      <button
        className="menu-item"
        disabled={taskActive}
        onClick={() => {
          onScan(menu.sourceId, true);
          onClose();
        }}
      >
        {t("common.fullScan")}
      </button>
      <div className="menu-sep" />
      <button
        className="menu-item"
        onClick={() => {
          onCreateSnapshotAlbum(menu.sourceId, menu.relativePath, menu.name);
          onClose();
        }}
      >
        {t("source.copyAsAlbum")}
      </button>
      <button
        className="menu-item"
        onClick={() => {
          onCreateSyncAlbum(menu.sourceId, menu.relativePath, menu.name);
          onClose();
        }}
      >
        {t("source.createSyncAlbum")}
      </button>

      {/* 添加标记：子菜单（树状系统标记 + 本面板自定义标记，默认全折叠，D134） */}
      <div className="menu-sep" />
      <button className="menu-item has-sub" onClick={onToggleMarkSub}>
        {t("mark.add")} <span className="sub-arrow">{openMarkSub ? "▾" : "▸"}</span>
      </button>
      {openMarkSub && (
        <div className="menu-sub">
          {menu.isProgram && menu.programFileId !== null ? (
            <ObjectMarkMenuTree
              ownMarks={programOwnMarks ?? []}
              inheritedMarks={inheritedMarks}
              marks={marks}
              onPersistMarks={onPersistMarks}
              onToggleObjectMark={(token, nextOn) =>
                onToggleProgramMark(menu.programFileId!, token, nextOn)
              }
              onClose={onClose}
            />
          ) : (
            <MarkMenuTree
              scope="sources"
              targetKey={markTargetKey(menu.sourceId, menu.relativePath)}
              inheritedMarks={inheritedMarks}
              marks={marks}
              onPersist={onPersistMarks}
              onClose={onClose}
            />
          )}
        </div>
      )}
      {menu.relativePath === null ? (
        <>
          <div className="menu-sep" />
          {/* 别名只能在添加之后修改 */}
          <button
            className="menu-item"
            onClick={() => {
              const node = nodes.find((n) => n.source_id === menu.sourceId);
              if (node) {
                onBeginRename(node);
              } else {
                onClose();
              }
            }}
          >
            {t("common.rename")}
          </button>
          {/* 重新定位：只在路径已失效时出现（健康源没有这个需求） */}
          {needsRelocateHint(menu.sourceId) && (
            <>
              <div className="menu-sep" />
              <button
                className="menu-item"
                onClick={() => {
                  const node = nodes.find((n) => n.source_id === menu.sourceId);
                  onClose();
                  if (node) {
                    onRelocate(menu.sourceId, node.name);
                  }
                }}
              >
                {t("source.relocate")}
              </button>
            </>
          )}
          {/* 只有该源确有被排除的子文件夹时才出现（用户口径：没有就不显示） */}
          {hasExclusions(menu.sourceId) && (
            <>
              <div className="menu-sep" />
              <button
                className="menu-item"
                onClick={() => {
                  onOpenUnexclude(menu.sourceId);
                  onClose();
                }}
              >
                {t("source.unexclude")}
              </button>
            </>
          )}
          <div className="menu-sep" />
          <button
            className="menu-item danger"
            onClick={() => {
              onUnmount(menu.sourceId);
              onClose();
            }}
          >
            {t("common.unmount")}
          </button>
        </>
      ) : (
        <>
          <div className="menu-sep" />
          {/* 程序档（D264）：程序目录给「扫描媒体 / 扫描文档 / 扫描全量 /
              取消登记」，普通目录给「登记为程序」。
              **「排除」只在普通目录上出现**——把程序目录藏起来会让
              「取消登记」再也点不到（那个入口就在这个菜单里）。 */}
          <ProgramMenuItems
            kind={menuKind}
            t={t}
            actions={{
              onRegister: () => {
                const relativePath = menu.relativePath;
                if (relativePath === null) {
                  onClose();
                  return;
                }
                const name = menu.name;
                onClose();
                onRegisterProgram(menu.sourceId, relativePath, name);
              },
              onUnregister: () => {
                const fileId = menu.programFileId;
                if (fileId === null) {
                  onClose();
                  return;
                }
                const name = menu.name;
                onClose();
                onUnregisterProgram(fileId, name, false);
              },
              onUnregisterIgnore: () => {
                const fileId = menu.programFileId;
                if (fileId === null) {
                  onClose();
                  return;
                }
                const name = menu.name;
                onClose();
                onUnregisterProgram(fileId, name, true);
              },
              onPromoteParent:
                menu.relativePath !== null && menu.relativePath.includes("/")
                  ? () => {
                      const fileId = menu.programFileId;
                      onClose();
                      if (fileId !== null) onPromoteParentProgram(fileId);
                    }
                  : undefined,
              onScan: (scope) => {
                const relativePath = menu.relativePath;
                if (relativePath === null) {
                  onClose();
                  return;
                }
                const name = menu.name;
                onClose();
                onScanProgram(menu.sourceId, relativePath, name, scope);
              },
              // 长任务在跑时置灰（与「扫描 / 全量扫描」同款口径）。
              disabled: taskActive,
            }}
          />
          {!menu.isProgram && (
            <>
              {/* 子文件夹的「排除」＝软化版的卸载：隐藏而不删数据，随时可还原（D149） */}
              <button
                className="menu-item"
                onClick={() => {
                  const relativePath = menu.relativePath;
                  if (relativePath === null) {
                    onClose();
                    return;
                  }
                  const name = menu.name;
                  onClose();
                  onExcludeDir(menu.sourceId, relativePath, name);
                }}
              >
                {t("source.exclude")}
              </button>
            </>
          )}
        </>
      )}
    </ContextMenu>
  );
}
