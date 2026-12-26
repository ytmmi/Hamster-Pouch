/**
 * 轻量实时播放性能统计 Hook（仅在侧栏「媒体与性能信息」展开或 OSD 开启时采样）。
 */

import { useEffect, useState, type RefObject } from "react";

export interface PlayerRuntimeStats {
  fps: number;
  droppedFrames: number;
  totalFrames: number;
  videoWidth: number;
  videoHeight: number;
}

const EMPTY_STATS: PlayerRuntimeStats = {
  fps: 0,
  droppedFrames: 0,
  totalFrames: 0,
  videoWidth: 0,
  videoHeight: 0,
};

export function usePlayerStats(
  videoRef: RefObject<HTMLVideoElement | null>,
  active: boolean,
  mediaKey: string | null,
  visible = true,
): PlayerRuntimeStats {
  const [stats, setStats] = useState<PlayerRuntimeStats>(EMPTY_STATS);

  useEffect(() => {
    if (!active || !visible || !mediaKey) {
      return;
    }
    const video = videoRef.current;
    if (!video) {
      setStats(EMPTY_STATS);
      return;
    }

    let cancelled = false;
    let lastTime = performance.now();
    let lastPresented = 0;
    let timer = 0;

    const sample = () => {
      if (cancelled) return;
      const v = videoRef.current;
      if (!v) return;
      const now = performance.now();
      const dt = (now - lastTime) / 1000;
      const q =
        typeof v.getVideoPlaybackQuality === "function" ? v.getVideoPlaybackQuality() : null;
      const total = q?.totalVideoFrames ?? 0;
      const dropped = q?.droppedVideoFrames ?? 0;
      const deltaFrames = Math.max(0, total - lastPresented);
      const fps = dt > 0.1 ? Math.round((deltaFrames / dt) * 10) / 10 : 0;
      lastTime = now;
      lastPresented = total;

      setStats({
        fps,
        droppedFrames: dropped,
        totalFrames: total,
        videoWidth: v.videoWidth || 0,
        videoHeight: v.videoHeight || 0,
      });
    };

    const startPolling = () => {
      if (timer || cancelled || video.paused || video.ended) return;
      lastTime = performance.now();
      timer = window.setInterval(sample, 500);
    };
    const stopPolling = () => {
      if (timer) {
        window.clearInterval(timer);
        timer = 0;
      }
      sample();
    };

    const qInit =
      typeof video.getVideoPlaybackQuality === "function"
        ? video.getVideoPlaybackQuality()
        : null;
    lastPresented = qInit?.totalVideoFrames ?? 0;
    sample();
    if (!video.paused && !video.ended) {
      startPolling();
    }
    video.addEventListener("play", startPolling);
    video.addEventListener("pause", stopPolling);
    video.addEventListener("ended", stopPolling);
    return () => {
      cancelled = true;
      if (timer) window.clearInterval(timer);
      video.removeEventListener("play", startPolling);
      video.removeEventListener("pause", stopPolling);
      video.removeEventListener("ended", stopPolling);
    };
  }, [active, visible, mediaKey, videoRef]);

  return stats;
}
