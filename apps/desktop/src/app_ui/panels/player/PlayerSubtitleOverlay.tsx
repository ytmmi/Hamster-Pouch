/**
 * 字幕渲染叠加层（独立覆盖在视频舞台上，零视频重编码）：
 * - SRT / WebVTT：自研 DOM 字幕层（字号缩放、垂直偏移、透明度、背景不透明度全生效）
 * - ASS / SSA：`jassub`（libass WASM Worker）原样渲染特效与 MKV 内封字体；内容升级时原地 `setTrack`
 * - PGS / SUP：Canvas + LRU 预取 + rAF 时钟 + 原子交换（杜绝清屏闪烁与短间隔重叠）
 */

import { useCallback, useEffect, useMemo, useRef, type CSSProperties, type JSX, type RefObject } from "react";
import JASSUB from "jassub";
import type { PlayerPgsCue } from "../../shared/api/player";
import { clearPlayerCanvas, createPlayerCanvas, drawPgsBitmaps, resetPlayerCanvas } from "../../render/playerCanvas";

const PGS_CACHE_MAX = 120;
const PGS_PREFETCH_WINDOW_MS = 6000;
const PGS_PREFETCH_MAX_COUNT = 15;
const PGS_STALE_GRACE_MS = 500;

export interface VttCue {
  startSec: number;
  endSec: number;
  text: string;
}

function parseTimestampSec(raw: string): number {
  const cleaned = raw.trim().replace(",", ".");
  const parts = cleaned.split(":");
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  }
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1]);
  }
  return Number.NaN;
}

/** 轻量 WebVTT / SRT 解析器（零依赖）。 */
export function parseWebVttCues(vtt: string): VttCue[] {
  const lines = vtt.replace(/\r\n/g, "\n").split("\n");
  const cues: VttCue[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line.includes("-->")) {
      i += 1;
      continue;
    }
    const [left, rightFull] = line.split("-->");
    const right = (rightFull ?? "").trim().split(/\s+/)[0] ?? "";
    const startSec = parseTimestampSec(left);
    const endSec = parseTimestampSec(right);
    i += 1;
    const textLines: string[] = [];
    while (i < lines.length && lines[i].trim() !== "") {
      textLines.push(lines[i].replace(/<[^>]+>/g, ""));
      i += 1;
    }
    if (Number.isFinite(startSec) && Number.isFinite(endSec) && endSec > startSec && textLines.length > 0) {
      cues.push({ startSec, endSec, text: textLines.join("\n") });
    }
  }
  return cues;
}

export interface PlayerSubtitleOverlayProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  activeKind: "text" | "ass" | "pgs" | null;
  textContent: string | null;
  fontUrls: readonly string[];
  pgsCues: readonly PlayerPgsCue[];
  logicalTimeSec: number;
  subtitleDelayMs: number;
  subtitleScale: number;
  subtitleOffsetY: number;
  subtitleOpacity: number;
  subtitleBgOpacity: number;
  /** 转封装流的起始时间偏移（秒），用于校正 `jassub` 与 PGS rAF 时钟。 */
  streamOffsetSec: number;
  /** 面板是否可见（隐藏时停止 PGS rAF 并清零画布显存）。 */
  visible?: boolean;
}

/** 二分查找找出首个 `end_ms > effMs` 的 cue 起点，随后仅线性扫 `start_ms <= effMs` 的活跃项。 */
function findActivePgsCues(cues: readonly PlayerPgsCue[], effMs: number): PlayerPgsCue[] {
  const n = cues.length;
  if (n === 0) return [];
  // 快速二分定位首个 start_ms > effMs 的下标
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].start_ms <= effMs) lo = mid + 1;
    else hi = mid;
  }
  const active: PlayerPgsCue[] = [];
  for (let i = lo - 1; i >= 0; i -= 1) {
    const c = cues[i];
    if (effMs < c.end_ms) {
      active.push(c);
    } else if (effMs - c.start_ms > 30_000) {
      break;
    }
  }
  active.reverse();
  return active;
}

export function PlayerSubtitleOverlay({
  videoRef,
  activeKind,
  textContent,
  fontUrls,
  pgsCues,
  logicalTimeSec,
  subtitleDelayMs,
  subtitleScale,
  subtitleOffsetY,
  subtitleOpacity,
  subtitleBgOpacity,
  streamOffsetSec,
  visible = true,
}: PlayerSubtitleOverlayProps): JSX.Element | null {
  const assHostRef = useRef<HTMLDivElement | null>(null);
  const jassubRef = useRef<JASSUB | null>(null);
  const jassubInitialContentRef = useRef<string | null>(null);
  const pgsHostRef = useRef<HTMLDivElement | null>(null);
  const pgsCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pgsImgCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const pgsLastDrawnRef = useRef<{ key: string; maxEndMs: number }>({ key: "", maxEndMs: 0 });
  const sortedPgsCues = useMemo(() => {
    let ordered = true;
    for (let i = 1; i < pgsCues.length; i += 1) {
      if (pgsCues[i].start_ms < pgsCues[i - 1].start_ms) {
        ordered = false;
        break;
      }
    }
    return ordered ? pgsCues : [...pgsCues].sort((a, b) => a.start_ms - b.start_ms);
  }, [pgsCues]);
  const pgsCuesRef = useRef<readonly PlayerPgsCue[]>(sortedPgsCues);
  pgsCuesRef.current = sortedPgsCues;
  const activeKindRef = useRef(activeKind);
  activeKindRef.current = activeKind;
  const logicalTimeRef = useRef(logicalTimeSec);
  logicalTimeRef.current = logicalTimeSec;
  const streamOffsetRef = useRef(streamOffsetSec);
  streamOffsetRef.current = streamOffsetSec;
  const subtitleDelayRef = useRef(subtitleDelayMs);
  subtitleDelayRef.current = subtitleDelayMs;
  const assContentRef = useRef(textContent);
  assContentRef.current = textContent;
  const fontUrlsRef = useRef(fontUrls);
  fontUrlsRef.current = fontUrls;
  const fontUrlsKey = fontUrls.join("|");

  const vttCues = useMemo(() => {
    if (activeKind !== "text" || !textContent) {
      return [];
    }
    return parseWebVttCues(textContent);
  }, [activeKind, textContent]);

  const effectiveTimeSec = logicalTimeSec - subtitleDelayMs / 1000;

  // 半开区间 [start, end) 避免相邻字幕在边界帧重叠闪烁
  const activeTextLines = useMemo(() => {
    if (activeKind !== "text" || vttCues.length === 0) {
      return [];
    }
    return vttCues
      .filter((c) => effectiveTimeSec >= c.startSec && effectiveTimeSec < c.endSec)
      .map((c) => c.text);
  }, [activeKind, vttCues, effectiveTimeSec]);

  const currentEffMs = useCallback((): number => {
    const video = videoRef.current;
    const baseSec = video
      ? streamOffsetRef.current + video.currentTime
      : logicalTimeRef.current;
    return baseSec * 1000 - subtitleDelayRef.current;
  }, [videoRef]);

  const ensurePgsImage = useCallback(
    (url: string, onReady?: () => void): HTMLImageElement => {
      const cache = pgsImgCacheRef.current;
      const existing = cache.get(url);
      if (existing) {
        // 简单 LRU 刷新访问顺序
        cache.delete(url);
        cache.set(url, existing);
        return existing;
      }
      if (cache.size >= PGS_CACHE_MAX) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey !== undefined) {
          cache.delete(oldestKey);
        }
      }
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        onReady?.();
      };
      img.onerror = () => {
        cache.delete(url);
      };
      img.src = url;
      cache.set(url, img);
      return img;
    },
    [],
  );

  const prefetchUpcomingPgs = useCallback(
    (cues: readonly PlayerPgsCue[], effMs: number) => {
      let count = 0;
      for (const cue of cues) {
        if (cue.start_ms < effMs) continue;
        if (cue.start_ms > effMs + PGS_PREFETCH_WINDOW_MS) break;
        ensurePgsImage(cue.image_url);
        count += 1;
        if (count >= PGS_PREFETCH_MAX_COUNT) break;
      }
    },
    [ensurePgsImage],
  );

  const drawPgsAt = useCallback(
    (effMs: number) => {
      if (activeKindRef.current !== "pgs") return;
      const canvas = pgsCanvasRef.current;
      if (!canvas) return;

      const cues = pgsCuesRef.current;
      const active = findActivePgsCues(cues, effMs);
      prefetchUpcomingPgs(cues, effMs);

      const key = active.map((c) => c.image_url).join("|");
      if (key === pgsLastDrawnRef.current.key) {
        return;
      }

      if (active.length === 0) {
        clearPlayerCanvas(canvas);
        pgsLastDrawnRef.current = { key: "", maxEndMs: 0 };
        return;
      }

      const onImgReady = () => drawPgsAt(currentEffMs());
      const images = active.map((cue) => ensurePgsImage(cue.image_url, onImgReady));
      const allReady = images.every((img) => img.complete && img.naturalWidth > 0);
      if (!allReady) {
        // 关键：新帧尚未就绪时保持上一帧，杜绝 clearRect 导致白/黑闪烁；
        // 仅当上一帧已明显过期时才清空，避免失败请求一直滞留旧字幕。
        if (
          pgsLastDrawnRef.current.key !== "" &&
          effMs > pgsLastDrawnRef.current.maxEndMs + PGS_STALE_GRACE_MS
        ) {
          clearPlayerCanvas(canvas);
          pgsLastDrawnRef.current = { key: "", maxEndMs: 0 };
        }
        return;
      }

      const cw = active[0].canvas_width || 1920;
      const ch = active[0].canvas_height || 1080;
      drawPgsBitmaps(
        canvas,
        cw,
        ch,
        active.map((cue, i) => ({
          img: images[i],
          x: cue.x,
          y: cue.y,
          width: cue.width,
          height: cue.height,
        })),
      );
      pgsLastDrawnRef.current = {
        key,
        maxEndMs: Math.max(...active.map((c) => c.end_ms)),
      };
    },
    [currentEffMs, ensurePgsImage, prefetchUpcomingPgs],
  );

  // ASS / SSA: 由 JS 动态创建并销毁 <canvas>，依赖项不含 textContent，
  // 从而在部分窗口→全片升级时仅原地 setTrack，不拆毁画布引起闪烁。
  useEffect(() => {
    if (activeKind !== "ass" || !assContentRef.current) {
      if (jassubRef.current) {
        void jassubRef.current.destroy();
        jassubRef.current = null;
        jassubInitialContentRef.current = null;
      }
      return;
    }
    const video = videoRef.current;
    const host = assHostRef.current;
    if (!video || !host) {
      return;
    }

    const canvas = createPlayerCanvas("player-sub-ass-canvas", {
      position: "absolute",
      pointerEvents: "none",
    });
    host.appendChild(canvas);

    const initialContent = assContentRef.current;
    jassubInitialContentRef.current = initialContent;

    let cancelled = false;
    let instance: JASSUB | null = null;
    try {
      instance = new JASSUB({
        video,
        canvas,
        subContent: initialContent,
        fonts: [...fontUrlsRef.current],
        timeOffset: streamOffsetRef.current - subtitleDelayRef.current / 1000,
      });
      jassubRef.current = instance;
      void instance.ready
        .then(async () => {
          if (cancelled || jassubRef.current !== instance) {
            return;
          }
          await instance!.resize(true);
          if (video.videoWidth > 0 && video.videoHeight > 0) {
            await instance!.manualRender(
              {
                mediaTime: video.currentTime,
                width: video.videoWidth,
                height: video.videoHeight,
                expectedDisplayTime: performance.now(),
              },
              true,
            );
          }
        })
        .catch((err) => {
          if (!cancelled) {
            console.warn("[player] jassub ready/render failed:", err);
          }
        });
    } catch (err) {
      console.warn("[player] jassub init failed:", err);
      canvas.remove();
      instance = null;
    }

    return () => {
      cancelled = true;
      if (instance) {
        void instance.destroy();
        if (jassubRef.current === instance) {
          jassubRef.current = null;
          jassubInitialContentRef.current = null;
        }
      }
      canvas.remove();
    };
  }, [activeKind, fontUrlsKey, videoRef]);

  // ASS 内容变化（如首窗升级为全片字幕）时原地替换轨道，不重建画布
  useEffect(() => {
    const instance = jassubRef.current;
    if (activeKind !== "ass" || !textContent || !instance) {
      return;
    }
    if (jassubInitialContentRef.current === textContent) {
      return;
    }
    jassubInitialContentRef.current = textContent;
    let cancelled = false;
    void instance.ready
      .then(async () => {
        if (cancelled || jassubRef.current !== instance) return;
        await instance.renderer.setTrack(textContent);
        const video = videoRef.current;
        if (video && video.videoWidth > 0 && video.videoHeight > 0) {
          await instance.manualRender(
            {
              mediaTime: video.currentTime,
              width: video.videoWidth,
              height: video.videoHeight,
              expectedDisplayTime: performance.now(),
            },
            true,
          );
        }
      })
      .catch((err) => {
        if (!cancelled) {
          console.warn("[player] jassub setTrack failed:", err);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeKind, textContent, videoRef]);

  // 实时同步 ASS 时间偏移（暂停态立即重绘）
  useEffect(() => {
    const instance = jassubRef.current;
    if (!instance || activeKind !== "ass") {
      return;
    }
    instance.timeOffset = streamOffsetSec - subtitleDelayMs / 1000;
    const video = videoRef.current;
    if (video && video.paused && video.videoWidth > 0 && video.videoHeight > 0) {
      void instance.manualRender(
        {
          mediaTime: video.currentTime,
          width: video.videoWidth,
          height: video.videoHeight,
          expectedDisplayTime: performance.now(),
        },
        true,
      );
    }
  }, [activeKind, streamOffsetSec, subtitleDelayMs, videoRef]);

  // PGS：动态挂载/销毁 <canvas>（由 render/playerCanvas.ts 统一创建，满足 check:render 规则 ⑧）
  useEffect(() => {
    if (activeKind !== "pgs") {
      pgsCanvasRef.current = null;
      return;
    }
    const host = pgsHostRef.current;
    if (!host) return;
    const canvas = createPlayerCanvas("player-sub-canvas");
    host.appendChild(canvas);
    pgsCanvasRef.current = canvas;
    return () => {
      pgsCanvasRef.current = null;
      canvas.remove();
    };
  }, [activeKind]);

  // PGS：暂停/拖动/延迟变化时立即按传入逻辑时间绘制
  useEffect(() => {
    if (activeKind !== "pgs" || !visible) return;
    drawPgsAt(effectiveTimeSec * 1000);
  }, [activeKind, visible, sortedPgsCues, effectiveTimeSec, drawPgsAt]);

  // PGS：仅在可见且视频播放中启动 rAF；暂停/结束/隐藏时零空转并监听 seek/timeupdate 单次绘制
  useEffect(() => {
    if (activeKind !== "pgs" || !visible) {
      resetPlayerCanvas(pgsCanvasRef.current);
      return;
    }
    const video = videoRef.current;
    let rafId = 0;

    const stopRaf = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };
    const tick = () => {
      rafId = 0;
      if (!video || video.paused || video.ended) return;
      drawPgsAt(currentEffMs());
      rafId = window.requestAnimationFrame(tick);
    };
    const startRaf = () => {
      if (!rafId && video && !video.paused && !video.ended) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    const drawOnce = () => {
      drawPgsAt(currentEffMs());
    };

    if (video) {
      video.addEventListener("play", startRaf);
      video.addEventListener("pause", stopRaf);
      video.addEventListener("ended", stopRaf);
      video.addEventListener("seeked", drawOnce);
      if (!video.paused && !video.ended) {
        startRaf();
      } else {
        drawOnce();
      }
    }
    return () => {
      stopRaf();
      if (video) {
        video.removeEventListener("play", startRaf);
        video.removeEventListener("pause", stopRaf);
        video.removeEventListener("ended", stopRaf);
        video.removeEventListener("seeked", drawOnce);
      }
    };
  }, [activeKind, visible, videoRef, drawPgsAt, currentEffMs]);

  // PGS：仅在关闭或清空字幕时清画布与缓存；窗口→全量升级时仅重置 lastDrawn.key 以实现无缝原子替换
  useEffect(() => {
    pgsLastDrawnRef.current = { key: "", maxEndMs: 0 };
    if (activeKind !== "pgs" || pgsCues.length === 0 || !visible) {
      pgsImgCacheRef.current.clear();
      resetPlayerCanvas(pgsCanvasRef.current);
    }
  }, [activeKind, pgsCues, visible]);

  if (!activeKind) {
    return null;
  }

  const commonOpacity = Math.max(0.2, Math.min(1, subtitleOpacity / 100));
  const scaleFactor = Math.max(0.5, Math.min(2, subtitleScale / 100));
  const offsetTransform = `translateY(${-subtitleOffsetY}%)`;

  if (activeKind === "ass") {
    return (
      <div
        ref={assHostRef}
        className="player-sub-layer"
        style={{
          opacity: commonOpacity,
          transform: `${offsetTransform} scale(${scaleFactor})`,
          transformOrigin: "center bottom",
        }}
      />
    );
  }

  if (activeKind === "pgs") {
    return (
      <div
        ref={pgsHostRef}
        className="player-sub-layer"
        style={{
          opacity: commonOpacity,
          transform: `${offsetTransform} scale(${scaleFactor})`,
          transformOrigin: "center bottom",
        }}
      />
    );
  }

  if (activeTextLines.length === 0) {
    return null;
  }

  const bgAlpha = Math.max(0, Math.min(1, subtitleBgOpacity / 100));
  const textStyle: CSSProperties = {
    fontSize: `${(18 * scaleFactor).toFixed(1)}px`,
    opacity: commonOpacity,
    backgroundColor: `rgba(0, 0, 0, ${bgAlpha.toFixed(2)})`,
    transform: offsetTransform,
  };

  return (
    <div className="player-sub-layer player-sub-text-layer">
      <div className="player-sub-cue" style={textStyle}>
        {activeTextLines.map((line, i) => (
          <div key={i}>{line}</div>
        ))}
      </div>
    </div>
  );
}
