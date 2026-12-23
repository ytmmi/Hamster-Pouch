/**
 * 当前帧截图工具：
 * - 主路径：离屏 Canvas 绘制当前 `<video>` 帧（保留旋转/翻转与视频增强滤镜，所见即所得，
 *   不含性能 OSD 与字幕，按决策 A4），导出无污染 PNG；
 * - 兜底路径：Canvas 失败或无首帧时，自动回退后端 `player.captureFrame`（内置 FFmpeg）。
 */

import { save } from "@tauri-apps/plugin-dialog";
import * as api from "../../shared/api";
import { renderVideoFrameCanvas } from "../../render/playerCanvas";
import type { PlayerRotation } from "./playerSettings";

function formatTimestamp(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h, m, s].map((n) => String(n).padStart(2, "0")).join("-");
}

function defaultFileName(relativePath: string | null | undefined, timeSec: number): string {
  const base = (relativePath ?? "frame").split(/[\\/]/).pop() ?? "frame";
  const stem = base.replace(/\.[^.]+$/, "") || "frame";
  return `${stem}_${formatTimestamp(timeSec)}.png`;
}

export interface CaptureFrameParams {
  video: HTMLVideoElement | null;
  repoId: string;
  fileId: string;
  relativePath?: string | null;
  logicalTimeSec: number;
  rotation: PlayerRotation;
  flipH: boolean;
  flipV: boolean;
  cssFilter: string;
  captureGpuFrame?: () => Promise<HTMLCanvasElement | null>;
}

/** 保存当前帧为 PNG（弹出原生保存对话框）。返回保存路径；用户取消返回 `null`。 */
export async function saveCurrentFramePng(params: CaptureFrameParams): Promise<string | null> {
  const targetPath = await save({
    defaultPath: defaultFileName(params.relativePath, params.logicalTimeSec),
    filters: [{ name: "PNG Image", extensions: ["png"] }],
  });
  if (!targetPath) {
    return null;
  }

  if (params.captureGpuFrame) {
    try {
      const gpuCanvas = await params.captureGpuFrame();
      if (gpuCanvas) {
        const dataUrl = gpuCanvas.toDataURL("image/png");
        const res = await api.playerSaveFrame({
          pngBase64: dataUrl,
          savePath: targetPath,
          width: gpuCanvas.width,
          height: gpuCanvas.height,
        });
        return res.saved_path;
      }
    } catch {
      /* WebGPU 读回失败时继续尝试 DOM Canvas / FFmpeg */
    }
  }

  if (params.video && params.video.videoWidth > 0 && params.video.readyState >= 2) {
    try {
      const canvas = renderVideoFrameCanvas(params.video, {
        rotation: params.rotation,
        flipH: params.flipH,
        flipV: params.flipV,
        cssFilter: params.cssFilter,
      });
      const dataUrl = canvas.toDataURL("image/png");
      const res = await api.playerSaveFrame({
        pngBase64: dataUrl,
        savePath: targetPath,
        width: canvas.width,
        height: canvas.height,
      });
      return res.saved_path;
    } catch {
      /* Canvas 导出失败时自动回退 FFmpeg 抽帧 */
    }
  }

  const fallback = await api.playerCaptureFrame({
    repoId: params.repoId,
    fileId: params.fileId,
    timeSec: params.logicalTimeSec,
    rotation: params.rotation,
    flipH: params.flipH,
    flipV: params.flipV,
    savePath: targetPath,
  });
  return fallback.saved_path;
}

/** 复制当前帧 PNG 到系统剪贴板。 */
export async function copyCurrentFramePng(params: CaptureFrameParams): Promise<void> {
  let canvas: HTMLCanvasElement | null = null;
  if (params.captureGpuFrame) {
    try {
      canvas = await params.captureGpuFrame();
    } catch {
      canvas = null;
    }
  }
  if (!canvas) {
    if (!params.video || params.video.videoWidth <= 0 || params.video.readyState < 2) {
      throw new Error("no video frame");
    }
    canvas = renderVideoFrameCanvas(params.video, {
      rotation: params.rotation,
      flipH: params.flipH,
      flipV: params.flipV,
      cssFilter: params.cssFilter,
    });
  }
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error("toBlob failed"));
    }, "image/png");
  });
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
}
