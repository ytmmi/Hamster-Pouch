/**
 * 媒体播放器扩展操作辅助：导入外挂字幕对话框、复制文件路径、在资源管理器中定位。
 * （拆出以保持 `MediaPlayerPanel.tsx` 简洁并满足 `check:media-url` 与单文件行数约束。）
 */

import { open } from "@tauri-apps/plugin-dialog";
import * as api from "../../shared/api";
import { buildRemuxUrl } from "../shared/playerProgress";
import type {
  PlayerMediaTracksResult,
  PlayerStreamSessionResult,
  PlayerSubtitleTrack,
} from "../../shared/api/player";

export interface ResolvedPlayerSource {
  nextUrl: string;
  nextMode: "direct" | "copy" | "transcode";
  nextDurationMs: number;
  session: PlayerStreamSessionResult | null;
  tracks: PlayerMediaTracksResult | null;
  defaultAudioIndex: number;
}

/** 解析播放器媒体源（音频直通原协议；视频优先打开本地 HTTP 流会话并探测轨道，失败回退原协议）。 */
export async function resolvePlayerMediaSource(
  repoId: string,
  fileId: string,
  clientId: string,
  isAudioFile: boolean,
  resolveFallbackUrl: (repoId: string, fileId: string) => Promise<string>,
): Promise<ResolvedPlayerSource> {
  if (isAudioFile) {
    return {
      nextUrl: await resolveFallbackUrl(repoId, fileId),
      nextMode: "direct",
      nextDurationMs: 0,
      session: null,
      tracks: null,
      defaultAudioIndex: 0,
    };
  }
  try {
    const [sess, probed] = await Promise.all([
      api.playerOpenSession({ repoId, fileId, clientId }),
      api.playerProbeTracks({ repoId, fileId }),
    ]);
    const defaultAudioIndex = probed.audio_tracks.find((a) => a.is_default)?.audio_index ?? 0;
    const isRemux = sess.playback_mode === "remux";
    return {
      nextUrl: isRemux
        ? buildRemuxUrl(sess.remux_url_template, defaultAudioIndex, 0, "copy")
        : sess.direct_url,
      nextMode: isRemux ? "copy" : "direct",
      nextDurationMs: probed.duration_ms ?? sess.duration_ms ?? 0,
      session: sess,
      tracks: probed,
      defaultAudioIndex,
    };
  } catch {
    // 非 Tauri 环境或流服务未就绪时优雅回退原协议
    return {
      nextUrl: await resolveFallbackUrl(repoId, fileId),
      nextMode: "direct",
      nextDurationMs: 0,
      session: null,
      tracks: null,
      defaultAudioIndex: 0,
    };
  }
}

export async function pickExternalSubtitleFile(): Promise<PlayerSubtitleTrack | null> {
  try {
    const picked = await open({
      multiple: false,
      filters: [{ name: "Subtitles", extensions: ["ass", "ssa", "srt", "vtt", "sup"] }],
    });
    if (!picked || typeof picked !== "string") {
      return null;
    }
    const fileName = picked.split(/[\\/]/).pop() ?? picked;
    const ext = fileName.split(".").pop()?.toLowerCase() ?? "srt";
    const kind: "text" | "ass" | "pgs" =
      ext === "ass" || ext === "ssa" ? "ass" : ext === "sup" ? "pgs" : "text";
    return {
      id: `custom:${Date.now()}:${fileName}`,
      source: "external",
      stream_index: null,
      sub_index: null,
      codec: ext,
      kind,
      language: null,
      title: fileName,
      is_default: false,
      is_forced: false,
      file_path: picked,
    };
  } catch {
    return null;
  }
}

export async function copyMediaFilePath(repoId: string, fileId: string): Promise<void> {
  const fullPath = await api.filePath({ repoId, fileId });
  await navigator.clipboard.writeText(fullPath);
}

export async function revealMediaFileInExplorer(repoId: string, fileId: string): Promise<void> {
  await api.fileReveal({ repoId, fileId });
}
