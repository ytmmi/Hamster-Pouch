/**
 * 源面板右键菜单的**程序档**（D264 / 用户口径：「登记为程序后，"源"右键菜单增加
 * "扫描媒体"，"扫描文档"，"扫描全量"）。
 *
 * ## 三档菜单（D264）
 *
 * | 目标 | 菜单 |
 * | --- | --- |
 * | **源根** | 与今天逐字相同（扫描 / 全量扫描 / 复制为相册 / 创建为同步相册 / 添加标记 / 重命名 / 重新定位 / 取消排除 / 卸载） |
 * | **普通目录** | 与今天逐字相同，**外加**「登记为程序」 |
 * | **程序目录** | **另一套**：「扫描媒体 / 扫描文档 / 扫描全量 / 取消登记」——**没有**「排除」 |
 *
 * ## 为什么判据放在**后端**给的 `is_program` 上
 *
 * 目录树里**本来就有**程序目录（它是一条 `files` 行，`media_type = 'program'`），
 * 但树节点**不带任何标记**，前端因此分不出"这是程序"与"这是普通目录"。
 * 后端在 `source.tree` 里补了 `is_program`（判据：`program_root_entries` 与相对路径
 * 的**前缀比对**，与扫描器的剪枝判据逐字一致）。
 *
 * 前端**不再自己猜**（例如"名字里有没有 exe"）——那种启发式一旦与后端的登记状态
 * 分叉，界面就会给一个"其实没登记"的目录显示程序菜单；反过来，用户登记了但
 * 启发式没认出来，菜单又少一半。**登记状态是库里的事实**，前端只读。
 *
 * ## 本文件是**纯逻辑**（零依赖）
 *
 * 菜单的**形状**在这里（[`sourceMenuKind`] / [`programMenuItems`]），
 * 渲染在 `sourceMenu.tsx`，动作在 `SourcePanel.tsx`。三处分开的原因：
 * 分档判据是**能被人眼验证错**的东西，它必须能被门禁**直接驱动**——
 * 而门禁 import 不了带 JSX 的文件。
 */

import type { TranslationKey } from "../i18n";

/** 内容范围（`programs.scan_scope` 的三个可扫描取值）。 */
export type ProgramScanScope = "media" | "document" | "all";

/** 右键目标的**档位**。 */
export type SourceMenuKind =
  /** 源根：菜单与今天逐字相同。 */
  | "sourceRoot"
  /** 普通目录：菜单与今天逐字相同，外加「登记为程序」。 */
  | "ordinaryDir"
  /** 程序目录：另一套菜单（按需扫描 + 取消登记）。 */
  | "programDir";

/**
 * 按目标算出**档位**。
 *
 * 判据只有一条：**目标是不是已登记的程序目录**（后端给的 `is_program`）。
 * 源根恒为 `sourceRoot`——源根是源本身，不是某个程序。
 */
export function sourceMenuKind(input: {
  /** 相对路径；`null` = 源根。 */
  relativePath: string | null;
  /** 后端给的"这是程序目录"标记。 */
  isProgram: boolean;
}): SourceMenuKind {
  if (input.relativePath === null) {
    return "sourceRoot";
  }
  return input.isProgram ? "programDir" : "ordinaryDir";
}

/** 一条菜单项的形状（键 = i18n 键，参数 = 插值参数）。 */
export interface SourceMenuItem {
  key: TranslationKey;
  params?: Record<string, string | number>;
  /**
   * 是不是**危险动作**（用危险色渲染）。
   *
   * 「取消登记」是：它会删掉索引行（虽然**不碰磁盘**），用户需要一眼看出它与
   * 「登记为程序」不是一对无害的对称操作。
   */
  danger?: boolean;
}

/**
 * 按档位给出**程序那一组**菜单项。
 *
 * 只返回"程序专属"的那几项——与档位无关的公共项（复制为相册 / 添加标记 …）
 * 由面板自己渲染，因此本函数不必知道它们。
 *
 * - `ordinaryDir` → 「登记为程序」；
 * - `programDir` → 「扫描媒体」/「扫描文档」/「扫描全量」/「取消登记」。
 */
export function programMenuItems(kind: SourceMenuKind): SourceMenuItem[] {
  if (kind === "ordinaryDir") {
    return [{ key: "source.registerProgram" }];
  }
  if (kind === "programDir") {
    return [
      { key: "source.scanMedia" },
      { key: "source.scanDocument" },
      { key: "source.scanAll" },
      { key: "source.unregisterProgram", danger: true },
    ];
  }
  // 源根：**没有**程序专属项（源根不是程序目录，也不是"待登记的目录"）。
  return [];
}

/** 三条按需扫描菜单项各自对应的**内容范围**。 */
export const SCAN_SCOPE_BY_MENU_KEY: Partial<Record<TranslationKey, ProgramScanScope>> = {
  "source.scanMedia": "media",
  "source.scanDocument": "document",
  "source.scanAll": "all",
};
