/**
 * 源 / 相册（集合）与媒体预览 / 图书预览 / 程序预览 / 程序档案（对象）共用的
 * **统一「添加标记」菜单树组件**（D134 / D139 / D229 / 仓库级共享自定义标记 v3）。
 *
 * 导出两个组件（共享同一份自定义标记区与系统标记树骨架）：
 * - {@link MarkMenuTree}：对象集合模式（相册 / 源 / 普通子目录），读写 `panelMarks.<repoId>`；
 * - {@link ObjectMarkMenuTree}：对象模式（文件 / 已登记程序），自身标记读写 `file_marks`。
 *
 * ## 统一语义（用户确认 A1–A6）
 * - 系统标记树权威来自 `@hamster-pouch/config` 的 `BLUEPRINT_MARK_TREE`，默认全折叠、树区限高；
 * - 自定义标记（`custom:<名称>`）为**仓库级共享**：在任意集合或对象上新建，仓库内全部面板可见；
 *   删除时级联清理 `albums`、`sources` 两个集合域及 `file_marks`（`file.purgeMark`）；
 * - 上级集合继承来的标记（`inheritedMarks`）：恒显示为**已勾选 + 锁定态（不可取消）**，
 *   点击不执行取消；D139 的 `autoMarks` 仍为可取消的灰黑色。
 */

import { useCallback, useMemo, useState, type JSX } from "react";

import { BLUEPRINT_MARK_TREE, isBuiltinMark } from "@hamster-pouch/config";

import { useApp } from "../core/AppContext";
import * as api from "../shared/api";
import { errorTextOf } from "../shared/api/response";
import { markLabel } from "./blueprintLabels";
import {
  addCustomMark,
  autoMarksForMediaType,
  customMarkName,
  customMarkToken,
  marksOf,
  removeCustomMark,
  setMark,
  toggleMarkFromMenu,
  type PanelMarkScope,
  type PanelMarksState,
} from "../shared/panelMarks";
import { ChevronIcon } from "./shared/icons";

/** {@link MarkMenuTree} 的入参（对象集合模式：相册 / 源 / 普通子目录）。 */
export interface MarkMenuTreeProps {
  /** 本面板 scope（`albums` / `sources`）：决定打标结果落在哪一份。 */
  scope: PanelMarkScope;
  /** 当前目标集合的 key（相册 = `albumId`；源 = `src:<id>` / `dir:<sourceId>/<相对路径>`）。 */
  targetKey: string;
  /** 当前目标上由系统自动同步打上的标记（相册按媒体属性同步；仅用于灰黑色配色，仍可取消）。 */
  autoMarks?: readonly string[];
  /** 当前集合从祖先集合继承来的标记（恒勾选且锁定不可取消）。 */
  inheritedMarks?: readonly string[];
  /** 当前仓库级集合标记状态（来自 `core/panelMarksStore` 的 `usePanelMarks`）。 */
  marks: PanelMarksState;
  /** 写回集合标记状态。 */
  onPersist: (next: PanelMarksState) => void;
  /** 关闭菜单（面板侧的 `setMenu(null)`）。 */
  onClose: () => void;
}

/** {@link ObjectMarkMenuTree} 的入参（对象模式：文件 / 已登记程序）。 */
export interface ObjectMarkMenuTreeProps {
  /** 当前对象（或多选全部共有）已自带的标记（来自 `file_marks`）。 */
  ownMarks: readonly string[];
  /** 多选时仅部分对象自带的标记（显示混合态 `−`）。 */
  partialMarks?: readonly string[];
  /** 当前链路中上级集合赋予的标记（恒勾选且锁定不可取消）。 */
  inheritedMarks?: readonly string[];
  /** 额外已注册的非内置标记（如插件登记标记）。 */
  extraMarks?: readonly string[];
  /** 仓库级自定义标记清单所在的 `panelMarks` 状态。 */
  marks: PanelMarksState;
  /** 写回 `panelMarks`（用于新建 / 删除仓库级自定义标记）。 */
  onPersistMarks: (next: PanelMarksState) => void;
  /** 切换当前对象（或多选对象）上的某个自身标记。 */
  onToggleObjectMark: (token: string, nextOn: boolean) => void | Promise<void>;
  /** 关闭菜单。 */
  onClose: () => void;
}

interface SharedMarkMenuBodyProps {
  current: readonly string[];
  partial?: readonly string[];
  autoMarks?: readonly string[];
  inheritedMarks?: readonly string[];
  extraMarks?: readonly string[];
  marks: PanelMarksState;
  onPersistMarks: (next: PanelMarksState) => void;
  onToggle: (token: string, nextOn: boolean) => void | Promise<void>;
  onAfterCustomAdded?: (token: string, nextState: PanelMarksState) => void | Promise<void>;
  onClose: () => void;
}

/** 内部共享渲染骨架：自定义标记区 + 系统标记树（默认全折叠）+ 扩展/幽灵项。 */
function SharedMarkMenuBody({
  current,
  partial = [],
  autoMarks = [],
  inheritedMarks = [],
  extraMarks = [],
  marks,
  onPersistMarks,
  onToggle,
  onAfterCustomAdded,
  onClose,
}: SharedMarkMenuBodyProps): JSX.Element {
  const app = useApp();
  const { t } = app;
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [creating, setCreating] = useState(false);
  const [customName, setCustomName] = useState("");

  const toggleBranch = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const autoSet = useMemo(() => new Set(autoMarks), [autoMarks]);
  const inheritedSet = useMemo(() => new Set(inheritedMarks), [inheritedMarks]);
  const currentSet = useMemo(() => new Set(current), [current]);
  const partialSet = useMemo(() => new Set(partial), [partial]);
  const customNames = marks.custom;

  const renderRow = (
    token: string,
    label: string,
    depth: number,
    branch: readonly string[] | null,
    onRemove?: () => void,
  ): JSX.Element => {
    const inherited = inheritedSet.has(token);
    const on = inherited || currentSet.has(token);
    const isPartial = !inherited && !on && partialSet.has(token);
    const auto = !inherited && on && autoSet.has(token);
    const hasBranch = branch !== null && branch.length > 0;
    const isOpen = hasBranch && expanded.has(token);
    const rowClass = `mark-menu-row${inherited ? " is-inherited" : auto ? " is-auto" : ""}`;
    const title = inherited ? t("mark.inherited") : auto ? t("mark.auto") : undefined;

    return (
      <div
        key={token}
        className={rowClass}
        style={{ paddingLeft: depth * 12 }}
      >
        <span
          className={`mark-menu-arrow${hasBranch ? "" : " is-empty"}${isOpen ? " on" : ""}`}
          onClick={(e) => {
            e.stopPropagation();
            if (hasBranch) toggleBranch(token);
          }}
        >
          {hasBranch ? <ChevronIcon /> : null}
        </span>
        <button
          type="button"
          className="menu-item mark-menu-item"
          aria-pressed={isPartial ? "mixed" : on}
          aria-disabled={inherited || undefined}
          title={title}
          onClick={() => {
            if (inherited) return;
            void onToggle(token, !on);
          }}
        >
          <span className="mark-menu-check">{on ? "✓" : isPartial ? "−" : "\u00a0"}</span>
          <span className="mark-menu-label">{label}</span>
          {inherited ? <span className="mark-menu-lock" aria-hidden="true">🔒</span> : null}
        </button>
        {onRemove ? (
          <button
            type="button"
            className="menu-item small"
            title={t("mark.menu.customRemove")}
            aria-label={t("mark.menu.customRemove")}
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
          >
            ✕
          </button>
        ) : null}
      </div>
    );
  };

  const renderTreeNodes = (nodes: typeof BLUEPRINT_MARK_TREE, depth: number): JSX.Element[] =>
    nodes.flatMap((node) => {
      const childIds = (node.children ?? []).map((c) => c.id);
      const rows = [renderRow(node.id, markLabel(node.id, t), depth, childIds)];
      if (expanded.has(node.id) && node.children && node.children.length > 0) {
        rows.push(...renderTreeNodes(node.children, depth + 1));
      }
      return rows;
    });

  const removeCustom = (name: string) => {
    if (!window.confirm(t("mark.menu.customRemoveConfirm", { name }))) return;
    const token = customMarkToken(name);
    onPersistMarks(removeCustomMark(marks, name));
    if (app.repoId) {
      void api
        .filePurgeMark(app.repoId, token)
        .then(() => {
          app.status(t("mark.menu.customRemoved", { name }), "ok");
          app.refresh();
        })
        .catch((err: unknown) => {
          app.status(t("mark.toggleFailed", { err: errorTextOf(t, err) }), "error");
        });
    } else {
      app.status(t("mark.menu.customRemoved", { name }), "ok");
    }
  };

  const commitCustom = () => {
    const added = addCustomMark(marks, customName);
    if (added === null) {
      app.status(t("mark.toggleFailed", { err: t("mark.menu.customPlaceholder") }), "error");
      return;
    }
    const token = customMarkToken(added.name);
    if (onAfterCustomAdded) {
      void onAfterCustomAdded(token, added.state);
    } else {
      onPersistMarks(added.state);
      void onToggle(token, true);
    }
    setCustomName("");
    setCreating(false);
    onClose();
  };

  const registeredExtras = useMemo(
    () => extraMarks.filter((token) => !isBuiltinMark(token) && customMarkName(token) === null),
    [extraMarks],
  );
  const extraSet = useMemo(() => new Set(registeredExtras), [registeredExtras]);

  // 已打上或继承、却既不是系统标记、也不在扩展/自定义清单里的 token：兜底展示。
  const orphan = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const token of [...current, ...partial, ...inheritedMarks]) {
      if (seen.has(token)) continue;
      seen.add(token);
      if (isBuiltinMark(token) || extraSet.has(token)) continue;
      const name = customMarkName(token);
      if (name !== null && customNames.includes(name)) continue;
      out.push(token);
    }
    return out;
  }, [current, partial, inheritedMarks, extraSet, customNames]);

  return (
    <>
      {creating ? (
        <div className="menu-item-row">
          <input
            className="menu-input"
            value={customName}
            autoFocus
            placeholder={t("mark.menu.customPlaceholder")}
            onChange={(e) => setCustomName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                commitCustom();
              } else if (e.key === "Escape") {
                setCreating(false);
                setCustomName("");
              }
            }}
          />
          <button type="button" className="menu-item small" onClick={commitCustom}>
            ✓
          </button>
          <button
            type="button"
            className="menu-item small"
            title={t("common.cancel")}
            onClick={() => {
              setCreating(false);
              setCustomName("");
            }}
          >
            ✕
          </button>
        </div>
      ) : (
        <button type="button" className="menu-item" onClick={() => setCreating(true)}>
          {t("mark.menu.customAdd")}
        </button>
      )}
      {customNames.map((name) =>
        renderRow(customMarkToken(name), name, 0, null, () => removeCustom(name)),
      )}

      <div className="menu-sep" />

      <div className="menu-label dim">{t("mark.menu.system")}</div>
      <div className="mark-menu-tree">{renderTreeNodes(BLUEPRINT_MARK_TREE, 0)}</div>

      {(registeredExtras.length > 0 || orphan.length > 0) && (
        <>
          <div className="menu-sep" />
          <div className="menu-label dim">{t("mark.menu.orphan")}</div>
          {registeredExtras.map((token) => renderRow(token, markLabel(token, t), 0, null))}
          {orphan.map((token) => renderRow(token, markLabel(token, t), 0, null))}
        </>
      )}
    </>
  );
}

/** 集合模式「添加标记」菜单（相册 / 源 / 普通子目录）。 */
export function MarkMenuTree({
  scope,
  targetKey,
  autoMarks = [],
  inheritedMarks = [],
  marks,
  onPersist,
  onClose,
}: MarkMenuTreeProps): JSX.Element {
  const current = marksOf(marks, scope, targetKey);
  return (
    <SharedMarkMenuBody
      current={current}
      autoMarks={autoMarks}
      inheritedMarks={inheritedMarks}
      marks={marks}
      onPersistMarks={onPersist}
      onToggle={(token, nextOn) => {
        onPersist(toggleMarkFromMenu(marks, scope, targetKey, token, nextOn));
      }}
      onAfterCustomAdded={(token, nextState) => {
        onPersist(setMark(nextState, scope, targetKey, token, true));
      }}
      onClose={onClose}
    />
  );
}

/** 对象模式「添加标记」菜单（媒体预览 / 图书预览 / 程序预览 / 程序档案 / 源内程序目录）。 */
export function ObjectMarkMenuTree({
  ownMarks,
  partialMarks = [],
  inheritedMarks = [],
  extraMarks = [],
  marks,
  onPersistMarks,
  onToggleObjectMark,
  onClose,
}: ObjectMarkMenuTreeProps): JSX.Element {
  return (
    <SharedMarkMenuBody
      current={ownMarks}
      partial={partialMarks}
      inheritedMarks={inheritedMarks}
      extraMarks={extraMarks}
      marks={marks}
      onPersistMarks={onPersistMarks}
      onToggle={onToggleObjectMark}
      onClose={onClose}
    />
  );
}

/** 相册媒体属性 → 自动同步标记列表（`multimedia→media`、其余同名；`unlimited`/空 → 空）。 */
export function autoMarksForAlbum(mediaType: string | null | undefined): readonly string[] {
  return autoMarksForMediaType(mediaType);
}

export { syncAlbumAutoMark } from "../shared/panelMarks";
