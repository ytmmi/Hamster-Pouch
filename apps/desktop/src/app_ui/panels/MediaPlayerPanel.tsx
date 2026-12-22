/**
 * 媒体播放器面板 — DOM `<video>` 播放控制（与查看器同构，2026-09 决策更新）。
 *
 * **为什么放弃 libmpv 原生窗口（决策见 `docs/rfc/0005-media-capabilities.md`）**：
 * mpv 渲染到 Win32 原生子窗口，该窗口**永远盖在 WebView 之上**——打开「全部设置」
 * 等 DOM 浮层时视频会漂浮在浮层上方（"没内嵌进面板"）；且点击要么被原生窗口吞掉
 * （`HTTRANSPARENT` 只转发同线程窗口，WebView2 输入窗口不保证同线程）、要么依赖
 * 后端广播链路，真机反复不可靠（"单击无任何效果"）。DOM `<video>` 完全在 WebView
 * 内：内嵌于面板、被浮层自然覆盖、点击由浏览器原生派发——三者一并解决。
 *
 * **交互约定（2026-09 用户裁决）**：面板不放任何播放/暂停/定位/停止按钮：
 *
 * 1. **单击视频画面 = 暂停 / 继续**（读取 DOM 元素实时的 `.paused`，无状态过期）；
 * 2. 画面下方一根**进度条**，可拖动定位，实时同步；
 * 3. 面板内不显示「单击暂停/播放」等提示文字；
 * 4. 切标签默认自动暂停（可在「全部设置 → 面板 → 媒体播放器」关闭，默认开）；
 * 5. 播放完成回到首帧并暂停。
 *
 * ## 音量（2026-11-07 / D142）
 *
 * 进度条**右侧**一枚**音量图标**，点它展开一条**竖状**音量条（再点 / 点别处 / Esc
 * 收起）。图标本身就报告音量状态：静音时是喇叭加叉，音量过半才画出第二道声波。
 *
 * 这条控件不违反上面那条"不放按钮"的裁决：被点名禁掉的是播放 / 暂停 / 定位 / 停止
 * 四类**传输控制**，而音量是**输出**控制——它不可能取代单击画面这个暂停入口，也不会
 * 让进度条变成"控制区"。裁决原文与范围见 `docs/rfc/0005-media-capabilities.md`。
 *
 * 音量存成**百分比**面板设置（`panel.player.volume`，0 = 静音、100 = 原声，默认 100）：
 * 宿主 `slider` 的取值域恰是 0–100，所以声明层不需要（也没有）min/max，越界值由
 * `clampVolume` 夹紧——与 `bookreader.pageWidth` / `brightness` 同款。
 *
 * 播放来源：蓝图双击视频（`payload.play`）→ `playerPlayStore.requestPlayerPlay(fileId)`
 * → 本面板解析路径、`convertFileSrc` 后加载并自动播放；单击画面且尚无源时播放
 * 当前选中的视频/音频文件。
 *
 * ## 本面板是通用播放器，不是"视频专用"（2026-11-13 用户裁决）
 *
 * 音频也能在这里播——但只给**基础功能**：单击画面暂停/继续、进度条、波形、音量。
 * 封面、歌词、两套样式、随机/循环、上一首/下一首都不在这里，它们在独立面板
 * `music`（D166）：音乐是"特化视图"，本面板是"什么都能放"的那一个。
 *
 * 队列因此**同时收音频与视频**（`usePlayableQueue(…, "any")`），顺序与媒体预览
 * 一致；只有视频接 ←/→ 切段（音频没有上一首/下一首，这是用户对"基础功能"的界定）。
 *
 * ## 音频的波形图（2026-10-17 / D115）
 *
 * **`media_type === "audio"` 时**，进度条上方多一条后端生成的**波形图**
 * （`shared/AudioWaveform`）：进度条只回答"播到哪儿了"，波形回答"哪儿有声"。
 * 游标按当前播放位置实时移动，点 / 拖波形即定位——与进度条拖动**共用**同一条
 * `commitSeek`，因此两条定位路径不会给出不一致的结果。
 *
 * 视频**不画波形**：波形的横轴必须与音频时间线性对应才可读（后端按整段画），
 * 而视频那张图只能是"某一帧"或"整段抽样"，两者语义不同。视频画面本身就是它的内容。
 */

import { useCallback, useEffect, useRef, useState, type JSX } from "react";

import * as api from "../shared/api";
import { errorTextOf } from "../shared/api/response";
import { AudioWaveform } from "../shared/AudioWaveform";
import { resolveSourceUrl } from "../shared/mediaUrl";
import { VolumeIcon } from "./shared/icons";
import {
  clampSeekSeconds,
  isSeekKey,
  readMediaDurationMs,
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

export interface MediaPlayerPanelProps {
  /** dockview 面板 API；独立窗口宿主传替身（恒为激活）。 */
  api: PanelRenderCtx["api"];
}

/**
 * 「切换标签时自动暂停」设置的应用设置键（面板设置，落库键
 * `panel.<panel_id>.<key>`，见 `docs/spec/panel-standard.md` 第 5.3 节）。
 */
const PLAYER_AUTO_PAUSE_SETTING_KEY = "panel.player.autoPauseOnTabSwitch";

/** 「音量」面板设置键（百分比 0–100）。 */
const PLAYER_VOLUME_SETTING_KEY = "panel.player.volume";

/** 音量缺省值（= 原声），与设置声明里的 `default` 保持一致。 */
const PLAYER_VOLUME_DEFAULT = 100;

/**
 * 画面区「单击 = 暂停 / 继续」的容差（px）。
 *
 * 按下与抬起的位移超过它就当拖动（比如拖动窗口分隔条时指针扫过画面），不触发暂停。
 */
const STAGE_TAP_SLOP_PX = 6;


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
  /** 当前加载的视频源（`convertFileSrc` 后的可播 URL）；`null` = 无源。 */
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  /** 当前源的 URL（与 `videoUrl` 同步保存在 ref 里，供异步回调比较"源有没有换"）。 */
  const videoUrlRef = useRef<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  /** 面板根节点：键盘焦点落在这里，方向键/空格才可达（见 usePanelFocusOnActivate）。 */
  const rootRef = useRef<HTMLDivElement>(null);
  /** 拖动进度条中：此时以本地值为准，不被 timeupdate 覆盖。 */
  const scrubbingRef = useRef(false);
  /** 最近一次拖动目标（毫秒）：指针在进度条外松手时由窗口级监听据此提交。 */
  const scrubValueRef = useRef<number | null>(null);
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const [durationMs, setDurationMs] = useState(0);
  const [positionMs, setPositionMs] = useState(0);
  /** 「切换标签时自动暂停」当前值（未设置 = 默认开）；用 ref 供可见性回调读取。 */
  const autoPauseRef = useRef(true);
  /** 设置是否已从存储读到（未读到前不自动暂停，避免用未经确认的默认值）。 */
  const autoPauseLoadedRef = useRef(false);
  /** 上次可见性（只对"可见→隐藏"的**转换**做自动暂停；挂载即隐藏不算切走）。 */
  // 初始值同样只看「是否显示」：挂载时另有一个面板在前台并不代表本面板被隐藏。
  const wasVisibleRef = useRef(Boolean(panelApi.isVisible));
  /** 播放命令进行中：抑制重复触发。 */
  const busyRef = useRef(false);
  /** 画面区「单击」的容差（px）：按下到抬起的位移超过它就当拖动，不算点击。 */
  const stagePressRef = useRef<{ id: number; x: number; y: number } | null>(null);
  /**
   * 下一次 src 就绪时是否**出声**。
   *
   * 分两种来由：双击 / 点画面 = 要播放（true）；只是选中了文件 = 只预载（false）。
   * 不区分的话，选中文件就会自动响——D142 的「首次播放必须由用户手势」当场作废。
   */
  const autoPlayRef = useRef(false);
  /** 当前 `<video>` 里装的是哪个文件（预载与播放请求据此去重）。 */
  const loadedFileIdRef = useRef<string | null>(null);
  /** 最新 app 上下文（供只订阅一次的 effect 读取，避免闭包过期）。 */
  const appRef = useRef(app);
  appRef.current = app;
  videoUrlRef.current = videoUrl;

  /**
   * 音量（百分比 0–100）。走面板设置的**标准读取路径**：`usePanelSettingValue`
   * 负责四条热更新触发源与声明里的 `default`，面板不再自己读一遍 `app_settings`。
   */
  const storedVolume = usePanelSettingValue("player", "volume", panelApi);
  /** 拖动音量条中：以本地值为准（松手才落库），与进度条同款时序。 */
  const [draftVolume, setDraftVolume] = useState<number | null>(null);
  /** 竖状音量条是否展开。 */
  const [volumeOpen, setVolumeOpen] = useState(false);
  /** 音量控件的整块容器（按钮 + 浮层）：判断"点别处"用，见收起 effect。 */
  const volumeBoxRef = useRef<HTMLDivElement>(null);
  const volume =
    draftVolume ??
    (typeof storedVolume === "number"
      ? clampVolume(storedVolume, PLAYER_VOLUME_DEFAULT)
      : PLAYER_VOLUME_DEFAULT);

  /** 读取「切换标签时自动暂停」设置（未设置 = 默认开）。 */
  const reloadAutoPauseSetting = useCallback(async () => {
    try {
      const result = await api.settingGet({ key: PLAYER_AUTO_PAUSE_SETTING_KEY });
      const value = result.value;
      // 未设置（null）或显式 true 都视为开；只有显式 false 才关闭。
      autoPauseRef.current = !(value === false || value === "false");
    } catch {
      /* 读取失败（如非 Tauri 运行时）保持默认：开。 */
      autoPauseRef.current = true;
    } finally {
      autoPauseLoadedRef.current = true;
    }
  }, []);

  /** 加载并播放指定文件（蓝图双击请求与"无源时单击画面"共用）。 */
  const loadAndPlay = useCallback(async (fileId: string) => {
    const ctx = appRef.current;
    if (!ctx.repoId) {
      return;
    }
    busyRef.current = true;
    // 先认领这个文件，再等路径：否则"选中变化 → 只预载"那条 effect 会抢在前面
    // 把 `autoPlayRef` 打回 false，切视频/切音频就只换源不出声。
    loadedFileIdRef.current = fileId;
    try {
      const nextUrl = await resolveSourceUrl(ctx.repoId, fileId);
      // 这条路径一定出声（双击 / 无源时单击画面 / 重播同一个文件）。
      autoPlayRef.current = true;
      scrubbingRef.current = false;
      scrubValueRef.current = null;
      setPositionMs(0);
      setScrubMs(null);
      if (!shouldResetDurationForUrl(nextUrl, videoUrlRef.current, Boolean(videoRef.current))) {
        // 同一个文件再播：源没换，元素不会重新派发 `loadedmetadata`——不得把
        // `durationMs` 清零（否则底部进度条会永久变成 `disabled` 无法拖动）。
        const existingDuration = readMediaDurationMs(videoRef.current?.duration ?? NaN);
        if (existingDuration !== null) {
          setDurationMs(existingDuration);
        }
        autoPlayRef.current = false;
        if (videoRef.current) {
          videoRef.current.currentTime = 0;
          void videoRef.current.play().catch(() => undefined);
        }
        ctx.status(ctx.t("player.playing"), "ok");
        return;
      }
      setDurationMs(0);
      setVideoUrl(nextUrl);
      ctx.status(ctx.t("player.playing"), "ok");
    } catch (e) {
      loadedFileIdRef.current = null;
      ctx.status(ctx.t("player.playFailed", { err: errorTextOf(ctx.t, e) }), "error");
    } finally {
      busyRef.current = false;
    }
  }, []);

  /** 播放当前选中的视频/音频文件（无源时单击画面）。 */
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

  /**
   * 播放队列（2026-11-13 用户裁决）：一条队列**混合音频与视频**，范围与媒体预览
   * 同一口径（相册 → 源或子目录 → 全仓库），顺序即媒体预览看到的顺序。
   *
   * 本面板是**通用**播放器（视频 + 音频的基础播放），音频的特化视图（封面 / 歌词 /
   * 两套样式 / 上一首下一首）在独立面板 `music` 里（D166）。队列之所以不受类型
   * 收窄，是因为"当前播的是哪个文件"由宿主选中决定——宿主选中可以是音频。
   */
  const queue = usePlayableQueue(app, panelApi, "any");

  /** 当前文件是否视频：只有视频才做 ←/→ 切段（用户裁决：音频只有基础功能）。 */
  const canStepByKeyboard =
    app.selectedFile?.media_type === "video";

  /** 切到队列里的上/下一个**视频**（复用宿主选中，不另立"播放器下标"）。 */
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

  /**
   * ← / → 切上/下一个视频（带修饰键一律放行，不抢浏览器/系统快捷键）。
   *
   * 音频不接方向键：用户 2026-11-13 裁决"音频只有基础功能"——本面板给音频的是
   * 单击暂停/继续、进度条、波形、音量；上一首/下一首属于音乐面板（`music`）。
   */
  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        return;
      }
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) {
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
    [canStepByKeyboard, queue.files, queue.index, stepTrack],
  );

  /**
   * 单击画面 = 暂停 / 继续（有源时）；无源时播放当前选中文件。
   *
   * 状态读取的是 DOM 元素**实时的** `.paused`（浏览器保证当前值），不做任何本地
   * 快照——快速连点每次都是"读到最新态再取反"，暂停后单击必然继续，没有旧路径
   * "两次读到相同旧值 → 两次都暂停"的问题。
   */
  const handleStageClick = useCallback(async () => {
    if (busyRef.current) {
      return;
    }
    const video = videoRef.current;
    if (video) {
      if (video.paused) {
        // 用户手势内发起播放，自动播放策略不会拦截。
        void video.play().catch(() => undefined);
      } else {
        video.pause();
      }
      return;
    }
    await playSelected();
  }, [playSelected]);

  /**
   * 画面区「单击 = 暂停 / 继续」由 **pointerdown → pointerup** 自己判，不再用 `onClick`。
   *
   * 真机（2026-11-14，D176）：dockview 在 `mousedown` 时会把指针交给自己的内容容器
   * （事件日志里 `mousedown` 的 target 从 `VIDEO` 变成 `DIV.dv-content-container`），
   * 按下与抬起的 target 不同，浏览器就不再合成 `click` —— 画面区一个点击都收不到。
   * 改成按下记起点、抬起比位移：没挪动才算单击，挪过阈值就当拖动放行。
   */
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

  // 播放请求（蓝图双击）：挂载即读一次（面板可能后挂载），再订阅后续请求。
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

  /**
   * 选中变化 → **只预载元数据，不出声**（用户 2026-11-13 真机反馈：双击音频进播放器时
   * 上面是一大块黑的，因为 `<video>` 根本没建，进度条也是 `--:--`）。
   *
   * 预载只做两件事：拿到 `duration`（进度条两端立刻是 `0:00 / -3:39`，可拖动）、
   * 让画面区有真正的源。**不调用 `play()`**——出声仍要一个用户手势（D142）。
   */
  useEffect(() => {
    const file = app.selectedFile;
    if (!app.repoId || !file) {
      return;
    }
    if (loadedFileIdRef.current === file.id) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const url = await resolveSourceUrl(app.repoId!, file.id);
        if (cancelled) {
          return;
        }
        autoPlayRef.current = false;
        loadedFileIdRef.current = file.id;
        scrubbingRef.current = false;
        scrubValueRef.current = null;
        setPositionMs(0);
        setScrubMs(null);
        if (!shouldResetDurationForUrl(url, videoUrlRef.current, Boolean(videoRef.current))) {
          const existingDuration = readMediaDurationMs(videoRef.current?.duration ?? NaN);
          if (existingDuration !== null) {
            setDurationMs(existingDuration);
          }
          return;
        }
        setVideoUrl(url);
        setDurationMs(0);
      } catch {
        /* 预载失败不打扰用户：真要点播放时 `loadAndPlay` 会报错。 */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [app.repoId, app.selectedFile]);

  // 面板可见性 → 切标签自动暂停。隐藏用 DOM 元素的 `pause()`（视频在后台标签
  // 保持加载与进度，切回即暂停帧，单击继续）。
  //
  // 订阅口全仓唯一（`shared/panelActivity.ts`，D212）；判据只看「面板是否显示」——
  // 失焦不算隐藏（用户 2026-11-13 D171，与音乐面板同口径）。
  useEffect(() => {
    void reloadAutoPauseSetting();
  }, [reloadAutoPauseSetting]);
  usePanelActivity(panelApi, ({ isVisible }) => {
    const prevVisible = wasVisibleRef.current;
    wasVisibleRef.current = isVisible;
    if (isVisible) {
      // 回到前台：刷新「切换标签时自动暂停」设置值，使设置修改无需重启即生效。
      void reloadAutoPauseSetting();
    } else if (
      // 只在"可见 → 隐藏"的**转换**时自动暂停：面板挂载即为隐藏态（如布局恢复时
      // 落在后台标签）不算切走，避免把刚播放的视频误暂停。
      prevVisible &&
      autoPauseLoadedRef.current &&
      autoPauseRef.current
    ) {
      videoRef.current?.pause();
    }
  });

  // 激活即取焦点（D220 前靠根节点的 onPointerDown 调 setActive()，那行会让
  // pointerdown 之后的原生 range 拖拽永不启动——进度条"按住拖、值不动"）。
  usePanelFocusOnActivate(panelApi, rootRef);

  // 音量落到元素上：`<video>` 是 `videoUrl` 就绪后才挂载的，所以两个依赖都要看
  // （换源 = 新元素，必须重新应用；音量变化 = 当前元素即时生效）。
  useEffect(() => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    video.volume = volume / 100;
    // 0 直接静音：比"音量 0 仍在解码出声"的边界更符合直觉，图标也才与听感一致。
    video.muted = volume === 0;
  }, [volume, videoUrl]);

  /**
   * 音量浮层收起：点别处交给 `menu/useDismissableLayer`（**唯一实现**），Esc 另挂。
   *
   * 判据是**整块容器**（按钮 + 浮层，`volumeBoxRef`）——只排除按钮会让"按住滑块拖动"的
   * 第一次按下就把浮层收掉（媒体预览下拉踩过的同款坑）。旧写法自己挂了一对
   * `document` 监听，是全市"点外部关闭"里唯一一处不认二级窗口的；换成统一实现后，
   * 在另一个二级窗口里按下也不会误收（用户 2026-12-04 口径）。
   */
  useDismissableLayer({
    active: volumeOpen,
    ownRef: volumeBoxRef,
    onDismiss: () => setVolumeOpen(false),
  });

  /**
   * 音量写回（松手 / 键盘调整后）。与书阅读器 `useReaderSettings` 同款：
   * 落库失败不影响本次播放（内存里的值仍然生效，下次读取会纠正）。
   */
  const commitVolume = useCallback((value: number) => {
    const next = clampVolume(value, PLAYER_VOLUME_DEFAULT);
    setDraftVolume(null);
    void api
      .settingSet({ key: PLAYER_VOLUME_SETTING_KEY, value: next })
      .then(() => publishSettingChanged(PLAYER_VOLUME_SETTING_KEY))
      .catch(() => {
        /* 见上：写入失败不该让播放中断。 */
      });
  }, []);

  /** 音量条拖动中：只更新本地显示值（出声即时，落库等松手）。 */
  const onVolumeInput = (value: number) => {
    setDraftVolume(clampVolume(value, PLAYER_VOLUME_DEFAULT));
  };

  /**
   * 元数据就绪 → 总时长；若这次请求"要出声"，在这里 `play()`。
   *
   * **不能**在设 `src` 的同一拍调 `play()`：`load()` 与 `play()` 抢同一个元素时，
   * Chromium 以 `AbortError: The play() request was interrupted by a call to load()`
   * 拒绝播放——音频的表现就是"切过去了但不出声，图标也不动"。等 `loadedmetadata`
   * 再播既没有竞态，也不会被自动播放策略拦下（请求本身来自点击 / 蓝图动作）。
   */
  /** 同步元素当前已知总时长（供 `loadedmetadata` 与 `durationchange` 共用）。 */
  const syncDuration = () => {
    const video = videoRef.current;
    if (!video) {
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
    if (autoPlayRef.current) {
      autoPlayRef.current = false;
      video.currentTime = 0;
      void video.play().catch(() => undefined);
    }
  };

  /** 播放位置推进 → 进度条（拖动中不被覆盖）。 */
  const onTimeUpdate = () => {
    const video = videoRef.current;
    if (video && !scrubbingRef.current) {
      setPositionMs(Math.round(video.currentTime * 1000));
    }
  };

  /** 拖动定位完成 → 以新位置刷新进度条。 */
  const onSeeked = () => {
    const video = videoRef.current;
    if (video && !scrubbingRef.current) {
      setPositionMs(Math.round(video.currentTime * 1000));
    }
  };

  /** 播放完成 → 回到首帧并暂停（用户裁决）。 */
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

  /**
   * 真正把播放位置移过去（**进度条拖动与波形点击共用**）。
   *
   * 收成一处是刻意的：两条定位路径若各写一遍 `currentTime = ...`，
   * 夹紧范围 / 长度校验就会各写一遍，迟早出现"进度条能拖到末帧、波形点不到"这类不一致。
   */
  const commitSeek = useCallback((ms: number) => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    const seconds = clampSeekSeconds(ms, video.duration);
    if (seconds === null) {
      return;
    }
    video.currentTime = seconds;
    // 先把显示位置落到目标值，避免 `seeked` 异步返回前滑块短暂弹回旧位置。
    setPositionMs(Math.round(seconds * 1000));
  }, []);

  /** 进度条拖动中：只更新本地显示值。 */
  const onScrub = (value: number) => {
    scrubbingRef.current = true;
    scrubValueRef.current = value;
    setScrubMs(value);
  };

  /** 松手才真正定位。 */
  const onScrubCommit = (value: number) => {
    scrubbingRef.current = false;
    scrubValueRef.current = null;
    setScrubMs(null);
    commitSeek(value);
  };

  // 在进度条外松手 / 指针被取消时兜底收尾：防止 `scrubbingRef` 永远停在 true，
  // 导致 seek 不提交、进度条此后不再跟随 `timeupdate`。
  const commitSeekRef = useRef(commitSeek);
  commitSeekRef.current = commitSeek;
  useEffect(() => {
    const finishScrub = () => {
      if (!scrubbingRef.current) {
        return;
      }
      const value = scrubValueRef.current;
      scrubbingRef.current = false;
      scrubValueRef.current = null;
      setScrubMs(null);
      if (value !== null) {
        commitSeekRef.current(value);
      }
    };
    const cancelScrub = () => {
      if (!scrubbingRef.current) {
        return;
      }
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

  const displayPosition = scrubMs ?? positionMs;
  const seekable = Boolean(videoUrl) && durationMs > 0;
  /**
   * 当前源是否为音频（波形只画音频，见文件头）。
   *
   * 判据用 `app.selectedFile.media_type`：面板可能还没加载源，
   * 那时不画波形是对的（没有内容可对应）。
   */
  const isAudio = app.selectedFile?.media_type === "audio";

  return (
    <div
      ref={rootRef}
      className="panel"
      tabIndex={0}
      onKeyDown={onKeyDown}
      // 面板可聚焦才能收方向键：点一下就聚焦，不必先按 Tab。**不能**在这里调
      // panel.api.setActive()：在 pointerdown 里同步激活面板会让面板 DOM 重新挂载/
      // 重排，浏览器随即取消 mousedown 兼容事件，原生 range（进度条/音量）的拖拽
      // 从此永不启动（D220 修的就是这句）。控件自己不抢焦点，避免抢掉滑块的拖拽。
      onPointerDown={(event) => {
        if ((event.target as HTMLElement).closest("button, input, select, textarea")) return;
        rootRef.current?.focus({ preventScroll: true });
      }}
    >
      <div className="viewer-info">
        <span>{app.selectedFile?.relative_path ?? app.t("common.noSelection")}</span>
        <span className="dim">{app.selectedFile?.media_type ?? "—"}</span>
      </div>

      {/*
        画面区：DOM `<video>`（与查看器同构）——完全在 WebView 内，天然内嵌面板、
        被「全部设置」等浮层自然覆盖、点击由浏览器原生派发。
        按用户裁决：**不显示**「单击暂停/播放」等提示文字，也不设悬停提示。
      */}
      <div
        className="player-stage"
        data-stage={isAudio ? "audio" : "video"}
        onPointerDown={onStagePointerDown}
        onPointerUp={onStagePointerUp}
        onPointerCancel={onStagePointerCancel}
      >
        {videoUrl ? (
          <video
            ref={videoRef}
            /* 音频模式下 `<video>` 只负责出声：1px 透明、绝对定位、不接收指针事件，
               画面区留给波形图（用户口径：波形占原本视频视图的位置，不是压在下面）。 */
            className={isAudio ? "player-video is-audio" : "player-video"}
            src={videoUrl}
            preload="metadata"
            playsInline
            onLoadedMetadata={onLoadedMetadata}
            onDurationChange={syncDuration}
            onTimeUpdate={onTimeUpdate}
            onSeeked={onSeeked}
            onEnded={onEnded}
            onPlay={playbackTracker.onPlay}
            onPause={playbackTracker.onPause}
            aria-label={app.t("player.progress")}
          />
        ) : (
          <div className="player-surface" />
        )}

        {/* 音频波形（D115）：占满画面区，游标随播放位置走，点 / 拖即定位。
            视频不画——见文件头（波形的横轴必须与时间线性对应才有意义）。 */}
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

      {/* 进度条：画面下方，拖动定位，实时同步播放进度 */}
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

        {/*
          音量（D142）：进度条**右侧**一枚图标，点它展开一条**竖状**控制条。
          图标按用户裁决不写悬停提示（与画面区同一条规矩），语义只走 `aria-label`。
        */}
        <div className="player-volume" ref={volumeBoxRef}>
          <button
            type="button"
            className={`player-volume-btn${volumeOpen ? " is-open" : ""}`}
            tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setVolumeOpen((open) => !open)}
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
    </div>
  );
}