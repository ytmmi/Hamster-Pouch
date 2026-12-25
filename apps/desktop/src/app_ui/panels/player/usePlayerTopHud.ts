/**
 * 媒体播放器顶栏 HUD 自动显隐 Hook：
 * - 无视频 / 音频态 / 参数侧栏打开 / 指针悬停顶栏时保持可见；
 * - 播放视频时仅在指针移动时显示，静止 2000ms 或指针移出面板后立即隐藏。
 */

import { useCallback, useEffect, useRef, useState } from "react";

const HUD_IDLE_HIDE_MS = 2000;

export interface PlayerTopHudHandle {
  hudVisible: boolean;
  onPlay: () => void;
  onPause: () => void;
  onEnded: () => void;
  onPointerMove: () => void;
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
  const [pointerActive, setPointerActive] = useState(false);
  const [hoveringTop, setHoveringTop] = useState(false);
  const timerRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setPointerActive(false);
    }, HUD_IDLE_HIDE_MS);
  }, [clearTimer]);

  useEffect(() => {
    clearTimer();
    setPointerActive(false);
    setHoveringTop(false);
  }, [mediaKey, clearTimer]);

  useEffect(() => () => clearTimer(), [clearTimer]);

  const onPointerMove = useCallback(() => {
    if (!hasVideo) return;
    setPointerActive(true);
    scheduleHide();
  }, [hasVideo, scheduleHide]);

  const onPointerLeave = useCallback(() => {
    clearTimer();
    setPointerActive(false);
    setHoveringTop(false);
  }, [clearTimer]);

  const onTopEnter = useCallback(() => {
    clearTimer();
    setHoveringTop(true);
  }, [clearTimer]);

  const onTopLeave = useCallback(() => {
    setHoveringTop(false);
    if (hasVideo) {
      scheduleHide();
    }
  }, [hasVideo, scheduleHide]);

  const onPlay = useCallback(() => {
    if (!hasVideo) return;
    scheduleHide();
  }, [hasVideo, scheduleHide]);

  const onPause = useCallback(() => {
    if (!hasVideo) return;
    setPointerActive(true);
    scheduleHide();
  }, [hasVideo, scheduleHide]);

  const onEnded = useCallback(() => {
    clearTimer();
    setPointerActive(true);
  }, [clearTimer]);

  const hudVisible = !hasVideo || railOpen || hoveringTop || pointerActive;

  return {
    hudVisible,
    onPlay,
    onPause,
    onEnded,
    onPointerMove,
    onPointerLeave,
    onTopEnter,
    onTopLeave,
  };
}
