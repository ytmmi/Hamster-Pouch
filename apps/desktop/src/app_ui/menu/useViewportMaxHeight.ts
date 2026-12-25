import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * 计算二级菜单/弹层相对于视口底部的最大可用高度。
 *
 * - 当菜单顶部靠近视口底边时，仍保底返回 `minHeight`，避免高度坍塌为 0；
 * - 其余情况返回 `Math.floor(viewportHeight - rectTop - bottomMargin)`。
 */
export function computeSubmenuMaxHeight(
  rectTop: number,
  viewportHeight: number,
  bottomMargin = 12,
  minHeight = 120,
): number {
  const available = Math.floor(viewportHeight - rectTop - bottomMargin);
  return Math.max(minHeight, available);
}

/**
 * 为展开的菜单容器（`.menu-pop` / `.menu-sub`）动态写入 `maxHeight`，
 * 确保其在窗口缩放或展开长子菜单时永不溢出视口底边，且可纵向滚动。
 */
export function useViewportMaxHeight(
  active: boolean,
  bottomMargin = 12,
): (el: HTMLDivElement | null) => void {
  const elRef = useRef<HTMLDivElement | null>(null);

  const apply = useCallback(() => {
    const el = elRef.current;
    if (!el || !active) {
      return;
    }
    const rect = el.getBoundingClientRect();
    const maxHeight = computeSubmenuMaxHeight(rect.top, window.innerHeight, bottomMargin);
    el.style.maxHeight = `${maxHeight}px`;
  }, [active, bottomMargin]);

  useLayoutEffect(() => {
    if (!active) {
      return;
    }
    apply();
    const el = elRef.current;
    const onResize = () => apply();
    window.addEventListener("resize", onResize);
    let observer: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(apply);
      if (el.parentElement) {
        observer.observe(el.parentElement);
      }
    }
    return () => {
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
    };
  }, [active, apply]);

  return useCallback(
    (node: HTMLDivElement | null) => {
      elRef.current = node;
      if (node && active) {
        const rect = node.getBoundingClientRect();
        node.style.maxHeight = `${computeSubmenuMaxHeight(rect.top, window.innerHeight, bottomMargin)}px`;
      }
    },
    [active, bottomMargin],
  );
}
