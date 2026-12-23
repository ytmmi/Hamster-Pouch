/**
 * 媒体播放器会话控制 Hook：
 * 承接本地 HTTP 流会话开/关、轨道探测、切音轨、负向音画偏移重连、Seek 防抖重载与转码兜底，
 * 将 `MediaPlayerPanel.tsx` 控制在安全行数内（守住 1200 行门禁）。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

import * as api from "../../shared/api";
import { errorTextOf } from "../../shared/api/response";
import {
  buildKeyframeProbeUrl,
  buildRemuxUrl,
  readMediaDurationMs,
  shouldDeferAutoPlay,
  shouldResetDurationForUrl,
} from "../shared/playerProgress";
import type {
  PlayerAudioTrack,
  PlayerMediaTracksResult,
  PlayerStreamSessionResult,
} from "../../shared/api/player";
import { resolvePlayerMediaSource } from "./playerActions";
import { probeBrowserDecodeCapability } from "./mediaCapabilities";
import type { PlayerDecodeMode, PlayerDeinterlaceMode } from "./playerSettings";
import type { Translate } from "../../i18n";

export interface UsePlayerSessionOptions {
  repoId: string | null;
  selectedFileId: string | null;
  selectedFileMediaType: string | null;
  videoRef: RefObject<HTMLVideoElement | null>;
  audioDelayMs: number;
  decodeMode: PlayerDecodeMode;
  deinterlace: PlayerDeinterlaceMode;
  captureFreezeFrame: () => void;
  resetSessionStates: () => void;
  onResetScrub: () => void;
  onDurationResolved: (ms: number) => void;
  onPositionReset: (ms: number) => void;
  onFreezeClear: () => void;
  resolveFallbackUrl: (repoId: string, fileId: string) => Promise<string>;
  status: (msg: string, level: "ok" | "error") => void;
  t: Translate;
}

function deintParamOf(mode: PlayerDeinterlaceMode): "0" | "1" | "bob" | "auto" {
  if (mode === "on") return "1";
  if (mode === "bob") return "bob";
  if (mode === "off") return "0";
  return "auto";
}

export function usePlayerSession({
  repoId,
  selectedFileId,
  selectedFileMediaType,
  videoRef,
  audioDelayMs,
  decodeMode,
  deinterlace,
  captureFreezeFrame,
  resetSessionStates,
  onResetScrub,
  onDurationResolved,
  onPositionReset,
  onFreezeClear,
  resolveFallbackUrl,
  status,
  t,
}: UsePlayerSessionOptions) {
  const clientIdRef = useRef<string>(`player-${Math.random().toString(36).slice(2, 10)}`);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const videoUrlRef = useRef<string | null>(null);
  videoUrlRef.current = videoUrl;

  const [session, setSession] = useState<PlayerStreamSessionResult | null>(null);
  const sessionRef = useRef<PlayerStreamSessionResult | null>(null);
  sessionRef.current = session;

  const [streamOffsetSec, setStreamOffsetSec] = useState(0);
  const streamOffsetRef = useRef(0);
  streamOffsetRef.current = streamOffsetSec;

  const [streamMode, setStreamMode] = useState<"direct" | "copy" | "transcode">("direct");
  const pendingSeekSecRef = useRef<number | null>(null);
  const seekTimerRef = useRef<number | null>(null);

  const [tracksInfo, setTracksInfo] = useState<PlayerMediaTracksResult | null>(null);
  const [tracksLoading, setTracksLoading] = useState(false);
  const [activeAudioIndex, setActiveAudioIndex] = useState(0);

  const busyRef = useRef(false);
  const autoPlayRef = useRef(false);
  const loadTokenRef = useRef(0);
  const tracksLoadingRef = useRef(false);
  const loadedFileIdRef = useRef<string | null>(null);
  const activeFileIdRef = useRef<string | null>(null);
  const appliedNegOffsetRef = useRef(0);
  const appliedDecodePrefsRef = useRef<{ decodeMode: PlayerDecodeMode; deinterlace: PlayerDeinterlaceMode }>({
    decodeMode,
    deinterlace,
  });

  const latestRef = useRef({
    repoId,
    selectedFileId,
    selectedFileMediaType,
    audioDelayMs,
    decodeMode,
    deinterlace,
    captureFreezeFrame,
    resetSessionStates,
    onResetScrub,
    onDurationResolved,
    onPositionReset,
    onFreezeClear,
    resolveFallbackUrl,
    status,
    t,
  });
  latestRef.current = {
    repoId,
    selectedFileId,
    selectedFileMediaType,
    audioDelayMs,
    decodeMode,
    deinterlace,
    captureFreezeFrame,
    resetSessionStates,
    onResetScrub,
    onDurationResolved,
    onPositionReset,
    onFreezeClear,
    resolveFallbackUrl,
    status,
    t,
  };

  const activeAudioTrack: PlayerAudioTrack | null = useMemo(() => {
    const list = tracksInfo?.audio_tracks ?? [];
    return list.find((a) => a.audio_index === activeAudioIndex) ?? list[0] ?? null;
  }, [tracksInfo, activeAudioIndex]);

  const cancelPendingSeek = useCallback(() => {
    if (seekTimerRef.current !== null) {
      window.clearTimeout(seekTimerRef.current);
      seekTimerRef.current = null;
    }
    appliedNegOffsetRef.current = 0;
  }, []);

  const loadSourceForFile = useCallback(
    async (fileId: string, autoplay: boolean) => {
      const ctx = latestRef.current;
      if (!ctx.repoId) {
        return;
      }
      if (autoplay && loadedFileIdRef.current === fileId) {
        if (tracksLoadingRef.current) {
          autoPlayRef.current = true;
          return;
        }
        const video = videoRef.current;
        if (videoUrlRef.current && video && streamOffsetRef.current === 0) {
          autoPlayRef.current = shouldDeferAutoPlay(video.readyState);
          if (video.readyState >= 1) video.currentTime = 0;
          void video.play().catch(() => undefined);
          ctx.status(ctx.t("player.playing"), "ok");
          return;
        }
      }
      const loadToken = ++loadTokenRef.current;
      busyRef.current = autoplay;
      autoPlayRef.current = autoplay;
      tracksLoadingRef.current = true;
      loadedFileIdRef.current = fileId;
      activeFileIdRef.current = fileId;
      cancelPendingSeek();
      ctx.resetSessionStates();
      setActiveAudioIndex(0);
      setStreamOffsetSec(0);
      setTracksLoading(true);
      setTracksInfo(null);
      setSession(null);

      try {
        const isAudioFile = ctx.selectedFileId === fileId && ctx.selectedFileMediaType === "audio";
        const resolved = await resolvePlayerMediaSource(
          ctx.repoId,
          fileId,
          clientIdRef.current,
          isAudioFile,
          (r, id) => ctx.resolveFallbackUrl(r, id),
        );
        if (loadTokenRef.current !== loadToken || loadedFileIdRef.current !== fileId) {
          return;
        }
        setSession(resolved.session);
        setTracksInfo(resolved.tracks);
        setActiveAudioIndex(resolved.defaultAudioIndex);
        appliedDecodePrefsRef.current = { decodeMode: ctx.decodeMode, deinterlace: ctx.deinterlace };
        let { nextUrl, nextMode } = resolved;
        const { nextDurationMs } = resolved;

        // 预判 WebView2 原生硬解能力与反交错需求（非音频且存在 remux 会话）
        if (!isAudioFile && resolved.session?.playback_mode === "remux") {
          const pv = resolved.tracks?.video_tracks[0];
          const cap = await probeBrowserDecodeCapability(pv);
          if (loadTokenRef.current !== loadToken || loadedFileIdRef.current !== fileId) {
            return;
          }
          const wantsDeint =
            ctx.deinterlace === "on" ||
            ctx.deinterlace === "bob" ||
            (ctx.deinterlace === "auto" && Boolean(pv?.is_interlaced));
          const wantsSwDecode = ctx.decodeMode === "sw";
          if (!cap.supported || wantsDeint || wantsSwDecode) {
            nextMode = "transcode";
            nextUrl = buildRemuxUrl(
              resolved.session.remux_url_template,
              resolved.defaultAudioIndex,
              0,
              "transcode",
              0,
              deintParamOf(ctx.deinterlace),
              ctx.decodeMode,
            );
          } else {
            nextUrl = buildRemuxUrl(
              resolved.session.remux_url_template,
              resolved.defaultAudioIndex,
              0,
              "copy",
              0,
              deintParamOf(ctx.deinterlace),
              ctx.decodeMode,
            );
          }
        }

        const shouldAutoPlay = autoplay || autoPlayRef.current;
        setStreamMode(nextMode);
        autoPlayRef.current = shouldAutoPlay;
        ctx.onResetScrub();
        ctx.onPositionReset(0);
        setStreamOffsetSec(0);
        if (!shouldResetDurationForUrl(nextUrl, videoUrlRef.current, Boolean(videoRef.current))) {
          const video = videoRef.current;
          const existingDuration = readMediaDurationMs(video?.duration ?? NaN);
          if (existingDuration !== null) {
            ctx.onDurationResolved(existingDuration);
          } else if (nextDurationMs > 0) {
            ctx.onDurationResolved(nextDurationMs);
          }
          if (shouldAutoPlay && video) {
            autoPlayRef.current = shouldDeferAutoPlay(video.readyState);
            if (video.readyState >= 1) video.currentTime = 0;
            void video.play().catch(() => undefined);
          } else {
            autoPlayRef.current = false;
          }
          if (shouldAutoPlay) ctx.status(ctx.t("player.playing"), "ok");
          return;
        }
        ctx.onDurationResolved(nextDurationMs);
        setVideoUrl(nextUrl);
        if (shouldAutoPlay) ctx.status(ctx.t("player.playing"), "ok");
      } catch (e) {
        if (loadTokenRef.current === loadToken && (autoplay || autoPlayRef.current)) {
          loadedFileIdRef.current = null;
          ctx.status(ctx.t("player.playFailed", { err: errorTextOf(ctx.t, e) }), "error");
        }
      } finally {
        if (loadTokenRef.current === loadToken) {
          tracksLoadingRef.current = false;
          setTracksLoading(false);
          busyRef.current = false;
        }
      }
    },
    [cancelPendingSeek, videoRef],
  );

  // 卸载时释放后台 FFmpeg 转封装会话
  useEffect(() => {
    const cid = clientIdRef.current;
    return () => {
      if (seekTimerRef.current !== null) {
        window.clearTimeout(seekTimerRef.current);
      }
      void api.playerCloseSession({ clientId: cid }).catch(() => undefined);
    };
  }, []);

  // 音轨切换（保持精确进度与播放/暂停态）
  const handleSelectAudio = useCallback(
    (audioIndex: number) => {
      const sess = sessionRef.current;
      const video = videoRef.current;
      if (!sess || sess.playback_mode !== "remux") {
        setActiveAudioIndex(audioIndex);
        return;
      }
      if (audioIndex === activeAudioIndex) {
        return;
      }
      latestRef.current.captureFreezeFrame();
      const targetSec = Math.max(0, streamOffsetRef.current + (video?.currentTime ?? 0));
      const wasPlaying = video ? !video.paused : false;
      setActiveAudioIndex(audioIndex);
      setStreamOffsetSec(targetSec);
      pendingSeekSecRef.current = 0;
      autoPlayRef.current = wasPlaying;
      const mode: "copy" | "transcode" = streamMode === "transcode" ? "transcode" : "copy";
      const aOffset = latestRef.current.audioDelayMs < 0 ? latestRef.current.audioDelayMs / 1000 : 0;
      setVideoUrl(
        buildRemuxUrl(
          sess.remux_url_template,
          audioIndex,
          targetSec,
          mode,
          aOffset,
          deintParamOf(latestRef.current.deinterlace),
          latestRef.current.decodeMode,
        ),
      );
      latestRef.current.status(latestRef.current.t("player.tracks.switchingAudio"), "ok");
    },
    [activeAudioIndex, streamMode, videoRef],
  );

  // 负向音画同步（音频提前）：remux 模式下防抖重载流并带入 -itsoffset
  useEffect(() => {
    const sess = sessionRef.current;
    const desiredNeg = audioDelayMs < 0 ? audioDelayMs / 1000 : 0;
    if (!sess || sess.playback_mode !== "remux" || desiredNeg === appliedNegOffsetRef.current) {
      return;
    }
    const timer = window.setTimeout(() => {
      const video = videoRef.current;
      const targetSec = Math.max(0, streamOffsetRef.current + (video?.currentTime ?? 0));
      const wasPlaying = video ? !video.paused : false;
      appliedNegOffsetRef.current = desiredNeg;
      latestRef.current.captureFreezeFrame();
      setStreamOffsetSec(targetSec);
      pendingSeekSecRef.current = 0;
      autoPlayRef.current = wasPlaying;
      const mode: "copy" | "transcode" = streamMode === "transcode" ? "transcode" : "copy";
      setVideoUrl(
        buildRemuxUrl(
          sess.remux_url_template,
          activeAudioIndex,
          targetSec,
          mode,
          desiredNeg,
          deintParamOf(latestRef.current.deinterlace),
          latestRef.current.decodeMode,
        ),
      );
    }, 300);
    return () => window.clearTimeout(timer);
  }, [audioDelayMs, activeAudioIndex, streamMode, videoRef]);

  // 实时切换解码策略 / 反交错：在当前逻辑位置无缝重载 remux 流，保持播放/暂停态
  useEffect(() => {
    const prev = appliedDecodePrefsRef.current;
    if (prev.decodeMode === decodeMode && prev.deinterlace === deinterlace) {
      return;
    }
    appliedDecodePrefsRef.current = { decodeMode, deinterlace };
    const sess = sessionRef.current;
    if (!sess || sess.playback_mode !== "remux" || !videoUrlRef.current) {
      return;
    }
    const video = videoRef.current;
    const targetSec = Math.max(0, streamOffsetRef.current + (video?.currentTime ?? 0));
    const wasPlaying = video ? !video.paused : false;
    const pv = tracksInfo?.video_tracks[0];
    const wantsDeint =
      deinterlace === "on" ||
      deinterlace === "bob" ||
      (deinterlace === "auto" && Boolean(pv?.is_interlaced));
    const wantsSw = decodeMode === "sw";
    const nextMode: "copy" | "transcode" = wantsDeint || wantsSw ? "transcode" : "copy";
    const aOffset = latestRef.current.audioDelayMs < 0 ? latestRef.current.audioDelayMs / 1000 : 0;

    latestRef.current.captureFreezeFrame();
    setStreamMode(nextMode);
    setStreamOffsetSec(targetSec);
    pendingSeekSecRef.current = 0;
    autoPlayRef.current = wasPlaying;
    setVideoUrl(
      buildRemuxUrl(
        sess.remux_url_template,
        activeAudioIndex,
        targetSec,
        nextMode,
        aOffset,
        deintParamOf(deinterlace),
        decodeMode,
      ),
    );
  }, [decodeMode, deinterlace, activeAudioIndex, tracksInfo, videoRef]);

  // 播放错误处理：remux copy 模式失败时自动回退 transcode 兜底
  const onVideoError = useCallback(() => {
    const sess = sessionRef.current;
    if (sess && streamMode === "copy") {
      if (seekTimerRef.current !== null) {
        window.clearTimeout(seekTimerRef.current);
        seekTimerRef.current = null;
      }
      const targetSec = Math.max(0, streamOffsetRef.current + (videoRef.current?.currentTime ?? 0));
      autoPlayRef.current = true;
      setStreamMode("transcode");
      setStreamOffsetSec(targetSec);
      const aOffset = latestRef.current.audioDelayMs < 0 ? latestRef.current.audioDelayMs / 1000 : 0;
      setVideoUrl(
        buildRemuxUrl(
          sess.remux_url_template,
          activeAudioIndex,
          targetSec,
          "transcode",
          aOffset,
          deintParamOf(latestRef.current.deinterlace),
          latestRef.current.decodeMode,
        ),
      );
      latestRef.current.status(latestRef.current.t("player.transcodeFallback"), "ok");
    }
  }, [activeAudioIndex, streamMode, videoRef]);

  // remux 模式防抖定位（返回 true 表示已接管，false 表示可直接设置 video.currentTime）
  const scheduleRemuxSeek = useCallback(
    (seconds: number): boolean => {
      const sess = sessionRef.current;
      const video = videoRef.current;
      if (!sess || sess.playback_mode !== "remux" || !video) {
        return false;
      }
      latestRef.current.onPositionReset(Math.round(seconds * 1000));
      if (seekTimerRef.current !== null) {
        window.clearTimeout(seekTimerRef.current);
      }
      const wasPlaying = !video.paused || autoPlayRef.current;
      seekTimerRef.current = window.setTimeout(() => {
        seekTimerRef.current = null;
        const mode: "copy" | "transcode" = streamMode === "transcode" ? "transcode" : "copy";
        const aOffset = latestRef.current.audioDelayMs < 0 ? latestRef.current.audioDelayMs / 1000 : 0;
        const deint = deintParamOf(latestRef.current.deinterlace);
        const hwdec = latestRef.current.decodeMode;

        const applySeek = (resolvedOffset: number) => {
          const nextUrl = buildRemuxUrl(
            sess.remux_url_template,
            activeAudioIndex,
            seconds,
            mode,
            aOffset,
            deint,
            hwdec,
          );
          if (nextUrl === videoUrlRef.current) {
            latestRef.current.onFreezeClear();
            if (wasPlaying) void videoRef.current?.play().catch(() => undefined);
            return;
          }
          latestRef.current.captureFreezeFrame();
          setStreamOffsetSec(resolvedOffset);
          autoPlayRef.current = wasPlaying;
          setVideoUrl(nextUrl);
        };

        // copy 模式下先查真实关键帧 PTS，避免拖进度条后字幕与时间轴偏移数秒
        if (mode === "copy" && seconds > 0) {
          const kfUrl = buildKeyframeProbeUrl(sess.remux_url_template, seconds);
          if (kfUrl) {
            void fetch(kfUrl)
              .then((r) => (r.ok ? r.json() : null))
              .then((data: { actual?: number } | null) => {
                const actual =
                  data && typeof data.actual === "number" && Number.isFinite(data.actual)
                    ? data.actual
                    : seconds;
                applySeek(actual);
              })
              .catch(() => applySeek(seconds));
            return;
          }
        }
        applySeek(seconds);
      }, 120);
      return true;
    },
    [activeAudioIndex, streamMode, videoRef],
  );

  const getLogicalTimeSec = useCallback(
    () => Math.max(0, streamOffsetRef.current + (videoRef.current?.currentTime ?? 0)),
    [videoRef],
  );

  return {
    clientIdRef,
    videoUrl,
    videoUrlRef,
    session,
    sessionRef,
    streamOffsetSec,
    streamOffsetRef,
    streamMode,
    pendingSeekSecRef,
    tracksInfo,
    tracksLoading,
    activeAudioIndex,
    activeAudioTrack,
    busyRef,
    autoPlayRef,
    loadedFileIdRef,
    activeFileIdRef,
    loadSourceForFile,
    handleSelectAudio,
    onVideoError,
    scheduleRemuxSeek,
    cancelPendingSeek,
    getLogicalTimeSec,
  };
}
