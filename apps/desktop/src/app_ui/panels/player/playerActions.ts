/**
 * 媒体播放器扩展操作辅助：导入外挂字幕对话框、复制文件路径、在资源管理器中定位。
 * （拆出以保持 `MediaPlayerPanel.tsx` 简洁并满足 `check:media-url` 与单文件行数约束。）
 */

import { open } from "@tauri-apps/plugin-dialog";
import * as api from "../../shared/api";
import type { PlayerSubtitleTrack } from "../../shared/api/player";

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
