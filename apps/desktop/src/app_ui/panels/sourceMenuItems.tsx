/**
 * 源面板右键菜单里**程序那一组**的渲染（D264）。
 *
 * 形状由 `sourceMenu.ts`（**纯逻辑**，门禁可直接驱动）给出；
 * 动作由调用方（`SourcePanel.tsx`）通过 {@link ProgramMenuActions} 交进来——
 * 那里已经有 `api` / `status` / `askConfirm` 的接线，重复一份只会让两条路径漂移。
 *
 * ## 为什么「排除」在程序目录上**不出现**
 *
 * 「排除」是**软隐藏**（D149）：目录连同后代从目录树与媒体库视图里消失，索引一行不删。
 * 对一个程序目录来说，这等于"把程序藏起来"——而程序的语义是"用户明确登记过、
 * 想让它出现在程序预览里"。藏掉它会让「取消登记」再也点不到（那个入口就在这个菜单里），
 * 于是用户登记完一个程序、点一下排除，就再也找不回它。
 *
 * ⇒ 程序目录的菜单**不含**「排除」；要隐藏程序，用「取消登记」。
 */

import type { JSX } from "react";

import type { Translate, TranslationKey } from "../i18n";
import {
  programMenuItems,
  SCAN_SCOPE_BY_MENU_KEY,
  type ProgramScanScope,
  type SourceMenuItem,
  type SourceMenuKind,
} from "./sourceMenu";

export type { ProgramScanScope, SourceMenuItem, SourceMenuKind };

/** {@link ProgramMenuItems} 的动作回调（由调用方接线）。 */
export interface ProgramMenuActions {
  /** 「登记为程序」：把这个目录登记为程序（幂等）。 */
  onRegister: () => void;
  /** 「取消登记」：取消登记**拥有**这个目录的程序（删索引，不碰磁盘）。 */
  onUnregister: () => void;
  /** 「取消登记并忽略」：取消登记并加入忽略清单，防止下次扫描自动登记。 */
  onUnregisterIgnore?: () => void;
  /** 「上移一级作为程序根」：当程序目录存在上层目录时，将其提升为程序根。 */
  onPromoteParent?: () => void;
  /** 三条按需扫描：按内容范围扫这个程序目录的内部。 */
  onScan: (scope: ProgramScanScope) => void;
  /** 已有长任务在跑时把菜单项置灰（与扫描菜单同款口径）。 */
  disabled?: boolean;
}

/** {@link ProgramMenuItems} 的入参。 */
export interface ProgramMenuItemsProps {
  /** 右键目标的档位。 */
  kind: SourceMenuKind;
  /** 动作回调。 */
  actions: ProgramMenuActions;
  /** 翻译函数（菜单文案一律走 i18n，D27）。 */
  t: Translate;
}

/**
 * 渲染**程序那一组**菜单项（按档位分档）。
 *
 * 组件本身很薄——分档逻辑在 [`programMenuItems`]（纯函数），这里只负责把它列出来。
 */
export function ProgramMenuItems({
  kind,
  actions,
  t,
}: ProgramMenuItemsProps): JSX.Element | null {
  const items = programMenuItems(kind);
  if (items.length === 0) {
    return null;
  }
  return (
    <>
      {items.map((item) => {
        const scope = SCAN_SCOPE_BY_MENU_KEY[item.key];
        return (
          <button
            key={item.key}
            className={`menu-item${item.danger ? " danger" : ""}`}
            disabled={actions.disabled}
            onClick={() => {
              if (scope) {
                actions.onScan(scope);
              } else if (item.key === "source.registerProgram") {
                actions.onRegister();
              } else if (item.key === "source.unregisterProgram") {
                actions.onUnregister();
              }
            }}
          >
            {t(item.key, item.params)}
          </button>
        );
      })}
      {kind === "programDir" && actions.onPromoteParent && (
        <button
          className="menu-item"
          disabled={actions.disabled}
          onClick={actions.onPromoteParent}
        >
          {t("program.menu.promoteParent")}
        </button>
      )}
      {kind === "programDir" && actions.onUnregisterIgnore && (
        <button
          className="menu-item danger"
          disabled={actions.disabled}
          onClick={actions.onUnregisterIgnore}
        >
          {t("program.menu.unregisterIgnore")}
        </button>
      )}
    </>
  );
}
