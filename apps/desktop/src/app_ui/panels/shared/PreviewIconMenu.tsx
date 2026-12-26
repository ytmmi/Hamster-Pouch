/**
 * 四大预览面板（媒体 / 图书 / 漫画 / 程序）共用的「图标 + 二级菜单」工具条原语。
 *
 * - 顶部栏保持单行紧凑布局：左侧搜索框与计数，右侧 28×28 纯图标按钮组；
 * - 弹层复用 `ContextMenu`（portal 到 `document.body`，自动视口贴边与溢出滚动）
 *   与 `useDismissableLayer`（点击外部 / Esc 收起）。
 */

import { useEffect, useRef, useState, type CSSProperties, type JSX, type ReactNode } from "react";

import { ContextMenu } from "../../menu/ContextMenu";
import { useDismissableLayer } from "../../menu/useDismissableLayer";
import { SearchIcon } from "./icons";

/** 统一单行紧凑工具条壳。 */
export function PreviewToolbar({
  left,
  right,
  className,
}: {
  left: ReactNode;
  right: ReactNode;
  className?: string;
}): JSX.Element {
  return (
    <div className={`pv-toolbar${className ? ` ${className}` : ""}`}>
      <div className="pv-toolbar-left">{left}</div>
      <div className="pv-toolbar-right">{right}</div>
    </div>
  );
}

/** 统一紧凑搜索框（带搜索图标与一键清除）。 */
export function PreviewSearchInput({
  value,
  placeholder,
  clearLabel,
  onChange,
}: {
  value: string;
  placeholder: string;
  clearLabel: string;
  onChange: (next: string) => void;
}): JSX.Element {
  return (
    <div className="pv-search-wrap">
      <span className="pv-search-icon" aria-hidden="true">
        <SearchIcon size={13} />
      </span>
      <input
        type="search"
        className="pv-search-input"
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
      {value.length > 0 && (
        <button
          type="button"
          className="pv-search-clear"
          aria-label={clearLabel}
          title={clearLabel}
          onClick={() => onChange("")}
        >
          ×
        </button>
      )}
    </div>
  );
}

/** 纯图标触发按钮 + portal 二级菜单。 */
export function PreviewIconMenuButton({
  icon,
  title,
  active = false,
  disabled = false,
  minWidth = 220,
  children,
}: {
  icon: ReactNode;
  title: string;
  active?: boolean;
  disabled?: boolean;
  minWidth?: number;
  children: (close: () => void) => ReactNode;
}): JSX.Element {
  const btnRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);

  useDismissableLayer({
    active: anchor !== null,
    triggerRef: btnRef,
    onDismiss: () => setAnchor(null),
  });

  const close = () => setAnchor(null);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`pv-icon-btn${active ? " is-active" : ""}${anchor ? " is-open" : ""}`}
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={anchor ? "true" : "false"}
        disabled={disabled}
        onClick={() => {
          const rect = btnRef.current?.getBoundingClientRect();
          if (!rect) return;
          setAnchor((prev) => (prev ? null : { x: rect.left, y: rect.bottom + 4 }));
        }}
      >
        {icon}
        {active && <span className="pv-active-dot" aria-hidden="true" />}
      </button>
      {anchor && (
        <ContextMenu x={anchor.x} y={anchor.y}>
          <div className="pv-menu-panel" style={{ minWidth }}>
            {children(close)}
          </div>
        </ContextMenu>
      )}
    </>
  );
}

/** 二级菜单内的分节标题。 */
export function PreviewMenuSection({
  title,
  ruleBefore = false,
  children,
}: {
  title: string;
  ruleBefore?: boolean;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="pv-menu-section">
      {ruleBefore && <div className="menu-sep" />}
      <div className="pv-menu-section-title">{title}</div>
      {children}
    </div>
  );
}

/** 二级菜单内的单选行。 */
export function PreviewMenuRadioItem({
  label,
  selected,
  onSelect,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      className={`menu-item pv-menu-radio${selected ? " first" : ""}`}
      aria-checked={selected}
      onClick={onSelect}
    >
      <span className="pv-radio-mark" aria-hidden="true">
        {selected ? "●" : ""}
      </span>
      <span>{label}</span>
    </button>
  );
}

/** 二级菜单内的原生复选框行（可选计数徽标）。 */
export function PreviewMenuCheckItem({
  label,
  checked,
  count,
  onToggle,
}: {
  label: string;
  checked: boolean;
  count?: number;
  onToggle: () => void;
}): JSX.Element {
  return (
    <label className="mp-ext-row" title={label}>
      <input type="checkbox" checked={checked} onChange={onToggle} />
      <span className="mp-ext-name">{label}</span>
      {count !== undefined && <span className="mp-ext-count">{count}</span>}
    </label>
  );
}

/** 二级菜单内的滑条控件（尺寸 / 缩放）。 */
export function PreviewMenuSlider({
  label,
  value,
  min,
  max,
  step,
  disabled = false,
  disabledHint,
  unit = "px",
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  disabled?: boolean;
  disabledHint?: string;
  unit?: string;
  onChange: (next: number) => void;
}): JSX.Element {
  const [draft, setDraft] = useState(value);
  const rafRef = useRef<number | null>(null);
  const pendingRef = useRef<number | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    setDraft(value);
  }, [value]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  const handleChange = (next: number) => {
    setDraft(next);
    pendingRef.current = next;
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      const committed = pendingRef.current;
      pendingRef.current = null;
      if (committed !== null) {
        onChangeRef.current(committed);
      }
    });
  };

  const pct = max > min ? `${((draft - min) / (max - min)) * 100}%` : "0%";
  return (
    <div className={`pv-menu-slider${disabled ? " is-disabled" : ""}`} title={disabled ? disabledHint : undefined}>
      <div className="pv-menu-slider-head">
        <span>{label}</span>
        <span className="pv-menu-slider-val">
          {draft}
          {unit}
        </span>
      </div>
      <input
        type="range"
        className="mp-size-range"
        min={min}
        max={max}
        step={step}
        value={draft}
        disabled={disabled}
        style={{ "--range-pct": pct } as CSSProperties}
        aria-label={label}
        onChange={(e) => handleChange(Number(e.target.value))}
      />
    </div>
  );
}
