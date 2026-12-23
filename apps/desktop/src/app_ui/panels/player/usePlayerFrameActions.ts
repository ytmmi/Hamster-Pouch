import { useCallback, useRef, type RefObject } from "react";
import { errorTextOf } from "../../shared/api/response";
import type { Translate } from "../../i18n";
import type { FileItem } from "../../shared/types";
import type { PlayerRotation } from "./playerSettings";
import { copyCurrentFramePng, saveCurrentFramePng } from "./playerFrameCapture";
import { copyMediaFilePath, revealMediaFileInExplorer } from "./playerActions";

export interface UsePlayerFrameActionsParams {
  repoId: string | null;
  selectedFile: FileItem | null;
  videoRef: RefObject<HTMLVideoElement | null>;
  logicalTimeSec: number;
  rotation: PlayerRotation;
  flipH: boolean;
  flipV: boolean;
  cssFilter: string;
  captureGpuFrame?: () => Promise<HTMLCanvasElement | null>;
  status: (msg: string, level: "ok" | "error") => void;
  t: Translate;
}

export function usePlayerFrameActions(params: UsePlayerFrameActionsParams) {
  const paramsRef = useRef(params);
  paramsRef.current = params;

  const handleCaptureFrame = useCallback(async () => {
    const p = paramsRef.current;
    if (!p.repoId || !p.selectedFile) return;
    try {
      const saved = await saveCurrentFramePng({
        video: p.videoRef.current,
        repoId: p.repoId,
        fileId: p.selectedFile.id,
        relativePath: p.selectedFile.relative_path,
        logicalTimeSec: p.logicalTimeSec,
        rotation: p.rotation,
        flipH: p.flipH,
        flipV: p.flipV,
        cssFilter: p.cssFilter,
        captureGpuFrame: p.captureGpuFrame,
      });
      if (saved) p.status(p.t("player.frameSaved", { path: saved }), "ok");
    } catch (e) {
      p.status(p.t("player.frameFailed", { err: errorTextOf(p.t, e) }), "error");
    }
  }, []);

  const handleCopyFrame = useCallback(async () => {
    const p = paramsRef.current;
    try {
      await copyCurrentFramePng({
        video: p.videoRef.current,
        repoId: p.repoId ?? "",
        fileId: p.selectedFile?.id ?? "",
        logicalTimeSec: p.logicalTimeSec,
        rotation: p.rotation,
        flipH: p.flipH,
        flipV: p.flipV,
        cssFilter: p.cssFilter,
        captureGpuFrame: p.captureGpuFrame,
      });
      p.status(p.t("player.frameCopied"), "ok");
    } catch (e) {
      p.status(p.t("player.frameFailed", { err: errorTextOf(p.t, e) }), "error");
    }
  }, []);

  const handleCopyPath = useCallback(async () => {
    const p = paramsRef.current;
    if (!p.repoId || !p.selectedFile) return;
    try {
      await copyMediaFilePath(p.repoId, p.selectedFile.id);
      p.status(p.t("player.pathCopied"), "ok");
    } catch (e) {
      p.status(errorTextOf(p.t, e), "error");
    }
  }, []);

  const handleReveal = useCallback(async () => {
    const p = paramsRef.current;
    if (!p.repoId || !p.selectedFile) return;
    try {
      await revealMediaFileInExplorer(p.repoId, p.selectedFile.id);
    } catch (e) {
      p.status(p.t("player.revealFailed", { err: errorTextOf(p.t, e) }), "error");
    }
  }, []);

  return { handleCaptureFrame, handleCopyFrame, handleCopyPath, handleReveal };
}
