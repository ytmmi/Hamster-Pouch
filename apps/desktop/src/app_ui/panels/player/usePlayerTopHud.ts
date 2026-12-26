/**
 * 媒体播放器顶栏 HUD 边缘悬停显隐 Hook：
 * - 无视频 / 音频态 / 参数侧栏打开 / 指针悬停顶栏时保持可见；
 * - 播放视频时仅当指针移动到顶部边缘热区（48px）内时自动显示，移出后立即隐藏。
 */

import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { computePlayerTopHudVisible, isInPlayerTopEdge } from "./playerTopHud";

export interface PlayerTopHudHandle {
  hudVisible: boolean;
  onPointerMove: (event: PointerEvent<HTMLElement>) => void;
  onPointerLeave: () => void;
  onTopEnter: () => void;
  onTopLeave: () => void;
}

export function usePlayerTopHud(opts: {
  hasVideo: boolean;
  railOpen: boolean;
  mediaKey: string | null;
}): PlayerTopHudHandle {
  const { hasVideo, railOpen, mediaKey } = opts;
  const [edgeHovered, setEdgeHovered] = useState(false);
  const [hoveringTop, setHoveringTop] = useState(false);
  const cachedTopRef = useRef<number | null>(null);

  useEffect(() => {
    setEdgeHovered(false);
    setHoveringTop(false);
    cachedTopRef.current = null;
  }, [mediaKey]);

  useEffect(() => {
    const invalidate = () => {
      cachedTopRef.current = null;
    };
    window.addEventListener("resize", invalidate);
    return () => window.removeEventListener("resize", invalidate);
  }, []);

  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      if (!hasVideo) return;
      if (cachedTopRef.current === null) {
        cachedTopRef.current = event.currentTarget.getBoundingClientRect().top;
      }
      const next = isInPlayerTopEdge(event.clientY, cachedTopRef.current);
      setEdgeHovered((prev) => (prev === next ? prev : next));
    },
    [hasVideo],
  );

  const onPointerLeave = useCallback(() => {
    cachedTopRef.current = null;
    setEdgeHovered(false);
    setHoveringTop(false);
  }, []);

  const onTopEnter = useCallback(() => {
    setHoveringTop(true);
  }, []);

  const onTopLeave = useCallback(() => {
    setHoveringTop(false);
  }, []);

  const hudVisible = computePlayerTopHudVisible({
    hasVideo,
    railOpen,
    hoveringTop,
    edgeHovered,
  });

  return {
    hudVisible,
    onPointerMove,
    onPointerLeave,
    onTopEnter,
    onTopLeave,
  };
}
