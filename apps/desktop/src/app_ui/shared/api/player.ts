/**
 * 播放器命令封装（`player.media`）。
 *
 * **D76 迁移状态：已包装**：命令返回 `{ ok, data?, error? }`，这里经 [`invokeApi`] 解包。
 *
 * 调用方是**播放器面板**（`panels/MediaPlayerPanel.tsx`）的音乐模式：切歌时取一次
 * 封面与歌词。播放/暂停/切歌本身**不经过后端**（DOM `<video>`，D163），因此这个域
 * 只有一条命令——它只负责"取料"，不碰播放状态。
 */

import { invokeApi } from "./call";

import type {
  PlayerCaptureFrameResult,
  PlayerMediaTracksResult,
  PlayerStreamSessionResult,
  PlayerSubtitleLoadResult,
} from "@hamster-pouch/shared-types";
import type { PlayerMediaArgs, PlayerMediaResult } from "../types";

export type {
  PlayerAudioTrack,
  PlayerCaptureFrameResult,
  PlayerFontAttachment,
  PlayerMediaTracksResult,
  PlayerPgsCue,
  PlayerStreamSessionResult,
  PlayerSubtitleLoadResult,
  PlayerSubtitleTrack,
  PlayerVideoTrack,
} from "@hamster-pouch/shared-types";

/**
 * 读取一首音频要显示的**封面路径**与**歌词正文**。
 *
 * 后端带磁盘缓存（按内容哈希失效）：内嵌封面解一次、`<hash>.audio-cover.jpg`；
 * "确定没有内嵌封面"也落标记（`<hash>.audio-cover.none`），不会有"每次切歌都起
 * 一次 ffmpeg"的开销。无封面 / 无歌词都返回 `null`，**不是错误**。
 */
export function playerMedia(args: PlayerMediaArgs): Promise<PlayerMediaResult> {
  return invokeApi<PlayerMediaResult>("player_media", {
    repoId: args.repoId,
    fileId: args.fileId,
  });
}

/** 异步探测视频全部轨道、内封/外挂字幕与 MKV 字体附件。 */
export function playerProbeTracks(args: {
  repoId: string;
  fileId: string;
}): Promise<PlayerMediaTracksResult> {
  return invokeApi<PlayerMediaTracksResult>("player_probe_tracks", {
    repoId: args.repoId,
    fileId: args.fileId,
  });
}

/** 打开本地 HTTP 播放会话（直通 Range / 零拷贝 fMP4 转封装）。 */
export function playerOpenSession(args: {
  repoId: string;
  fileId: string;
  clientId: string;
}): Promise<PlayerStreamSessionResult> {
  return invokeApi<PlayerStreamSessionResult>("player_open_session", {
    repoId: args.repoId,
    fileId: args.fileId,
    clientId: args.clientId,
  });
}

/** 关闭指定客户端的活跃转封装子进程。 */
export function playerCloseSession(args: { clientId: string }): Promise<void> {
  return invokeApi<void>("player_close_session", {
    clientId: args.clientId,
  });
}

/** 加载内封或外挂字幕（含 MKV 内封字体 URL 与 PGS 位图帧）。 */
export function playerLoadSubtitle(args: {
  repoId: string;
  fileId: string;
  source: "embedded" | "external";
  subIndex?: number | null;
  kind: "text" | "ass" | "pgs";
  externalPath?: string | null;
  startSec?: number | null;
}): Promise<PlayerSubtitleLoadResult> {
  return invokeApi<PlayerSubtitleLoadResult>("player_load_subtitle", {
    repoId: args.repoId,
    fileId: args.fileId,
    source: args.source,
    subIndex: args.subIndex ?? null,
    kind: args.kind,
    externalPath: args.externalPath ?? null,
    startSec: args.startSec ?? null,
  });
}

/** 保存前端 Canvas 导出的 PNG 截图到磁盘。 */
export function playerSaveFrame(args: {
  pngBase64: string;
  savePath: string;
  width?: number | null;
  height?: number | null;
}): Promise<PlayerCaptureFrameResult> {
  return invokeApi<PlayerCaptureFrameResult>("player_save_frame", {
    pngBase64: args.pngBase64,
    savePath: args.savePath,
    width: args.width ?? null,
    height: args.height ?? null,
  });
}

/** FFmpeg 单帧截图兜底（Canvas 不可用时调用）。 */
export function playerCaptureFrame(args: {
  repoId: string;
  fileId: string;
  timeSec: number;
  rotation: number;
  flipH: boolean;
  flipV: boolean;
  savePath: string;
}): Promise<PlayerCaptureFrameResult> {
  return invokeApi<PlayerCaptureFrameResult>("player_capture_frame", {
    repoId: args.repoId,
    fileId: args.fileId,
    timeSec: args.timeSec,
    rotation: args.rotation,
    flipH: args.flipH,
    flipV: args.flipV,
    savePath: args.savePath,
  });
}
