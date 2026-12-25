/**
 * 面板门禁分节 · 二级窗口的收起（D257 / 用户 2026-12-04 口径）。
 *
 * 背景：项目里所有"主界面之上、自己开着、按别处就收起"的层——右键菜单、顶部功能条的下拉、
 * 工具条下拉与后缀筛选窗、四个面板的右键菜单、接口页签右键菜单、蓝图帮助浮层、播放器音量浮层
 * ——此前**各自挂一份 `document` 监听**，排除集各不相同：
 * 有的只排除触发按钮（缺陷 0015）、有的只监听 `click`（在别处按下**右键**时旧菜单不会消失、
 * 还会与新菜单叠加）、有的靠面板根的 `onClick` 兜（点在别的面板上就不收）。
 *
 * 现在判据只有一份：`menu/dismissLayer.ts`（纯函数）+ `menu/useDismissableLayer.ts`（监听）。
 * 本节钉住三件事：**判据的行为**、**没有任何组件再自挂一份监听**、**每个二级窗口都接了它**。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { check, stripComments } from "./harness.mjs";
import { ROOT, stylesSource } from "./shared.mjs";

export default async function run() {
const DROP_DIR = join(ROOT, "apps/desktop/src/app_ui/menu");
const dismissSource = readFileSync(join(DROP_DIR, "dismissLayer.ts"), "utf8");
const hookSource = readFileSync(join(DROP_DIR, "useDismissableLayer.ts"), "utf8");
const contextMenuSource = readFileSync(join(DROP_DIR, "ContextMenu.tsx"), "utf8");
const dismiss = await import(pathToFileURL(join(DROP_DIR, "dismissLayer.ts")).href);

/** 接了统一收起的文件（新增二级窗口必须登记在这里，否则下面两条断言形同虚设）。 */
const WINDOW_FILES = [
  "apps/desktop/src/app_ui/menu/MenuBar.tsx",
  "apps/desktop/src/app_ui/core/InterfacePageBar.tsx",
  "apps/desktop/src/app_ui/panels/AlbumPanel.tsx",
  "apps/desktop/src/app_ui/panels/SourcePanel.tsx",
  "apps/desktop/src/app_ui/panels/TagTablePanel.tsx",
  "apps/desktop/src/app_ui/panels/RepoPanel.tsx",
  "apps/desktop/src/app_ui/panels/MediaPlayerPanel.tsx",
  "apps/desktop/src/app_ui/panels/player/TrackPopover.tsx",
  "apps/desktop/src/app_ui/panels/player/PlayerContextMenu.tsx",
  "apps/desktop/src/app_ui/panels/BlueprintHelpView.tsx",
  "apps/desktop/src/app_ui/panels/mediaPreviewMenu.tsx",
  "apps/desktop/src/app_ui/panels/mediaPreviewDropdown.tsx",
  "apps/desktop/src/app_ui/panels/shared/PreviewIconMenu.tsx",
];
const sources = Object.fromEntries(
  WINDOW_FILES.map((p) => [p, readFileSync(join(ROOT, p), "utf8")]),
);

check(
  "二级窗口的判据只有一份：`menu/dismissLayer.ts` 导出选择器 / 纯判定，且选择器与样式类对得上",
  // 选择器里的三个类名都是真实存在的根节点类：`.context-menu` 由 `ContextMenu` 渲染，
  // `.menu-pop` 是顶部功能条下拉，`.bp-help-popover` 是蓝图帮助浮层。
  /export const SECONDARY_WINDOW_SELECTOR =/.test(dismissSource) &&
    dismiss.SECONDARY_WINDOW_SELECTOR.includes(".context-menu") &&
    dismiss.SECONDARY_WINDOW_SELECTOR.includes(".menu-pop") &&
    dismiss.SECONDARY_WINDOW_SELECTOR.includes(".bp-help-popover") &&
    /className="context-menu"/.test(contextMenuSource) &&
    /\.menu-pop\s*\{/.test(stylesSource) &&
    /\.bp-help-popover\s*\{/.test(stylesSource) &&
    /export function shouldDismissSecondaryWindow\(/.test(dismissSource) &&
    /export function nodeInsideSecondaryWindow\(/.test(dismissSource),
);

check(
  "收起判据的行为：**点在窗口内 / 触发件内 / 从窗口里拖出来**都不收，其余一律收",
  // 8 组真值表逐项断言（真值表比源码正则更难被"化简"回去）。
  dismiss.shouldDismissSecondaryWindow({ trigger: false, ownWindow: false, dragFromInside: false }) === true &&
    dismiss.shouldDismissSecondaryWindow({ trigger: true, ownWindow: false, dragFromInside: false }) === false &&
    dismiss.shouldDismissSecondaryWindow({ trigger: false, ownWindow: true, dragFromInside: false }) === false &&
    dismiss.shouldDismissSecondaryWindow({ trigger: false, ownWindow: false, dragFromInside: true }) === false &&
    dismiss.shouldDismissSecondaryWindow({ trigger: true, ownWindow: true, dragFromInside: true }) === false &&
    dismiss.shouldDismissSecondaryWindow({ trigger: true, ownWindow: false, dragFromInside: true }) === false &&
    dismiss.shouldDismissSecondaryWindow({ trigger: false, ownWindow: true, dragFromInside: true }) === false &&
    dismiss.shouldDismissSecondaryWindow({ trigger: true, ownWindow: true, dragFromInside: false }) === false,
  "8 组 (触发件 / 本窗口 / 拖动) 组合逐项通过",
);

check(
  "「点在窗口内」按**二级窗口根节点**判（portal 出来的弹层不在触发件里，缺陷 0015）",
  /node\.closest\(SECONDARY_WINDOW_SELECTOR\)/.test(dismissSource) &&
    /instanceof Element/.test(dismissSource) &&
    // 钩子必须把「落在任一二级窗口里」算作内部——只排除触发件等于没排除。
    /nodeInsideSecondaryWindow\(target\)/.test(hookSource),
);

check(
  "统一监听用 **mousedown**（按下即收起；在别处按下右键也走同一条路径），并清掉拖拽起点",
  /document\.addEventListener\("mousedown", onDown\)/.test(hookSource) &&
    !/document\.addEventListener\("click", onDown\)/.test(hookSource) &&
    /document\.addEventListener\("pointerup", onRelease\)/.test(hookSource) &&
    /document\.addEventListener\("pointercancel", onRelease\)/.test(hookSource) &&
    /pressedInside/.test(hookSource) &&
    // 监听挂上就要拆掉（面板反复开关不能越积越多）。
    /document\.removeEventListener\("mousedown", onDown\)/.test(hookSource),
);

check(
  "Esc 也归统一实现（各组件不再各挂一份；接口页签条的两级 Esc 显式关掉）",
  // 真机走查抓到过：`ToolbarDropdown` 原来自带三行 Esc 监听，重构时被删掉，
  // 表现成「改完就没了」——「视图」下拉按 Esc 没反应。Esc 与"点别处"是同一件事的
  // 两条输入路径，收在一起才不会再一次漏掉。
  /if \(event\.key !== "Escape"\) return;/.test(hookSource) &&
    /document\.addEventListener\("keydown", onKey\)/.test(hookSource) &&
    // 反向：除"两级 Esc"的接口页签条外，二级窗口的文件里不得再自己挂 keydown。
    WINDOW_FILES.filter((p) => p !== "apps/desktop/src/app_ui/core/InterfacePageBar.tsx").every(
      (p) => !/document\.addEventListener\("keydown"/.test(stripComments(sources[p])),
    ) &&
    /dismissOnEscape: false/.test(sources["apps/desktop/src/app_ui/core/InterfacePageBar.tsx"]),
);

const selfListens = WINDOW_FILES.filter((p) => {
  const code = stripComments(sources[p]);
  return (
    /document\.addEventListener\("mousedown"/.test(code) ||
    /document\.addEventListener\("click"/.test(code)
  );
});
check(
  "没有任何二级窗口再自挂一份「点外部关闭」（两份监听的排除集必然分叉）",
  selfListens.length === 0,
  selfListens.join(", "),
);

const wired = WINDOW_FILES.filter((p) => /useDismissableLayer\(\{/.test(sources[p]));
check(
  "每个二级窗口都接了统一实现（含媒体预览右键菜单与两个工具条弹层）",
  wired.length === WINDOW_FILES.length,
  WINDOW_FILES.filter((p) => !wired.includes(p)).join(", ") || `${wired.length} 处`,
);

check(
  "仍在原位挂着的二级窗口（菜单栏下拉）把落点算作内部；触发件的开合不在这里做",
  // 菜单栏的 `.menu-pop` 挂在原位且 `rootRef` 包住按钮：点别的按钮 = 换一个菜单，
  // 由按钮自己的 `onClick` 切换，不能被统一判据提前关掉（`ownRef` 已覆盖）。
  /useDismissableLayer\(\{[\s\S]{0,220}?ownRef: rootRef/.test(sources["apps/desktop/src/app_ui/menu/MenuBar.tsx"]) &&
    // 工具条两个弹层只认**按钮**是触发件，"点在弹层内不收"由二级窗口判据承担。
    /triggerRef: btnRef/.test(sources["apps/desktop/src/app_ui/panels/mediaPreviewDropdown.tsx"]) &&
    /triggerRef: btnRef/.test(sources["apps/desktop/src/app_ui/panels/shared/PreviewIconMenu.tsx"]),
);

check(
  "右键菜单不再依赖面板根的 onClick 兜底，且菜单之外（含本面板里的另一样）都算点了别处",
  // 面板根的 `onClick` 只对"点在本面板里"生效：点在别的面板 / 状态栏 / 窗口背景上根本不收。
  // 去掉它之后**也不能**改用 `ownRef: 面板根`——那会把"点本面板里的另一行"也算成窗口内，
  // 菜单照样不消失。右键菜单因此只认菜单自己（`.context-menu` 已由统一判据覆盖）。
  // 反向断言先剥注释：说明文字里正引用着这段被禁的写法（不剥会把文档当成代码）。
  !/onClick=\{\(\) => setMenu\(null\)\}/.test(
    stripComments(sources["apps/desktop/src/app_ui/panels/TagTablePanel.tsx"]),
  ) &&
    !/onClick=\{\(\) => setMenu\(null\)\}/.test(
      stripComments(sources["apps/desktop/src/app_ui/panels/RepoPanel.tsx"]),
    ) &&
    /useDismissableLayer\(\{ active: menu !== null, onDismiss: \(\) => setMenu\(null\) \}\);/.test(
      sources["apps/desktop/src/app_ui/panels/TagTablePanel.tsx"],
    ) &&
    /useDismissableLayer\(\{ active: menu !== null, onDismiss: \(\) => setMenu\(null\) \}\);/.test(
      sources["apps/desktop/src/app_ui/panels/RepoPanel.tsx"],
    ) &&
    // 反向：这两处不得再出现"面板根当窗口"的写法。
    !/ownRef: rootRef/.test(sources["apps/desktop/src/app_ui/panels/TagTablePanel.tsx"]) &&
    !/ownRef: rootRef/.test(sources["apps/desktop/src/app_ui/panels/RepoPanel.tsx"]),
);
}