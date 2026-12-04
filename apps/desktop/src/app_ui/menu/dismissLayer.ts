/**
 * 二级窗口的**统一收起判定**（纯函数，无 React / 无 DOM 副作用）。
 *
 * ## 「二级窗口」是什么
 *
 * 应用里所有**浮在主界面之上、自己开着、按别处就收起**的那一层：右键上下文菜单、
 * 顶部功能条的下拉（设置 / 窗口 / 扩展）、工具条下拉与后缀筛选窗、相册 / 源 / 标签表 /
 * 仓库面板的右键菜单、接口页签的右键菜单、蓝图帮助浮层。它们由各自的组件渲染
 * （有的 portal 到 `document.body`，有的挂在原位），但**"什么算点到了别处"必须只有一份判据**
 * ——各写一份的结果是同一种手势在不同浮层上表现不一致，而这类不一致没有任何门禁会报错。
 *
 * ## 判据（用户 2026-12-04 口径：「指针下一步操作不在此窗口上，二级窗口就要消除」）
 *
 * 一次指针按下把二级窗口收起，当且仅当它**同时**满足：
 *
 * 1. **不是右键菜单内部**：按下点不在任何二级窗口的根节点里
 *    （`node.closest(SECONDARY_WINDOW_SELECTOR)`——portal 出来的浮层 DOM 不在触发件里，
 *    只排除触发件等于没排除，见 `docs/issues/0015`）；
 * 2. **不是触发件本身**：按下点在打开它的那个按钮 / 条目里（再点一次是"开合"，
 *    由触发件自己的 `onClick` 负责，不能被这里提前关掉）；
 * 3. **不是"在同处按下、滚去别处松开"**：鼠标按住触发件滚轮、或从窗口内部拖出去松开，
 *    都会在离原处很远的位置派发 `mousedown`/`click`。若只看落点，这两个手势会把
 *    二级窗口莫名其妙地关掉（用户只是滚了一下）。因此还要看**本次指针手势的起点**
 *    ——起点在触发件或本窗口内、落点在外面，那是拖动而不是"点了别处"。
 *
 * ## 为什么用 `mousedown` 而不是 `click`
 *
 * `click` 在 `pointerup` 之后才到，按下那一刻界面还没有任何反应；更重要的是
 * `click` 会被"按下时浮层还在、抬起时已经不在"这种时序拆开。统一用 `mousedown`
 * 还有一个附带好处：**在别处按下右键 → 二级窗口先收起，新的菜单再开**，
 * 于是"右键窗口出现后左键或右键其他地方"两条路径收进同一条判定。
 */

/** 页面里所有二级窗口的根节点类名（与 `menu/ContextMenu.tsx` / `styles.css` 一一对应）。 */
export const SECONDARY_WINDOW_CLASSES = [
  /** 右键上下文菜单与工具条弹层（`menu/ContextMenu.tsx`，portal 到 `document.body`）。 */
  ".context-menu",
  /** 顶部功能条的下拉（`menu/MenuBar.tsx` 的「设置 / 窗口 / 扩展」，挂在原位）。 */
  ".menu-pop",
  /** 蓝图帮助浮层（`panels/BlueprintHelpView.tsx`）。 */
  ".bp-help-popover",
] as const;

/** 上面那份类名拼成的选择器（唯一的 CSS 选择器真值）。 */
export const SECONDARY_WINDOW_SELECTOR = SECONDARY_WINDOW_CLASSES.join(",");

/** 视口坐标系里的一个矩形（`getBoundingClientRect` 的四个边界）。 */
export interface SecondaryWindowBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 点（视口坐标）是否落在盒子里；盒子缺失一律判"不在"（宁可多收一次，也别漏收）。 */
export function pointInsideBox(
  box: SecondaryWindowBox | null | undefined,
  x: number,
  y: number,
): boolean {
  if (!box) return false;
  return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}

/**
 * 事件目标是否落在**某个二级窗口**里。
 *
 * 只看目标是不是二级窗口的根或其后代：浮层是 portal 出来的，DOM 上**不在触发件里**，
 * 所以"在窗口内"不能靠 `触发件.contains(target)` 判（这正是 `docs/issues/0015` 的坑）。
 */
export function nodeInsideSecondaryWindow(node: EventTarget | null): boolean {
  if (!(node instanceof Element)) return false;
  return node.closest(SECONDARY_WINDOW_SELECTOR) !== null;
}

/** {@link shouldDismissSecondaryWindow} 的三个输入（全部由 {@link useDismissableLayer} 判定）。 */
export interface SecondaryWindowHit {
  /** 落点在触发件（打开这个二级窗口的按钮 / 条目）里。 */
  trigger: boolean;
  /** 落点在本窗口自己的根节点里（含"额外视作内部"的节点）。 */
  ownWindow: boolean;
  /**
   * 本次指针手势的**起点**也在窗口范围内、而落点已经在外面 = 拖动 / 滚轮，
   * 不是"点了别处"。
   */
  dragFromInside: boolean;
}

/**
 * 该不该收起：**不在触发件里、不在本窗口里、也不是"从里面拖出来"**。
 *
 * 收在一个纯函数里，是为了让 `pnpm check:panels` 能按**行为**断言这张真值表，
 * 而不是对源码写一条随时能被"化简"回去的正则。
 */
export function shouldDismissSecondaryWindow(hit: SecondaryWindowHit): boolean {
  if (hit.trigger || hit.ownWindow) return false;
  if (hit.dragFromInside) return false;
  return true;
}
