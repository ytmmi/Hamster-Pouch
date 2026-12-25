/**
 * MCP 实时 UI 控制事件桥接的零依赖纯函数（供 `useMcpUiBridge.ts` 与 Node 单测复用）。
 */

import type { FileItem, FileMetadataResult } from "../shared/types";

export type ViewerPanelTarget = "imageviewer" | "viewer";

export type MusicControlAction = "play" | "pause" | "toggle" | "seek" | "next" | "prev";

export interface MusicControlPayload {
  action: MusicControlAction;
  timeSec?: number;
}

/** 归一化查看器目标面板 ID，默认回落 `imageviewer`。 */
export function normalizeViewerPanelId(raw?: string | null): ViewerPanelTarget {
  return raw === "viewer" ? "viewer" : "imageviewer";
}

/** 将 `repo.changed` 事件载荷中的空串归一化为 `null`。 */
export function resolveRepoChangedId(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** 把 `fileMetadata` 返回体转换为前端 `FileItem`（供查看器直接选中打开）。 */
export function metadataToFileItem(meta: FileMetadataResult): FileItem {
  return {
    id: meta.id,
    source_id: meta.source_id,
    relative_path: meta.relative_path,
    media_type: meta.media_type,
    marks: meta.marks ?? [],
    size: meta.size,
    mtime: meta.mtime,
    width: meta.width ?? null,
    height: meta.height ?? null,
  };
}

/** 校验并归一化 `music.control` 载荷；非法动作返回 `null`。 */
export function parseMusicControlPayload(raw: unknown): MusicControlPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const action = rec.action;
  if (
    action !== "play" &&
    action !== "pause" &&
    action !== "toggle" &&
    action !== "seek" &&
    action !== "next" &&
    action !== "prev"
  ) {
    return null;
  }
  const timeSec =
    typeof rec.timeSec === "number" && Number.isFinite(rec.timeSec) ? rec.timeSec : undefined;
  return timeSec !== undefined ? { action, timeSec } : { action };
}
