/** 媒体播放器面板 — DOM `<video>` + 本地 HTTP CORS 流 + MKV 多音轨/字幕/右侧参数侧栏/右键菜单。 */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type JSX } from "react";

import * as api from "../shared/api";
import { errorTextOf } from "../shared/api/response";
import { AudioWaveform } from "../shared/AudioWaveform";
import { resolveSourceUrl } from "../shared/mediaUrl";
import { VolumeIcon } from "./shared/icons";
import { MoreGridIcon } from "./shared/icons";
import {
  buildRemuxUrl,
  clampSeekSeconds,
  isSeekKey,
  readMediaDurationMs,
  shouldDeferAutoPlay,
  shouldResetDurationForUrl,
} from "./shared/playerProgress";
import { formatClock, formatMs } from "./shared/time";
import { clampVolume } from "./shared/volume";
import { useDismissableLayer } from "../menu/useDismissableLayer";
import { usePanelActivity } from "../shared/panelActivity";
import { usePanelFocusOnActivate } from "../shared/panelFocus";
import { usePanelSettingValue } from "../shared/settingValue";
import { publishSettingChanged } from "../core/settingChangeStore";
import { useApp } from "../core/AppContext";
import { usePlaybackStatsTracker } from "./shared/usePlaybackStatsTracker";
import { canStepPlayable, stepPlayable } from "./music/queueView";
import { usePlayableQueue } from "./playableQueue";
import {
  getPlayerPlayRequest,
  subscribePlayerPlay,
} from "../core/playerPlayStore";
import type { PanelRenderCtx } from "../core/panelRegistry";
import type {
  PlayerAudioTrack,
  PlayerMediaTracksResult,
  PlayerStreamSessionResult,
} from "../shared/api/player";
import {
  PLAYER_EQ_BANDS,
  aspectStyleOf,
  geometryTransformOf,
  normalizeRotation,
  videoEnhanceFilterOf,
  type PlayerRotation,
} from "./player/playerSettings";
import { usePlayerSettings } from "./player/usePlayerSettings";
import { usePlayerAudioGraph } from "./player/usePlayerAudioGraph";
import { usePlayerStats } from "./player/usePlayerStats";
import { PlayerSubtitleOverlay } from "./player/PlayerSubtitleOverlay";
import { TrackPopover } from "./player/TrackPopover";
import { PlayerOptionsRail } from "./player/PlayerOptionsRail";
import { PlayerPerformanceOsd } from "./player/PlayerPerformanceOsd";
import { PlayerContextMenu } from "./player/PlayerContextMenu";
import { PlayerSvgFilterDefs } from "./player/PlayerSvgFilter";
import { usePlayerFrameActions } from "./player/usePlayerFrameActions";
import { resolvePlayerMediaSource } from "./player/playerActions";
import { useSubtitleLoader } from "./player/useSubtitleLoader";
import { createPlayerCanvas, drawVideoFreezeFrame } from "../render/playerCanvas";

export interface MediaPlayerPanelProps {
  /** dockview 面板 API；独立窗口宿主传替身（恒为激活）。 */
  api: PanelRenderCtx["api"];
}

const PLAYER_AUTO_PAUSE_SETTING_KEY = "panel.player.autoPauseOnTabSwitch";
const PLAYER_VOLUME_SETTING_KEY = "panel.player.volume";
const PLAYER_VOLUME_DEFAULT = 100;
const STAGE_TAP_SLOP_PX = 6;
const SVG_FILTER_ID = "hp-player-svg-filter";

export function MediaPlayerPanel({ api: panelApi }: MediaPlayerPanelProps): JSX.Element {
  const app = useApp();
  const trackVideoPlayback = usePanelSettingValue("stats", "trackVideoPlayback", panelApi) !== false;
  const selectedIsAudio = app.selectedFile?.media_type === "audio";
  const playbackTracker = usePlaybackStatsTracker({
    repoId: app.repoId,
    fileId: app.selectedFile?.id ?? null,
    mediaType: selectedIsAudio ? "audio" : "video",
    enabled: selectedIsAudio ? true : trackVideoPlayback,
  });

  const settingsHandle = usePlayerSettings(panelApi);
  const pSettings = settingsHandle.settings;

  const clientIdRef = useRef<string>(`player-${Math.random().toString(36).slice(2, 10)}`);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const videoUrlRef = useRef<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const freezeHostRef = useRef<HTMLDivElement>(null);
  const freezeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const scrubbingRef = useRef(false);
  const scrubValueRef = useRef<number | null>(null);
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const [durationMs, setDurationMs] = useState(0);
  const [positionMs, setPositionMs] = useState(0);
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  const [videoDims, setVideoDims] = useState({ w: 0, h: 0 });
  const [freezeVisible, setFreezeVisible] = useState(false);

  // 本地流会话与轨道状态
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
  const [trackOpen, setTrackOpen] = useState(false);

  // 右侧「更多」侧栏状态（复用图书阅读器 160ms 双态挂载动画）
  const [railOpen, setRailOpen] = useState(false);
  const [railMounted, setRailMounted] = useState(false);

  // 右键菜单
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

  // 会话态（切文件重置）
  const [abLoop, setAbLoop] = useState<{ pointA: number | null; pointB: number | null; enabled: boolean }>({ pointA: null, pointB: null, enabled: false });
  const [audioDelayMs, setAudioDelayMs] = useState(0);
  const [subtitleDelayMs, setSubtitleDelayMs] = useState(0);
  const [rotation, setRotation] = useState<PlayerRotation>(0);
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);

  const autoPauseRef = useRef(true);
  const autoPauseLoadedRef = useRef(false);
  const wasVisibleRef = useRef(Boolean(panelApi.isVisible));
  const busyRef = useRef(false);
  const stagePressRef = useRef<{ id: number; x: number; y: number } | null>(null);
  const autoPlayRef = useRef(false);
  const loadTokenRef = useRef(0);
  const tracksLoadingRef = useRef(false);
  const loadedFileIdRef = useRef<string | null>(null);
  const activeFileIdRef = useRef<string | null>(null);
  const appRef = useRef(app);
  appRef.current = app;
  videoUrlRef.current = videoUrl;

  const storedVolume = usePanelSettingValue("player", "volume", panelApi);
  const [draftVolume, setDraftVolume] = useState<number | null>(null);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const volumeBoxRef = useRef<HTMLDivElement>(null);
  const volume = draftVolume ?? (typeof storedVolume === "number" ? clampVolume(storedVolume, PLAYER_VOLUME_DEFAULT) : PLAYER_VOLUME_DEFAULT);

  const getCurrentSec = useCallback(
    () => Math.max(0, streamOffsetRef.current + (videoRef.current?.currentTime ?? 0)),
    [],
  );

  const { customSubtitles, activeSubtitleId, subKind, subContent, subFontUrls, pgsCues, handleSelectSubtitle, handleImportSubtitle, resetSubtitles, reloadPgsWindowAt } = useSubtitleLoader({
    repoId: app.repoId,
    activeFileIdRef,
    getCurrentSec,
    status: app.status,
    t: app.t,
  });

  const allSubtitleTracks = useMemo(
    () => [...customSubtitles, ...(tracksInfo?.subtitle_tracks ?? [])],
    [customSubtitles, tracksInfo],
  );
  const activeAudioTrack: PlayerAudioTrack | null = useMemo(() => {
    const list = tracksInfo?.audio_tracks ?? [];
    return list.find((a) => a.audio_index === activeAudioIndex) ?? list[0] ?? null;
  }, [tracksInfo, activeAudioIndex]);

  const reloadAutoPauseSetting = useCallback(async () => {
    try {
      const result = await api.settingGet({ key: PLAYER_AUTO_PAUSE_SETTING_KEY });
      const value = result.value;
      autoPauseRef.current = !(value === false || value === "false");
    } catch {
      autoPauseRef.current = true;
    } finally {
      autoPauseLoadedRef.current = true;
    }
  }, []);

  const resetSessionStates = useCallback(() => {
    if (seekTimerRef.current !== null) {
      window.clearTimeout(seekTimerRef.current);
      seekTimerRef.current = null;
    }
    setAbLoop({ pointA: null, pointB: null, enabled: false });
    setAudioDelayMs(0);
    appliedNegOffsetRef.current = 0;
    setSubtitleDelayMs(0);
    setRotation(0);
    setFlipH(false);
    setFlipV(false);
    resetSubtitles();
    setActiveAudioIndex(0);
    setStreamOffsetSec(0);
    setVideoDims({ w: 0, h: 0 });
    setFreezeVisible(false);
  }, [resetSubtitles]);

  const captureFreezeFrame = useCallback(() => {
    const video = videoRef.current;
    const canvas = freezeCanvasRef.current;
    if (!video || !canvas) {
      return;
    }
    if (drawVideoFreezeFrame(canvas, video)) {
      setFreezeVisible(true);
    }
  }, []);

  const loadSourceForFile = useCallback(
    async (fileId: string, autoplay: boolean) => {
      const ctx = appRef.current;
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
      resetSessionStates();
      setTracksLoading(true);
      setTracksInfo(null);
      setSession(null);

      try {
        const isAudioFile = ctx.selectedFile?.id === fileId && ctx.selectedFile.media_type === "audio";
        const resolved = await resolvePlayerMediaSource(ctx.repoId, fileId, clientIdRef.current, isAudioFile, (r, id) => resolveSourceUrl(r, id));
        if (loadTokenRef.current !== loadToken || loadedFileIdRef.current !== fileId) {
          return;
        }
        setSession(resolved.session);
        setTracksInfo(resolved.tracks);
        setActiveAudioIndex(resolved.defaultAudioIndex);
        const { nextUrl, nextMode, nextDurationMs } = resolved;
        const shouldAutoPlay = autoplay || autoPlayRef.current;
        setStreamMode(nextMode);
        autoPlayRef.current = shouldAutoPlay;
        scrubbingRef.current = false;
        scrubValueRef.current = null;
        setPositionMs(0);
        setScrubMs(null);
        setStreamOffsetSec(0);
        if (!shouldResetDurationForUrl(nextUrl, videoUrlRef.current, Boolean(videoRef.current))) {
          const video = videoRef.current;
          const existingDuration = readMediaDurationMs(video?.duration ?? NaN);
          if (existingDuration !== null) {
            setDurationMs(existingDuration);
          } else if (nextDurationMs > 0) {
            setDurationMs(nextDurationMs);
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
        setDurationMs(nextDurationMs);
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
    [resetSessionStates],
  );

  const loadAndPlay = useCallback(
    async (fileId: string) => {
      await loadSourceForFile(fileId, true);
    },
    [loadSourceForFile],
  );

  const playSelected = useCallback(async () => {
    const file = app.selectedFile;
    if (!app.repoId || !file) {
      app.status(app.t("player.selectFileFirst"), "error");
      return;
    }
    if (file.media_type !== "video" && file.media_type !== "audio") {
      app.status(app.t("player.selectFileFirst"), "error");
      return;
    }
    await loadAndPlay(file.id);
  }, [app, loadAndPlay]);

  const queue = usePlayableQueue(app, panelApi, "any");
  const canStepByKeyboard = app.selectedFile?.media_type === "video";

  const stepTrack = useCallback(
    (delta: number) => {
      const next = stepPlayable(queue.files, queue.index, delta, "video");
      if (next < 0) {
        return;
      }
      const file = queue.files[next];
      app.setSelectedIds(new Set([file.id]));
      app.setSelectedFile(file);
      void loadAndPlay(file.id);
    },
    [app, loadAndPlay, queue.files, queue.index],
  );

  const handleStageClick = useCallback(async () => {
    // 决策 A2：侧栏展开时单击画面优先仅收起侧栏，不暂停播放。
    if (railOpen) {
      setRailOpen(false);
      return;
    }
    if (busyRef.current) {
      return;
    }
    const video = videoRef.current;
    if (video) {
      if (video.paused) {
        void video.play().catch(() => undefined);
      } else {
        video.pause();
      }
      return;
    }
    await playSelected();
  }, [playSelected, railOpen]);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) {
        return;
      }
      if (event.key === "Escape" && railOpen && !document.fullscreenElement) {
        event.preventDefault();
        setRailOpen(false);
        return;
      }
      if (event.key === " " && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        void handleStageClick();
        return;
      }
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void handleCaptureFrameRef.current();
        return;
      }
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "c") {
        event.preventDefault();
        void handleCopyFrameRef.current();
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
        return;
      }
      if (!canStepByKeyboard) {
        return;
      }
      if (!canStepPlayable(queue.files, queue.index, event.key === "ArrowLeft" ? -1 : 1, "video")) {
        return;
      }
      event.preventDefault();
      stepTrack(event.key === "ArrowLeft" ? -1 : 1);
    },
    [canStepByKeyboard, handleStageClick, queue.files, queue.index, railOpen, stepTrack],
  );

  const onStagePointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    stagePressRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  }, []);

  const onStagePointerUp = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const press = stagePressRef.current;
      stagePressRef.current = null;
      if (!press || press.id !== event.pointerId || event.button !== 0) {
        return;
      }
      const moved = Math.abs(event.clientX - press.x) + Math.abs(event.clientY - press.y);
      if (moved > STAGE_TAP_SLOP_PX) {
        return;
      }
      void handleStageClick();
    },
    [handleStageClick],
  );

  const onStagePointerCancel = useCallback(() => {
    stagePressRef.current = null;
  }, []);

  // 播放请求（蓝图双击）
  useEffect(() => {
    const initial = getPlayerPlayRequest();
    if (initial) {
      void loadAndPlay(initial.fileId);
    }
    return subscribePlayerPlay(() => {
      const request = getPlayerPlayRequest();
      if (request) {
        void loadAndPlay(request.fileId);
      }
    });
  }, [loadAndPlay]);

  // 选中变化 → 预载元数据（不出声）
  useEffect(() => {
    const file = app.selectedFile;
    if (!app.repoId || !file) {
      return;
    }
    if (loadedFileIdRef.current === file.id) {
      return;
    }
    void loadSourceForFile(file.id, false);
  }, [app.repoId, app.selectedFile, loadSourceForFile]);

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

  // 冻结帧画布通过 render/playerCanvas.ts 统一创建（满足 check:render 规则 ⑧）
  useEffect(() => {
    const host = freezeHostRef.current;
    if (!host) return;
    const canvas = createPlayerCanvas("", {
      width: "100%",
      height: "100%",
      objectFit: "contain",
      display: "block",
    });
    host.appendChild(canvas);
    freezeCanvasRef.current = canvas;
    return () => {
      freezeCanvasRef.current = null;
      canvas.remove();
    };
  }, []);

  // 侧栏 160ms 进退场动画挂载管理
  useEffect(() => {
    if (railOpen) {
      setRailMounted(true);
      return;
    }
    const timer = window.setTimeout(() => setRailMounted(false), 160);
    return () => window.clearTimeout(timer);
  }, [railOpen]);

  // 监听舞台尺寸（用于 90°/270° 旋转等比缩放防裁切）
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") {
      return;
    }
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) {
        setStageSize({ w: rect.width, h: rect.height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 面板可见性 → 切标签自动暂停（D171：失焦不暂停，只看 isVisible）
  useEffect(() => {
    void reloadAutoPauseSetting();
  }, [reloadAutoPauseSetting]);
  usePanelActivity(panelApi, ({ isVisible }) => {
    const prevVisible = wasVisibleRef.current;
    wasVisibleRef.current = isVisible;
    if (isVisible) {
      void reloadAutoPauseSetting();
    } else if (prevVisible && autoPauseLoadedRef.current && autoPauseRef.current) {
      videoRef.current?.pause();
    }
  });

  usePanelFocusOnActivate(panelApi, rootRef);

  // 音量与倍速落到元素上
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = volume / 100;
    video.muted = volume === 0;
  }, [volume, videoUrl]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.playbackRate = pSettings.playbackRate;
  }, [pSettings.playbackRate, videoUrl]);

  // Web Audio 图谱（默认旁路零开销）
  const eqBandsDb = useMemo(
    () => PLAYER_EQ_BANDS.map((b) => pSettings[b.key]),
    [pSettings],
  );
  usePlayerAudioGraph({
    videoRef,
    mediaKey: videoUrl,
    volumeGainPercent: pSettings.volumeGain,
    eqEnabled: pSettings.eqEnabled,
    eqBandsDb,
    audioDelayMs,
  });

  // 实时性能统计（仅在 OSD 开启或侧栏信息分组展开时采样）
  const statsActive = pSettings.showPerformanceOsd || (railOpen && settingsHandle.railSections.stats);
  const runtimeStats = usePlayerStats(videoRef, statsActive, videoUrl);

  useDismissableLayer({
    active: volumeOpen,
    ownRef: volumeBoxRef,
    onDismiss: () => setVolumeOpen(false),
  });

  const commitVolume = useCallback((value: number) => {
    const next = clampVolume(value, PLAYER_VOLUME_DEFAULT);
    setDraftVolume(null);
    void api
      .settingSet({ key: PLAYER_VOLUME_SETTING_KEY, value: next })
      .then(() => publishSettingChanged(PLAYER_VOLUME_SETTING_KEY))
      .catch(() => undefined);
  }, []);

  const onVolumeInput = (value: number) => {
    setDraftVolume(clampVolume(value, PLAYER_VOLUME_DEFAULT));
  };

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
      captureFreezeFrame();
      const targetSec = Math.max(0, streamOffsetRef.current + (video?.currentTime ?? 0));
      const wasPlaying = video ? !video.paused : false;
      setActiveAudioIndex(audioIndex);
      setStreamOffsetSec(targetSec);
      pendingSeekSecRef.current = 0;
      autoPlayRef.current = wasPlaying;
      const mode: "copy" | "transcode" = streamMode === "transcode" ? "transcode" : "copy";
      const aOffset = audioDelayMs < 0 ? audioDelayMs / 1000 : 0;
      setVideoUrl(buildRemuxUrl(sess.remux_url_template, audioIndex, targetSec, mode, aOffset));
      appRef.current.status(appRef.current.t("player.tracks.switchingAudio"), "ok");
    },
    [activeAudioIndex, audioDelayMs, captureFreezeFrame, streamMode],
  );

  // 负向音画同步（音频提前）：remux 模式下防抖重载流并带入 -itsoffset
  const appliedNegOffsetRef = useRef(0);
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
      captureFreezeFrame();
      setStreamOffsetSec(targetSec);
      pendingSeekSecRef.current = 0;
      autoPlayRef.current = wasPlaying;
      const mode: "copy" | "transcode" = streamMode === "transcode" ? "transcode" : "copy";
      setVideoUrl(buildRemuxUrl(sess.remux_url_template, activeAudioIndex, targetSec, mode, desiredNeg));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [audioDelayMs, activeAudioIndex, captureFreezeFrame, streamMode]);

  // 播放错误处理：remux copy 模式失败时自动回退 transcode 兜底
  const onVideoError = () => {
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
      const aOffset = audioDelayMs < 0 ? audioDelayMs / 1000 : 0;
      setVideoUrl(buildRemuxUrl(sess.remux_url_template, activeAudioIndex, targetSec, "transcode", aOffset));
      appRef.current.status(appRef.current.t("player.transcodeFallback"), "ok");
    }
  };

  const syncDuration = () => {
    const video = videoRef.current;
    if (!video) return;
    const probedMs = tracksInfo?.duration_ms ?? sessionRef.current?.duration_ms ?? 0;
    if (probedMs > 0) {
      setDurationMs(probedMs);
      return;
    }
    const nextDuration = readMediaDurationMs(video.duration);
    if (nextDuration !== null) {
      setDurationMs(nextDuration);
    }
  };

  const onLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    syncDuration();
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      setVideoDims({ w: video.videoWidth, h: video.videoHeight });
    }
    video.playbackRate = pSettings.playbackRate;
    if (pendingSeekSecRef.current !== null) {
      video.currentTime = pendingSeekSecRef.current;
      pendingSeekSecRef.current = null;
    }
    if (autoPlayRef.current) {
      autoPlayRef.current = false;
      if (streamOffsetRef.current === 0) {
        video.currentTime = 0;
      }
      void video.play().catch(() => undefined);
    }
  };

  const onFrameReady = () => {
    setFreezeVisible(false);
  };

  const onTimeUpdate = () => {
    const video = videoRef.current;
    if (video && !scrubbingRef.current) {
      const logicalMs = Math.round((streamOffsetRef.current + video.currentTime) * 1000);
      setPositionMs(logicalMs);
      // A-B 循环检查
      if (
        abLoop.enabled &&
        abLoop.pointA !== null &&
        abLoop.pointB !== null &&
        abLoop.pointB > abLoop.pointA &&
        logicalMs / 1000 >= abLoop.pointB
      ) {
        commitSeek(abLoop.pointA * 1000);
      }
    }
  };

  const onSeeked = () => {
    const video = videoRef.current;
    if (video && !scrubbingRef.current) {
      setPositionMs(Math.round((streamOffsetRef.current + video.currentTime) * 1000));
    }
  };

  const onEnded = () => {
    playbackTracker.onEnded();
    const video = videoRef.current;
    if (!video) {
      return;
    }
    video.currentTime = 0;
    video.pause();
    setPositionMs(0);
  };

  const commitSeek = useCallback(
    (ms: number) => {
      const video = videoRef.current;
      if (!video) {
        return;
      }
      const sess = sessionRef.current;
      const totalSec = durationMs > 0 ? durationMs / 1000 : video.duration;
      const seconds = clampSeekSeconds(ms, totalSec);
      if (seconds === null) {
        return;
      }
      reloadPgsWindowAt(seconds);
      if (sess && sess.playback_mode === "remux") {
        setPositionMs(Math.round(seconds * 1000));
        if (seekTimerRef.current !== null) {
          window.clearTimeout(seekTimerRef.current);
        }
        const wasPlaying = !video.paused || autoPlayRef.current;
        seekTimerRef.current = window.setTimeout(() => {
          seekTimerRef.current = null;
          const mode: "copy" | "transcode" = streamMode === "transcode" ? "transcode" : "copy";
          const aOffset = audioDelayMs < 0 ? audioDelayMs / 1000 : 0;
          const nextUrl = buildRemuxUrl(sess.remux_url_template, activeAudioIndex, seconds, mode, aOffset);
          if (nextUrl === videoUrlRef.current) {
            setFreezeVisible(false);
            if (wasPlaying) void videoRef.current?.play().catch(() => undefined);
            return;
          }
          captureFreezeFrame();
          setStreamOffsetSec(seconds);
          autoPlayRef.current = wasPlaying;
          setVideoUrl(nextUrl);
        }, 120);
        return;
      }
      video.currentTime = seconds;
      setPositionMs(Math.round(seconds * 1000));
    },
    [activeAudioIndex, audioDelayMs, captureFreezeFrame, durationMs, reloadPgsWindowAt, streamMode],
  );

  const onScrub = (value: number) => {
    scrubbingRef.current = true;
    scrubValueRef.current = value;
    setScrubMs(value);
  };

  const onScrubCommit = (value: number) => {
    scrubbingRef.current = false;
    scrubValueRef.current = null;
    setScrubMs(null);
    commitSeek(value);
  };

  const commitSeekRef = useRef(commitSeek);
  commitSeekRef.current = commitSeek;
  useEffect(() => {
    const finishScrub = () => {
      if (!scrubbingRef.current) return;
      const value = scrubValueRef.current;
      scrubbingRef.current = false;
      scrubValueRef.current = null;
      setScrubMs(null);
      if (value !== null) commitSeekRef.current(value);
    };
    const cancelScrub = () => {
      if (!scrubbingRef.current) return;
      scrubbingRef.current = false;
      scrubValueRef.current = null;
      setScrubMs(null);
    };
    window.addEventListener("pointerup", finishScrub);
    window.addEventListener("mouseup", finishScrub);
    window.addEventListener("touchend", finishScrub);
    window.addEventListener("pointercancel", cancelScrub);
    return () => {
      window.removeEventListener("pointerup", finishScrub);
      window.removeEventListener("mouseup", finishScrub);
      window.removeEventListener("touchend", finishScrub);
      window.removeEventListener("pointercancel", cancelScrub);
    };
  }, []);

  // 几何与视频增强（100% GPU）
  const enhanceFilter = useMemo(
    () =>
      videoEnhanceFilterOf(
        pSettings.videoEnhanceEnabled,
        {
          brightness: pSettings.brightness,
          contrast: pSettings.contrast,
          saturation: pSettings.saturation,
          hue: pSettings.hue,
          gamma: pSettings.gamma,
          sharpen: pSettings.sharpen,
        },
        SVG_FILTER_ID,
      ),
    [pSettings],
  );

  const aspectStyle = useMemo(() => aspectStyleOf(pSettings.aspectRatio), [pSettings.aspectRatio]);
  const videoTransform = useMemo(
    () =>
      geometryTransformOf(
        rotation,
        flipH,
        flipV,
        stageSize.w,
        stageSize.h,
        videoDims.w || tracksInfo?.video_tracks[0]?.width || 0,
        videoDims.h || tracksInfo?.video_tracks[0]?.height || 0,
      ),
    [rotation, flipH, flipV, stageSize.w, stageSize.h, videoDims.w, videoDims.h, tracksInfo],
  );

  const videoInlineStyle: CSSProperties = {
    objectFit: aspectStyle.objectFit,
    ...(aspectStyle.aspectRatio ? { aspectRatio: aspectStyle.aspectRatio } : {}),
    transform: videoTransform,
    filter: enhanceFilter.cssFilter,
  };

  const displayPosition = scrubMs ?? positionMs;
  const logicalTimeSec = displayPosition / 1000;
  const seekable = Boolean(videoUrl) && durationMs > 0;
  const isAudio = app.selectedFile?.media_type === "audio";

  // 截图与文件操作（决策 A4）
  const { handleCaptureFrame, handleCopyFrame, handleCopyPath, handleReveal } =
    usePlayerFrameActions({
      repoId: app.repoId,
      selectedFile: app.selectedFile,
      videoRef,
      logicalTimeSec,
      rotation,
      flipH,
      flipV,
      cssFilter: enhanceFilter.cssFilter,
      status: app.status,
      t: app.t,
    });
  const handleCaptureFrameRef = useRef(handleCaptureFrame);
  handleCaptureFrameRef.current = handleCaptureFrame;
  const handleCopyFrameRef = useRef(handleCopyFrame);
  handleCopyFrameRef.current = handleCopyFrame;

  const handleSetPointA = useCallback(() => {
    setAbLoop((s) => ({ ...s, pointA: logicalTimeSec }));
  }, [logicalTimeSec]);
  const handleSetPointB = useCallback(() => {
    setAbLoop((s) =>
      s.pointA !== null && logicalTimeSec < s.pointA
        ? { pointA: logicalTimeSec, pointB: s.pointA, enabled: true }
        : { ...s, pointB: logicalTimeSec, enabled: s.pointA !== null },
    );
  }, [logicalTimeSec]);
  const handleToggleAbLoop = useCallback(() => setAbLoop((s) => ({ ...s, enabled: !s.enabled })), []);
  const handleClearAbLoop = useCallback(() => setAbLoop({ pointA: null, pointB: null, enabled: false }), []);
  const handleToggleFlipH = useCallback(() => setFlipH((v) => !v), []);
  const handleToggleFlipV = useCallback(() => setFlipV((v) => !v), []);
  const handleResetGeometry = useCallback(() => {
    setRotation(0);
    setFlipH(false);
    setFlipV(false);
  }, []);

  const decodeLabel =
    streamMode === "transcode"
      ? `${app.t("player.stats.decodeTranscode")} (${session?.hwaccel_backend ?? "none"})`
      : streamMode === "copy"
        ? app.t("player.stats.decodeRemuxCopy")
        : app.t("player.stats.decodeDirect");

  const showRail = railOpen || railMounted;
  const railClosing = !railOpen && railMounted;

  return (
    <div
      ref={rootRef}
      className="panel player-panel"
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if ((event.target as HTMLElement).closest("button, input, select, textarea")) return;
        rootRef.current?.focus({ preventScroll: true });
      }}
    >
      <PlayerSvgFilterDefs
        filterId={SVG_FILTER_ID}
        needsSvgFilter={enhanceFilter.needsSvgFilter}
        gammaEnabled={pSettings.gamma !== 100}
        gammaExponent={enhanceFilter.gammaExponent}
        sharpenEnabled={pSettings.sharpen > 0}
        sharpenKernel={enhanceFilter.sharpenKernel}
      />

      {/* 顶栏：对齐图书阅读器 .br-top，右侧放同款「更多」按钮 */}
      <div className="br-top player-top">
        <div className="br-top-title viewer-info">
          <span>{app.selectedFile?.relative_path ?? app.t("common.noSelection")}</span>
          <span className="dim">{app.selectedFile?.media_type ?? "—"}</span>
        </div>
        <div className="br-more">
          <button
            type="button"
            className={`br-btn br-more-btn${railOpen ? " br-more-btn-active" : ""}`}
            aria-label={app.t("player.more")}
            aria-expanded={railOpen}
            title={app.t("player.more")}
            onClick={() => setRailOpen((openState) => !openState)}
          >
            <MoreGridIcon />
          </button>
        </div>
      </div>

      {/* 主体：舞台 + 右侧覆盖参数侧栏（底部停在控制栏上方，决策 A3） */}
      <div className="player-body">
        <div
          ref={stageRef}
          className="player-stage"
          data-stage={isAudio ? "audio" : "video"}
          onPointerDown={onStagePointerDown}
          onPointerUp={onStagePointerUp}
          onPointerCancel={onStagePointerCancel}
          onContextMenu={(event) => {
            event.preventDefault();
            setContextMenu({ x: event.clientX, y: event.clientY });
          }}
        >
          {videoUrl ? (
            <video
              ref={videoRef}
              className={isAudio ? "player-video is-audio" : "player-video"}
              style={isAudio ? undefined : videoInlineStyle}
              src={videoUrl}
              crossOrigin={session ? "anonymous" : undefined}
              preload={streamMode === "direct" ? "metadata" : "auto"}
              playsInline
              onLoadedMetadata={onLoadedMetadata}
              onLoadedData={onFrameReady}
              onPlaying={onFrameReady}
              onDurationChange={syncDuration}
              onTimeUpdate={onTimeUpdate}
              onSeeked={onSeeked}
              onEnded={onEnded}
              onError={onVideoError}
              onPlay={playbackTracker.onPlay}
              onPause={playbackTracker.onPause}
              aria-label={app.t("player.progress")}
            />
          ) : (
            <div className="player-surface" />
          )}

          {/* 切音轨/Seek 期间冻结前一帧，消除黑闪 */}
          <div
            ref={freezeHostRef}
            className={`player-freeze-canvas${freezeVisible ? " is-visible" : ""}`}
            style={isAudio ? undefined : videoInlineStyle}
            aria-hidden="true"
          />

          {/* 字幕叠加层（仅视频） */}
          {!isAudio && videoUrl && (
            <PlayerSubtitleOverlay
              videoRef={videoRef}
              activeKind={subKind}
              textContent={subContent}
              fontUrls={subFontUrls}
              pgsCues={pgsCues}
              logicalTimeSec={logicalTimeSec}
              subtitleDelayMs={subtitleDelayMs}
              subtitleScale={pSettings.subtitleScale}
              subtitleOffsetY={pSettings.subtitleOffsetY}
              subtitleOpacity={pSettings.subtitleOpacity}
              subtitleBgOpacity={pSettings.subtitleBgOpacity}
              streamOffsetSec={streamOffsetSec}
            />
          )}

          {/* 性能统计 OSD */}
          {!isAudio && (
            <PlayerPerformanceOsd
              visible={pSettings.showPerformanceOsd}
              stats={runtimeStats}
              formatName={tracksInfo?.format_name}
              videoCodec={tracksInfo?.video_tracks[0]?.codec}
              bitDepth={tracksInfo?.video_tracks[0]?.bit_depth}
              audioCodec={activeAudioTrack?.codec}
              bitRate={tracksInfo?.bit_rate}
              decodeLabel={decodeLabel}
              t={app.t}
            />
          )}

          {/* 音频波形（D115） */}
          {isAudio && videoUrl && app.selectedFile && (
            <AudioWaveform
              repoId={app.repoId ?? ""}
              fileId={app.selectedFile.id}
              durationMs={durationMs > 0 ? durationMs : null}
              positionMs={displayPosition}
              onSeek={(seconds) => commitSeek(seconds * 1000)}
              onTap={() => void handleStageClick()}
              className="player-wave"
              t={app.t}
            />
          )}
        </div>

        {/* 右侧分组可折叠侧栏（严格复用图书阅读器 .br-rail.br-rail-right 视觉体系） */}
        {showRail && (
          <PlayerOptionsRail
            closing={railClosing}
            onClose={() => setRailOpen(false)}
            theme={app.theme}
            handle={settingsHandle}
            abLoop={abLoop}
            onSetPointA={handleSetPointA}
            onSetPointB={handleSetPointB}
            onToggleAbLoop={handleToggleAbLoop}
            onClearAbLoop={handleClearAbLoop}
            audioDelayMs={audioDelayMs}
            onAudioDelayChange={setAudioDelayMs}
            subtitleDelayMs={subtitleDelayMs}
            onSubtitleDelayChange={setSubtitleDelayMs}
            rotation={rotation}
            onRotationChange={setRotation}
            flipH={flipH}
            flipV={flipV}
            onToggleFlipH={handleToggleFlipH}
            onToggleFlipV={handleToggleFlipV}
            onResetGeometry={handleResetGeometry}
            activeSubtitleKind={subKind}
            tracksInfo={tracksInfo}
            activeAudioTrack={activeAudioTrack}
            decodeLabel={decodeLabel}
            stats={runtimeStats}
            t={app.t}
          />
        )}
      </div>

      {/* 底部控制栏 */}
      <div className="player-progress">
        <span className="player-time mono">{formatClock(displayPosition)}</span>
        <input
          className="player-progress-bar"
          type="range"
          min={0}
          max={durationMs > 0 ? durationMs : 1}
          step={100}
          value={Math.min(displayPosition, durationMs > 0 ? durationMs : 1)}
          disabled={!seekable}
          onChange={(e) => onScrub(Number(e.target.value))}
          onMouseUp={(e) => {
            if (scrubbingRef.current) {
              onScrubCommit(Number((e.target as HTMLInputElement).value));
            }
          }}
          onTouchEnd={(e) => {
            if (scrubbingRef.current) {
              onScrubCommit(Number((e.target as HTMLInputElement).value));
            }
          }}
          onKeyUp={(e) => {
            if (isSeekKey(e.key) && scrubbingRef.current) {
              onScrubCommit(Number((e.target as HTMLInputElement).value));
            }
          }}
          aria-label={app.t("player.progress")}
        />
        <span className="player-time mono">{formatMs(durationMs)}</span>

        {/* 「语言和字幕」按钮：严格位于音量图标左侧 */}
        <TrackPopover
          open={trackOpen}
          onToggle={() => setTrackOpen((v) => !v)}
          onClose={() => setTrackOpen(false)}
          disabled={isAudio || !app.selectedFile}
          loading={tracksLoading}
          audioTracks={tracksInfo?.audio_tracks ?? []}
          activeAudioIndex={activeAudioIndex}
          onSelectAudio={(idx) => void handleSelectAudio(idx)}
          subtitleTracks={allSubtitleTracks}
          activeSubtitleId={activeSubtitleId}
          onSelectSubtitle={(track) => void handleSelectSubtitle(track)}
          onImportSubtitle={() => void handleImportSubtitle()}
          t={app.t}
        />

        {/* 音量（D142） */}
        <div className="player-volume" ref={volumeBoxRef}>
          <button
            type="button"
            className={`player-volume-btn${volumeOpen ? " is-open" : ""}`}
            tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setVolumeOpen((openState) => !openState)}
            aria-label={app.t("player.volume")}
            aria-expanded={volumeOpen}
          >
            <VolumeIcon volume={volume} />
          </button>
          {volumeOpen && (
            <div className="player-volume-pop">
              <input
                className="player-volume-slider"
                type="range"
                min={0}
                max={100}
                step={1}
                value={volume}
                onChange={(e) => onVolumeInput(Number(e.target.value))}
                onMouseUp={(e) => commitVolume(Number((e.target as HTMLInputElement).value))}
                onTouchEnd={(e) => commitVolume(Number((e.target as HTMLInputElement).value))}
                onKeyUp={(e) => commitVolume(Number((e.target as HTMLInputElement).value))}
                aria-label={app.t("player.volume")}
              />
              <span className="player-volume-value mono">{volume}</span>
            </div>
          )}
        </div>
      </div>

      {/* 重构后的自定义右键菜单 */}
      <PlayerContextMenu
        menu={contextMenu}
        onClose={() => setContextMenu(null)}
        paused={videoRef.current?.paused ?? true}
        onTogglePlay={() => void handleStageClick()}
        playbackRate={pSettings.playbackRate}
        onSetSpeed={(rate) => settingsHandle.update("playbackRate", rate)}
        abEnabled={abLoop.enabled}
        hasAbPoints={abLoop.pointA !== null && abLoop.pointB !== null}
        onSetPointA={handleSetPointA}
        onSetPointB={handleSetPointB}
        onToggleAb={handleToggleAbLoop}
        onClearAb={handleClearAbLoop}
        aspectRatio={pSettings.aspectRatio}
        onSetAspectRatio={(r) => settingsHandle.update("aspectRatio", r)}
        onRotateCW={() => setRotation((d) => normalizeRotation(d + 90))}
        onRotateCCW={() => setRotation((d) => normalizeRotation(d - 90))}
        onToggleFlipH={handleToggleFlipH}
        onToggleFlipV={handleToggleFlipV}
        onResetGeometry={handleResetGeometry}
        audioTracks={tracksInfo?.audio_tracks ?? []}
        activeAudioIndex={activeAudioIndex}
        onSelectAudio={(idx) => void handleSelectAudio(idx)}
        subtitleTracks={allSubtitleTracks}
        activeSubtitleId={activeSubtitleId}
        onSelectSubtitle={(track) => void handleSelectSubtitle(track)}
        onImportSubtitle={() => void handleImportSubtitle()}
        onCaptureFrame={() => void handleCaptureFrame()}
        onCopyFrame={() => void handleCopyFrame()}
        railOpen={railOpen}
        onToggleRail={() => setRailOpen((v) => !v)}
        osdEnabled={pSettings.showPerformanceOsd}
        onToggleOsd={() => settingsHandle.update("showPerformanceOsd", !pSettings.showPerformanceOsd)}
        onCopyPath={() => void handleCopyPath()}
        onRevealInExplorer={() => void handleReveal()}
        t={app.t}
      />
    </div>
  );
}
