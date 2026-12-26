/**
 * Web Audio API 音频图谱 Hook：
 * - 支持音量增益（0–200%，配合 `DynamicsCompressorNode` 软限幅防破音）
 * - 支持 10 段均衡器（31Hz lowshelf, 62–8k peaking, 16k highshelf）
 * - 支持正向音画延迟（`DelayNode`, 0–1000ms）
 * - 默认状态（gain=100%, !eqEnabled, delay<=0）下懒初始化/直通旁路，零额外 CPU 开销。
 */

import { useEffect, useRef, type RefObject } from "react";
import { PLAYER_EQ_BANDS } from "./playerSettings";

interface AudioGraphNodes {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  delay: DelayNode;
  filters: BiquadFilterNode[];
  gain: GainNode;
  limiter: DynamicsCompressorNode;
}

export interface PlayerAudioGraphOptions {
  videoRef: RefObject<HTMLVideoElement | null>;
  /** 用于在 `<video>` 挂载/换源后重新确认图谱状态。 */
  mediaKey: string | null;
  volumeGainPercent: number;
  eqEnabled: boolean;
  eqBandsDb: readonly number[];
  audioDelayMs: number;
  visible?: boolean;
}

export function usePlayerAudioGraph({
  videoRef,
  mediaKey,
  volumeGainPercent,
  eqEnabled,
  eqBandsDb,
  audioDelayMs,
  visible = true,
}: PlayerAudioGraphOptions): void {
  const graphRef = useRef<AudioGraphNodes | null>(null);
  const attachedElRef = useRef<HTMLVideoElement | null>(null);

  const needsGraph =
    volumeGainPercent !== 100 || eqEnabled || audioDelayMs > 0 || graphRef.current !== null;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !mediaKey) {
      return;
    }
    if (!needsGraph) {
      return;
    }
    // 仅在 CORS 可用的流（本地 HTTP MediaServer）上挂载 Web Audio 图谱，
    // 避免 asset:// 音频因缺 CORS 头被静音。
    if (!graphRef.current && video.crossOrigin !== "anonymous") {
      return;
    }

    // 只有首次需要处理或 `<video>` 元素实例改变时才建图。
    if (!graphRef.current || attachedElRef.current !== video) {
      if (graphRef.current) {
        try {
          graphRef.current.source.disconnect();
          void graphRef.current.ctx.close();
        } catch {
          /* 忽略重复关闭 */
        }
        graphRef.current = null;
      }

      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) {
          return;
        }
        const ctx = new AudioCtx();
        const source = ctx.createMediaElementSource(video);
        const delay = ctx.createDelay(1.5);
        const filters = PLAYER_EQ_BANDS.map((band, idx) => {
          const filter = ctx.createBiquadFilter();
          filter.frequency.value = band.freq;
          if (idx === 0) {
            filter.type = "lowshelf";
          } else if (idx === PLAYER_EQ_BANDS.length - 1) {
            filter.type = "highshelf";
          } else {
            filter.type = "peaking";
            filter.Q.value = 1.41;
          }
          filter.gain.value = 0;
          return filter;
        });

        const gain = ctx.createGain();
        const limiter = ctx.createDynamicsCompressor();
        limiter.threshold.value = -1;
        limiter.knee.value = 6;
        limiter.ratio.value = 12;
        limiter.attack.value = 0.003;
        limiter.release.value = 0.1;

        let cursor: AudioNode = source;
        cursor.connect(delay);
        cursor = delay;
        for (const f of filters) {
          cursor.connect(f);
          cursor = f;
        }
        cursor.connect(gain);
        gain.connect(limiter);
        limiter.connect(ctx.destination);

        graphRef.current = { ctx, source, delay, filters, gain, limiter };
        attachedElRef.current = video;
      } catch {
        return;
      }
    }

    const g = graphRef.current;
    if (!g) return;

    const shouldRun = !video.paused && !video.ended;
    if (shouldRun && g.ctx.state === "suspended") {
      void g.ctx.resume().catch(() => undefined);
    } else if ((!shouldRun || (!visible && video.paused)) && g.ctx.state === "running") {
      void g.ctx.suspend().catch(() => undefined);
    }

    const now = g.ctx.currentTime;
    const delaySec = audioDelayMs > 0 ? Math.min(1.0, audioDelayMs / 1000) : 0;
    g.delay.delayTime.setTargetAtTime(delaySec, now, 0.02);

    const linearGain = Math.max(0, Math.min(2, volumeGainPercent / 100));
    g.gain.gain.setTargetAtTime(linearGain, now, 0.02);

    // 仅在突破 100% 增益时启用软限幅防破音，避免常态动态范围被压缩
    const useLimiter = volumeGainPercent > 100;
    g.limiter.threshold.setTargetAtTime(useLimiter ? -1 : 0, now, 0.02);
    g.limiter.ratio.setTargetAtTime(useLimiter ? 12 : 1, now, 0.02);

    g.filters.forEach((filter, idx) => {
      const targetDb = eqEnabled ? (eqBandsDb[idx] ?? 0) : 0;
      filter.gain.setTargetAtTime(targetDb, now, 0.02);
    });
  }, [videoRef, mediaKey, volumeGainPercent, eqEnabled, eqBandsDb, audioDelayMs, needsGraph, visible]);

  // 随播放/暂停挂起或恢复 AudioContext，避免空闲占用音频线程
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !mediaKey) return;
    const onPlay = () => {
      const ctx = graphRef.current?.ctx;
      if (ctx && ctx.state === "suspended") {
        void ctx.resume().catch(() => undefined);
      }
    };
    const onPause = () => {
      const ctx = graphRef.current?.ctx;
      if (ctx && ctx.state === "running") {
        void ctx.suspend().catch(() => undefined);
      }
    };
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPause);
    video.addEventListener("ended", onPause);
    return () => {
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("ended", onPause);
    };
  }, [videoRef, mediaKey]);

  useEffect(() => {
    return () => {
      if (graphRef.current) {
        try {
          graphRef.current.source.disconnect();
          void graphRef.current.ctx.close();
        } catch {
          /* 忽略清理异常 */
        }
        graphRef.current = null;
        attachedElRef.current = null;
      }
    };
  }, []);
}
