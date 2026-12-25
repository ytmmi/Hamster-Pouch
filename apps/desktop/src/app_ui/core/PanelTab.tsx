/**
 * 自定义 Dockview 面板标签：在保留 `DockviewDefaultTab` 全部默认行为的基础上，
 * 支持双击标签进入/退出面板全屏或全窗口模式（按设置 `ui.panelTabDoubleClickMode`）。
 */

import { createContext, useContext, type JSX, type MouseEvent } from "react";
import { DockviewDefaultTab, type IDockviewDefaultTabProps } from "dockview-react";

import { shouldHandleTabDoubleClick } from "./panelTabFullscreen";

export type PanelTabDoubleClickHandler = (panelId: string) => void;

const PanelTabDoubleClickContext = createContext<PanelTabDoubleClickHandler | null>(null);

export const PanelTabDoubleClickProvider = PanelTabDoubleClickContext.Provider;

export function PanelTab(props: IDockviewDefaultTabProps): JSX.Element {
  const onTabDoubleClick = useContext(PanelTabDoubleClickContext);
  const handleDoubleClick = (event: MouseEvent<HTMLDivElement>) => {
    props.onDoubleClick?.(event);
    if (!onTabDoubleClick) return;
    if (!shouldHandleTabDoubleClick(event.target)) return;
    onTabDoubleClick(props.api.id);
  };

  return <DockviewDefaultTab {...props} onDoubleClick={handleDoubleClick} />;
}
