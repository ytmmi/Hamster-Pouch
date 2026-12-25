/**
 * Edge/Chrome 风格彩色折叠面板标签组胶囊（`DockviewReact.tabGroupChipComponent`）。
 *
 * - 左键点击胶囊主体：切换展开 / 折叠；
 * - 折叠态时显示组内面板计数、活跃面板指示点与小下拉箭头 `▾`，
 *   点击箭头可直接弹出组内面板清单并 1-click 切换（无需先展开撑爆标签栏）；
 * - 双击或右键胶囊：弹出 Edge 风格组编辑器（组名输入、8 色圆点色带、展开/折叠、
 *   组内面板直达、取消组合、危险色关闭整组）。
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type MouseEvent,
} from "react";
import type { IDockviewTabGroupChipProps } from "dockview-react";

import { useApp } from "./AppContext";
import { panelTitle } from "./panelRegistry";
import {
  PANEL_TAB_GROUP_COLORS,
  closeTabGroupPanels,
  patchGroupKeepForegroundOnCollapse,
  resolveTabGroupColor,
  ungroupTabGroup,
} from "./panelTabGroups";
import { ContextMenu } from "../menu/ContextMenu";
import { useDismissableLayer } from "../menu/useDismissableLayer";

export function PanelTabGroupChip({ tabGroup, api }: IDockviewTabGroupChipProps): JSX.Element {
  const { t } = useApp();
  const [, setVersion] = useState(0);
  const [dropdownAnchor, setDropdownAnchor] = useState<{ x: number; y: number } | null>(null);
  const [editorAnchor, setEditorAnchor] = useState<{ x: number; y: number } | null>(null);
  const [draftLabel, setDraftLabel] = useState(tabGroup.label);
  const chipRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    const disposables = [
      tabGroup.onDidChange(bump),
      tabGroup.onDidCollapseChange(bump),
      tabGroup.onDidPanelChange(bump),
      api.onDidActivePanelChange(bump),
    ];
    return () => {
      for (const d of disposables) {
        d.dispose();
      }
    };
  }, [tabGroup, api]);

  useEffect(() => {
    setDraftLabel(tabGroup.label);
  }, [tabGroup.label, editorAnchor]);

  useDismissableLayer({
    active: dropdownAnchor !== null,
    ownRef: menuRef,
    triggerRef: chipRef,
    onDismiss: () => setDropdownAnchor(null),
  });

  useDismissableLayer({
    active: editorAnchor !== null,
    ownRef: menuRef,
    triggerRef: chipRef,
    onDismiss: () => setEditorAnchor(null),
  });

  const ownerGroupId = useMemo(() => {
    for (const pid of tabGroup.panelIds) {
      const panel = api.getPanel(pid);
      if (panel?.group?.id) {
        return panel.group.id;
      }
    }
    return api.activeGroup?.id ?? null;
  }, [api, tabGroup.panelIds]);

  const ownerGroup = ownerGroupId ? api.getGroup(ownerGroupId) : undefined;
  const groupActivePanelId = ownerGroup?.activePanel?.id ?? api.activePanel?.id ?? null;
  const containsActive = groupActivePanelId !== null && tabGroup.panelIds.includes(groupActivePanelId);
  const accentColor = resolveTabGroupColor(tabGroup.color);
  const displayLabel = tabGroup.label.trim() || t("tabgroup.untitled");

  const toggleKeepForeground = () => {
    if (ownerGroup) {
      patchGroupKeepForegroundOnCollapse(ownerGroup);
    }
    tabGroup.toggle();
  };

  const openEditorAt = (x: number, y: number) => {
    setDropdownAnchor(null);
    setDraftLabel(tabGroup.label);
    setEditorAnchor({ x, y });
  };

  const handleChipClick = (e: MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    setDropdownAnchor(null);
    setEditorAnchor(null);
    toggleKeepForeground();
  };

  const handleChipContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    openEditorAt(e.clientX, e.clientY);
  };

  const handleChipDoubleClick = (e: MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const rect = chipRef.current?.getBoundingClientRect();
    openEditorAt(rect ? rect.left : e.clientX, rect ? rect.bottom + 4 : e.clientY);
  };

  const handleDropdownToggle = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    setEditorAnchor(null);
    const rect = e.currentTarget.getBoundingClientRect();
    setDropdownAnchor((prev) => (prev ? null : { x: rect.left, y: rect.bottom + 4 }));
  };

  const activateMember = (panelId: string) => {
    setDropdownAnchor(null);
    setEditorAnchor(null);
    api.getPanel(panelId)?.api.setActive();
  };

  const commitLabel = () => {
    tabGroup.setLabel(draftLabel.trim());
  };

  return (
    <div
      ref={chipRef}
      className={`hp-tabgroup-chip${tabGroup.collapsed ? " is-collapsed" : ""}${containsActive ? " has-active" : ""}`}
      style={{ "--hp-tg-color": accentColor } as CSSProperties}
      onClick={handleChipClick}
      onContextMenu={handleChipContextMenu}
      onDoubleClick={handleChipDoubleClick}
      title={`${displayLabel} (${tabGroup.panelIds.length})`}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggleKeepForeground();
        }
      }}
    >
      <span className="hp-tabgroup-dot" aria-hidden="true" />
      <span className="hp-tabgroup-label">{displayLabel}</span>
      {tabGroup.collapsed && (
        <>
          <span className="hp-tabgroup-count">{tabGroup.panelIds.length}</span>
          <button
            type="button"
            className="hp-tabgroup-dropdown-btn"
            aria-label={t("tabgroup.quickSwitch")}
            title={t("tabgroup.quickSwitch")}
            onClick={handleDropdownToggle}
          >
            ▾
          </button>
        </>
      )}

      {dropdownAnchor && (
        <div ref={menuRef}>
          <ContextMenu x={dropdownAnchor.x} y={dropdownAnchor.y}>
            {tabGroup.panelIds.map((pid) => (
              <button
                key={pid}
                type="button"
                className={`menu-item${groupActivePanelId === pid ? " first" : ""}`}
                onClick={() => activateMember(pid)}
              >
                {groupActivePanelId === pid ? "● " : "　"}
                {panelTitle(pid, t)}
              </button>
            ))}
          </ContextMenu>
        </div>
      )}

      {editorAnchor && (
        <div ref={menuRef}>
          <ContextMenu x={editorAnchor.x} y={editorAnchor.y}>
            <div className="hp-tabgroup-editor">
              <input
                type="text"
                className="hp-tabgroup-input"
                value={draftLabel}
                placeholder={t("tabgroup.namePlaceholder")}
                autoFocus
                onChange={(e) => {
                  const next = e.target.value;
                  setDraftLabel(next);
                  tabGroup.setLabel(next.trim());
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    commitLabel();
                    setEditorAnchor(null);
                  } else if (e.key === "Escape") {
                    setEditorAnchor(null);
                  }
                }}
              />
              <div className="hp-tabgroup-swatches">
                {PANEL_TAB_GROUP_COLORS.map((entry) => {
                  const active = (tabGroup.color ?? "blue") === entry.id;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      className={`hp-tabgroup-swatch${active ? " is-active" : ""}`}
                      style={{ backgroundColor: entry.value }}
                      aria-label={entry.label ?? entry.id}
                      title={entry.label ?? entry.id}
                      onClick={() => tabGroup.setColor(entry.id)}
                    />
                  );
                })}
              </div>
              <div className="menu-sep" />
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  toggleKeepForeground();
                  setEditorAnchor(null);
                }}
              >
                {tabGroup.collapsed ? t("tabgroup.expand") : t("tabgroup.collapse")}
              </button>
              <div className="menu-sep" />
              {tabGroup.panelIds.map((pid) => (
                <button
                  key={pid}
                  type="button"
                  className={`menu-item${groupActivePanelId === pid ? " first" : ""}`}
                  onClick={() => activateMember(pid)}
                >
                  {groupActivePanelId === pid ? "● " : "　"}
                  {panelTitle(pid, t)}
                </button>
              ))}
              {ownerGroupId && (
                <>
                  <div className="menu-sep" />
                  <button
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      ungroupTabGroup(api, ownerGroupId, tabGroup.id);
                      setEditorAnchor(null);
                    }}
                  >
                    {t("tabgroup.ungroup")}
                  </button>
                  <button
                    type="button"
                    className="menu-item danger"
                    onClick={() => {
                      closeTabGroupPanels(api, ownerGroupId, tabGroup.id);
                      setEditorAnchor(null);
                    }}
                  >
                    {t("tabgroup.closeGroup")}
                  </button>
                </>
              )}
            </div>
          </ContextMenu>
        </div>
      )}
    </div>
  );
}
