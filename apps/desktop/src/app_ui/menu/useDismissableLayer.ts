/**
 * 二级窗口的**统一收起监听**（React 钩子，唯一实现）。
 *
 * 判据在 `menu/dismissLayer.ts`（纯函数，可被门禁按行为断言）；这里只负责把真实事件
 * 翻译成那三个入参，并在该收的时候回调 `onDismiss`。**不要在组件里另写一份**：
 * 各写一份的后果见 `docs/issues/0015`（同一个"点外部"判定，一处排除弹出层、一处没排除，
 * 表现成"下拉能开、选什么都没反应"）。
 *
 * ## 为什么监听 `mousedown`
 *
 * 按下即收，界面在抬起之前就有反应；而且**在别处按下右键**时，右键菜单先被收起、
 * 新的菜单再由 `contextmenu` 打开——"左键或右键其他地方都收起"因此走同一条路径，
 * 不需要第二套判定。（`click` 要等到 `pointerup` 之后，且会被"按下时还在、抬起时不在"
 * 的时序拆开。）
 *
 * ## 为什么要看"手势起点"
 *
 * 从窗口内部按住拖到外面再松开时，浏览器仍会派发一次位置在窗口外的事件。只看落点，
 * 这个纯拖动手势会把二级窗口莫名其妙关掉（用户只是拖了一下）。因此记录"上一次指针
 * 按下是否落在窗口内"，并在 `pointerup` / `pointercancel` 时清掉——
 * 没有 `pointerup` 就说明这是一次**同一次按压的延续**。
 */

import { useEffect, useRef, type RefObject } from "react";

import { nodeInsideSecondaryWindow, shouldDismissSecondaryWindow } from "./dismissLayer";

/** {@link useDismissableLayer} 的入参。 */
export interface DismissableLayerOptions {
  /** 二级窗口是否打开。`false` 时不挂任何监听。 */
  active: boolean;
  /** 该收起时调用（组件把自己那份开关置空）。 */
  onDismiss: () => void;
  /**
   * 本窗口自己的根节点（有就传）：落点在它里面 = 点在窗口内，不收。
   *
   * 不传也可以：`menu/dismissLayer.ts` 的 `SECONDARY_WINDOW_SELECTOR` 已经把
   * portal 出来的浮层（`.context-menu` / `.menu-pop` / `.bp-help-popover`）都算作窗口。
   */
  ownRef?: RefObject<Element | null>;
  /**
   * **触发件**（打开本窗口的按钮）：落点在它里面时**不在这里收**。
   *
   * 开合由触发件自己的 `onClick` 负责——若先在这里收掉，再点一次会变成
   * "关掉又打开"，按钮看上去永远打不开关不掉。
   *
   * 右键菜单**不要**传它：菜单是由某一行"右键"开出来的，左键再点同一行属于
   * "点了别处"，应当收起（用户 2026-12-04 口径）。
   */
  triggerRef?: RefObject<Element | null>;
  /**
   * 按 Esc 是否收起（缺省 `true`）。
   *
   * Esc 是二级窗口的**标准退出键**，和"点别处"是同一件事的两条输入路径。它收在这里
   * 而不是各组件各挂一份，理由与"点别处"完全一样：`ToolbarDropdown` 重构时就曾把
   * Esc 那三行弄丢（真机走查才发现「视图」下拉按 Esc 没反应）。
   *
   * 少数调用方有**两级** Esc 语义（如接口页签条：先关菜单、再收起浮层），
   * 它们可以传 `false` 自己管。
   */
  dismissOnEscape?: boolean;
}

/** 一次按下落在哪三处里的哪些（三个判据分别喂给纯函数，便于门禁按行为断言）。 */
function resolveHit(
  options: DismissableLayerOptions,
  event: MouseEvent,
): { trigger: boolean; ownWindow: boolean } {
  const target = event.target;
  const own = Boolean(options.ownRef?.current?.contains(target as Node));
  // 浮层多是 portal 出来的（`ContextMenu` → `document.body`），DOM 上**不在触发件里**；
  // 因此"点在自己身上"必须按**二级窗口根节点**判，不能只判触发件（缺陷 0015）。
  return {
    trigger: Boolean(options.triggerRef?.current?.contains(target as Node)),
    ownWindow: own || nodeInsideSecondaryWindow(target),
  };
}

/**
 * 打开期间监听"在别处按下 → 收起"。
 *
 * 调用方只需把自己的开关接到 `onDismiss`；**不要**再挂第二份 `document` 监听
 * （两份监听的排除集迟早会分叉，见文件头）。
 */
export function useDismissableLayer(options: DismissableLayerOptions): void {
  const { active, onDismiss, ownRef, triggerRef, dismissOnEscape } = options;
  // 用 ref 存最新入参：回调每次渲染都是新函数，而监听只该挂一次。
  const latest = useRef(options);
  latest.current = options;
  /** 上一次指针按下是否落在窗口范围内（= 这次按压是"从里面拖出来"）。 */
  const pressedInside = useRef(false);

  useEffect(() => {
    if (!active) return;
    pressedInside.current = false;

    const onDown = (event: MouseEvent) => {
      const current = latest.current;
      const wasInsideBefore = pressedInside.current;
      const hit = resolveHit(current, event);
      // 这一次按压是不是"从窗口里开始的"：决定下一次按下算不算拖动（见文件头）。
      pressedInside.current = hit.trigger || hit.ownWindow;
      if (shouldDismissSecondaryWindow({ ...hit, dragFromInside: wasInsideBefore })) {
        current.onDismiss();
      }
    };
    const onRelease = () => {
      pressedInside.current = false;
    };

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      latest.current.onDismiss();
    };

    document.addEventListener("mousedown", onDown);
    document.addEventListener("pointerup", onRelease);
    document.addEventListener("pointercancel", onRelease);
    if (dismissOnEscape !== false) {
      document.addEventListener("keydown", onKey);
    }
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("pointerup", onRelease);
      document.removeEventListener("pointercancel", onRelease);
      document.removeEventListener("keydown", onKey);
    };
  }, [active, onDismiss, ownRef, triggerRef, dismissOnEscape]);
}