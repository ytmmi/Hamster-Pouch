/**
 * MCP 实时 UI 控制事件桥接。
 *
 * 订阅经 `shared/events.ts` 派发的 `panel.focus` / `viewer.open` / `bookreader.open`
 * / `mangareader.open` / `music.play` / `layout.changed` 事件，
 * 复用既有 store（`bookReadStore` / `mangaReadStore` / `musicPlayStore`）与 `switchLayer`。
 */

import { useEffect, useRef } from "react";
import type { DockviewApi } from "dockview-react";

import { fileMetadata } from "../shared/api";
import { switchLayer } from "../shared/blueprintRuntime";
import { listenHp } from "../shared/events";
import type { FileItem } from "../shared/types";
import { requestBookRead } from "./bookReadStore";
import { requestMangaRead } from "./mangaReadStore";
import { requestMusicPlay } from "./musicPlayStore";
import { metadataToFileItem, normalizeViewerPanelId } from "./mcpUiBridgeHelpers";

export {
  metadataToFileItem,
  normalizeViewerPanelId,
  parseMusicControlPayload,
  resolveRepoChangedId,
  type MusicControlAction,
  type MusicControlPayload,
  type ViewerPanelTarget,
} from "./mcpUiBridgeHelpers";

export interface PanelFocusEventPayload {
  panelId: string;
  floating?: boolean;
  layerKey?: string | null;
}

export interface ViewerOpenEventPayload {
  repoId?: string | null;
  fileId: string;
  panelId?: string | null;
}

export interface BookReaderOpenEventPayload {
  repoId?: string | null;
  fileId: string;
  pageIndex?: number | null;
  cursor?: string | null;
}

export interface MangaReaderOpenEventPayload {
  repoId?: string | null;
  fileId: string;
  chapterKey?: string | null;
  pageIndex?: number | null;
}

export interface MusicPlayEventPayload {
  repoId?: string | null;
  fileId: string;
}

export interface UseMcpUiBridgeOptions {
  repoId: string | null;
  focusPanel: (id: string, floating?: boolean) => void;
  setSelectedFile: (file: FileItem | null) => void;
  setSelectedIds: (ids: Set<string>) => void;
  getDockview: () => DockviewApi | null;
  refresh: () => void;
}

export function useMcpUiBridge(opts: UseMcpUiBridgeOptions): void {
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    const unsubs: Array<Promise<() => void>> = [];

    unsubs.push(
      listenHp<PanelFocusEventPayload>("panel.focus", (e) => {
        const { panelId, floating, layerKey } = e.payload;
        if (!panelId) return;
        const cur = optsRef.current;
        if (layerKey && cur.repoId) {
          void switchLayer(cur.repoId, layerKey, cur.getDockview()).then(() => {
            optsRef.current.focusPanel(panelId, Boolean(floating));
          });
          return;
        }
        cur.focusPanel(panelId, Boolean(floating));
      }),
    );

    unsubs.push(
      listenHp<ViewerOpenEventPayload>("viewer.open", (e) => {
        const { fileId, panelId, repoId: eventRepoId } = e.payload;
        const cur = optsRef.current;
        const effectiveRepoId = eventRepoId || cur.repoId;
        if (!fileId || !effectiveRepoId) return;
        const target = normalizeViewerPanelId(panelId);
        void fileMetadata({ repoId: effectiveRepoId, fileId })
          .then((meta) => {
            const item = metadataToFileItem(meta);
            optsRef.current.setSelectedIds(new Set([item.id]));
            optsRef.current.setSelectedFile(item);
            optsRef.current.focusPanel(target);
          })
          .catch(() => {
            optsRef.current.focusPanel(target);
          });
      }),
    );

    unsubs.push(
      listenHp<BookReaderOpenEventPayload>("bookreader.open", (e) => {
        const { fileId, pageIndex, cursor } = e.payload;
        if (!fileId) return;
        requestBookRead(fileId, pageIndex ?? null, cursor ?? null);
        optsRef.current.focusPanel("bookreader");
      }),
    );

    unsubs.push(
      listenHp<MangaReaderOpenEventPayload>("mangareader.open", (e) => {
        const { fileId, chapterKey, pageIndex } = e.payload;
        if (!fileId) return;
        requestMangaRead(fileId, chapterKey ?? null, pageIndex ?? 0);
        optsRef.current.focusPanel("mangareader");
      }),
    );

    unsubs.push(
      listenHp<MusicPlayEventPayload>("music.play", (e) => {
        const { fileId } = e.payload;
        if (!fileId) return;
        requestMusicPlay(fileId);
        optsRef.current.focusPanel("music");
      }),
    );

    unsubs.push(
      listenHp<{ source?: string }>("layout.changed", () => {
        optsRef.current.refresh();
      }),
    );

    return () => {
      for (const p of unsubs) {
        void p.then((fn) => fn());
      }
    };
  }, []);
}
