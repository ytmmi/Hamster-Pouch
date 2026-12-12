/**
 * 程序预览面板的**外部文件拖入**解析器（Windows 资源管理器 `.exe` 拖入）。
 *
 * 保持 `tauri.conf.json` 中 `"dragDropEnabled": false` 以确保 Dockview 与内部拖拽正常；
 * 当用户从资源管理器拖入文件时，利用 WebView2 的
 * `window.chrome.webview.postMessageWithAdditionalObjects` 把 `File` 对象发给宿主，
 * 宿主从 `ICoreWebView2File::Path()` 读出本地绝对路径后经 `program.drop.resolved` 回传。
 */

import type { DragEvent } from "react";

import { listenHp } from "../../shared/events";
import type { ProgramDropResolvedPayload } from "../../shared/types";
import { PROGRAM_DRAG_MIME } from "./programDrag";

interface WebView2Bridge {
  postMessageWithAdditionalObjects: (message: unknown, additionalObjects: unknown[]) => void;
}

function getWebView2Bridge(): WebView2Bridge | null {
  const w = window as unknown as { chrome?: { webview?: Partial<WebView2Bridge> } };
  const wv = w.chrome?.webview;
  if (wv && typeof wv.postMessageWithAdditionalObjects === "function") {
    return wv as WebView2Bridge;
  }
  return null;
}

/** 判断这次拖拽是否来自外部文件（排除面板内部的 `application/x-hp-files`）。 */
export function isExternalFileDrag(e: DragEvent): boolean {
  const types = e.dataTransfer?.types;
  if (!types) return false;
  const list = Array.from(types);
  return list.includes("Files") && !list.includes(PROGRAM_DRAG_MIME);
}

let dropSeq = 0;

/** 把 WebView `DataTransfer.files` 解析为本机绝对路径数组。 */
export async function resolveDroppedFilePaths(files: readonly File[]): Promise<string[]> {
  if (files.length === 0) return [];
  const bridge = getWebView2Bridge();
  if (!bridge) {
    throw new Error("NO_WEBVIEW2_DROP_BRIDGE");
  }
  const requestId = `drop-${Date.now()}-${++dropSeq}`;
  return new Promise<string[]>((resolve, reject) => {
    let settled = false;
    let unlisten: (() => void) | null = null;
    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      unlisten?.();
      reject(new Error("DROP_RESOLVE_TIMEOUT"));
    }, 3000);

    void listenHp<ProgramDropResolvedPayload>("program.drop.resolved", (event) => {
      if (settled || event.payload.requestId !== requestId) return;
      settled = true;
      window.clearTimeout(timer);
      unlisten?.();
      resolve(event.payload.paths);
    })
      .then((off) => {
        if (settled) {
          off();
        } else {
          unlisten = off;
          bridge.postMessageWithAdditionalObjects(
            { hpExternalFileDrop: true, requestId },
            [...files],
          );
        }
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        reject(err);
      });
  });
}
