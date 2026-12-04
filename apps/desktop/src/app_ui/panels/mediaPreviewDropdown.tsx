/**
 * 媒体预览面板：**工具条下拉**（右上角的「视图」/「排序」）。
 *
 * 从 `MediaPreviewPanel.tsx` 拆出来的（单文件 1200 行硬上限，`pnpm check:line-count`）。
 *
 * 收起由 `menu/useDismissableLayer` 统一负责（用户 2026-12-04 口径「指针下一步操作不在此
 * 窗口上，二级窗口就消除」），本文件不再自挂 `document` 监听。
 *
 * 弹出层复用 `ContextMenu`（**portal 到 `document.body`**）：面板内自行绝对定位会被
 * dockview 动画期的 `transform` 俘获、再被 `.dv-groupview { overflow: hidden }` 裁掉
 * ——这是本项目已经踩过并登记过的缺陷（见 `ContextMenu.tsx` 头部注释与
 * `tools/check-panels.mjs` 的守护断言），所以这里不再引入第二种做法。
 */

import { useRef, useState, type JSX } from "react";

import { ContextMenu } from "../menu/ContextMenu";
import { useDismissableLayer } from "../menu/useDismissableLayer";
import type { Translate, TranslationKey } from "../i18n";

/**
 * 下拉里的一项。
 *
 * - `ruleBefore`：该项**之前**画一条横线（把下拉分成两组——排序键 / 正序倒序）；
 * - `selected`：当前生效的项（以 `●` 标出）。排序下拉里**两项同时**为真
 *   （一个排序键 + 一个方向），因为它们是两个独立的取值。
 */
export interface DropdownOption {
  value: string;
  label: string;
  ruleBefore?: boolean;
  selected?: boolean;
}

/** 工具条下拉（按钮 + portal 弹出层）。 */
export function ToolbarDropdown({
  labelKey,
  currentLabel,
  options,
  disabled,
  disabledHint,
  t,
  onSelect,
}: {
  labelKey: TranslationKey;
  /** 按钮上显示的**当前取值**（视图名 / 排序键·方向）。 */
  currentLabel: string;
  options: DropdownOption[];
  disabled?: boolean;
  disabledHint?: string;
  t: Translate;
  onSelect: (value: string) => void;
}): JSX.Element {
  const btnRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);

  /**
   * 收起条件交给 `menu/useDismissableLayer`（**唯一实现**，判据在 `menu/dismissLayer.ts`）：
   *
   * - 点在**本下拉的弹出层**里不收——它是 `ContextMenu` portal 到 `document.body` 的，
   *   DOM 上**不在按钮里**；只排除按钮的话，按在选项上的那次按下会先把下拉关掉并卸载弹出层，
   *   选项的 `click` 根本不会发生（缺陷 0015："下拉能开、选了什么都没反应"）；
   * - 点在**按钮**里也不在这里收——再点一次是"开合"，由按钮自己的 `onClick` 负责；
   * - 其余任何地方按下（左键或右键、别的面板、别的二级窗口之外）都收起。
   */
  useDismissableLayer({
    active: anchor !== null,
    triggerRef: btnRef,
    // Esc 也由它管——这里曾是"三行 Esc 监听"，重构时被删掉、真机走查才发现
    // 「视图」下拉按 Esc 没反应；收进唯一实现后不会再各写一份。
    onDismiss: () => setAnchor(null),
  });

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="mp-dd"
        disabled={disabled}
        title={disabled ? disabledHint : t(labelKey)}
        aria-haspopup="menu"
        aria-expanded={anchor ? "true" : "false"}
        onClick={() => {
          const rect = btnRef.current?.getBoundingClientRect();
          if (!rect) return;
          // 锚在按钮**左下角**：弹层左边缘与按钮左边缘平齐（用户口径 2026-11-24
          //「媒体预览的其他选择窗也改为左边缘和其所属的左边缘平齐」）。
          // 右键对齐的观感是"从右边滑出来的下拉"，而按钮在工具条里并非贴着右边界；
          // 左对齐才符合"点这里就在这下面展开"。右越界时 `ContextMenu` 仍会翻到左侧兜底。
          setAnchor((prev) => (prev ? null : { x: rect.left, y: rect.bottom + 2 }));
        }}
      >
        <span className="mp-dd-label">{t(labelKey)}</span>
        <span className="mp-dd-value">{currentLabel}</span>
        <span className="mp-dd-caret">▾</span>
      </button>
      {anchor && (
        <ContextMenu x={anchor.x} y={anchor.y}>
          {options.map((option) => (
            <div key={option.value}>
              {option.ruleBefore && <div className="menu-sep" />}
              <button
                type="button"
                className={`menu-item ${option.selected ? "first" : ""}`}
                onClick={() => {
                  setAnchor(null);
                  onSelect(option.value);
                }}
              >
                {option.selected ? "● " : "　"}
                {option.label}
              </button>
            </div>
          ))}
        </ContextMenu>
      )}
    </>
  );
}