/**
 * 作品档案快捷操作条：星级评分、标记管理、加入相册、定位文件、复制路径。
 */

import { useRef, useState, type JSX, type ReactNode } from "react";

import type { Translate } from "../../i18n";
import { ContextMenu } from "../../menu/ContextMenu";
import { useDismissableLayer } from "../../menu/useDismissableLayer";
import {
  albumAddMember,
  albumList,
  filePath,
  fileSetMarks,
  ratingSet,
  workReveal,
} from "../../shared/api";
import { errorTextOf } from "../../shared/api/response";
import type { PanelMarksState } from "../../shared/panelMarks";
import type { AlbumItem } from "../../shared/types";
import { ObjectMarkMenuTree } from "../markMenu";
import { FolderOpenIcon, RatingStarIcon, TagIcon } from "../shared/icons";

export interface WorkProfileActionsProps {
  repoId: string | null;
  fileId: string;
  relativePath: string;
  rating: number | null;
  marks: readonly string[];
  availableMarks: readonly string[];
  panelMarks: PanelMarksState;
  onPersistPanelMarks: (next: PanelMarksState) => void;
  onRatingChanged: (next: number) => void;
  onChanged: () => void | Promise<void>;
  onStatus: (msg: string, type?: "ok" | "error" | "info") => void;
  extraButton?: ReactNode;
  t: Translate;
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // WebView2 在异步 await 后可能拒绝 Clipboard API，回退到 textarea + execCommand。
    }
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "true");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  textarea.style.top = "-9999px";
  document.body.appendChild(textarea);
  try {
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    if (!document.execCommand("copy")) {
      throw new Error("execCommand copy failed");
    }
  } finally {
    document.body.removeChild(textarea);
  }
}

export function WorkProfileActions({
  repoId,
  fileId,
  relativePath,
  rating,
  marks,
  availableMarks,
  panelMarks,
  onPersistPanelMarks,
  onRatingChanged,
  onChanged,
  onStatus,
  extraButton,
  t,
}: WorkProfileActionsProps): JSX.Element {
  const [markAnchor, setMarkAnchor] = useState<{ x: number; y: number } | null>(null);
  const [albumAnchor, setAlbumAnchor] = useState<{ x: number; y: number } | null>(null);
  const [albums, setAlbums] = useState<AlbumItem[]>([]);
  const [copied, setCopied] = useState(false);
  const markBtnRef = useRef<HTMLButtonElement>(null);
  const albumBtnRef = useRef<HTMLButtonElement>(null);

  useDismissableLayer({
    active: markAnchor !== null,
    triggerRef: markBtnRef,
    onDismiss: () => setMarkAnchor(null),
  });

  useDismissableLayer({
    active: albumAnchor !== null,
    triggerRef: albumBtnRef,
    onDismiss: () => setAlbumAnchor(null),
  });

  const handleSetRating = async (star: number) => {
    if (!repoId) return;
    const next = rating === star ? 0 : star;
    try {
      await ratingSet({ repoId, fileId, rating: next });
      onRatingChanged(next);
    } catch (err) {
      onStatus(errorTextOf(t, err), "error");
    }
  };

  const handleToggleMark = async (mark: string, on: boolean) => {
    if (!repoId) return;
    try {
      await fileSetMarks({
        repoId,
        fileIds: [fileId],
        add: on ? [mark] : [],
        remove: on ? [] : [mark],
      });
      await onChanged();
    } catch (err) {
      onStatus(errorTextOf(t, err), "error");
    }
  };

  const handleOpenAlbumMenu = () => {
    const rect = albumBtnRef.current?.getBoundingClientRect();
    if (!rect || !repoId) return;
    setAlbumAnchor((prev) => (prev ? null : { x: rect.left, y: rect.bottom + 4 }));
    void albumList({ repoId })
      .then(setAlbums)
      .catch(() => setAlbums([]));
  };

  const handleAddToAlbum = async (album: AlbumItem) => {
    setAlbumAnchor(null);
    if (!repoId) return;
    try {
      await albumAddMember({ repoId, albumId: album.id, fileIds: [fileId] });
      onStatus(album.name, "ok");
    } catch (err) {
      onStatus(errorTextOf(t, err), "error");
    }
  };

  const handleReveal = async () => {
    if (!repoId) return;
    try {
      await workReveal(repoId, fileId);
    } catch (err) {
      onStatus(errorTextOf(t, err), "error");
    }
  };

  const handleCopyPath = async () => {
    try {
      const fullPath = repoId
        ? await filePath({ repoId, fileId }).catch(() => relativePath)
        : relativePath;
      await copyTextToClipboard(fullPath);
      onStatus(t("work.profile.pathCopied"), "ok");
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch (err) {
      onStatus(errorTextOf(t, err), "error");
    }
  };

  const currentStar = rating ?? 0;

  return (
    <div className="wp-actions-bar">
      <div className="wp-stars" role="group" aria-label={t("work.profile.rating")}>
        {[1, 2, 3, 4, 5].map((star) => (
          <button
            key={star}
            type="button"
            className={`wp-star-btn${currentStar >= star ? " is-filled" : ""}`}
            onClick={() => void handleSetRating(star)}
            title={`${star}★`}
            aria-label={`${star}★`}
          >
            <RatingStarIcon size={15} filled={currentStar >= star} />
          </button>
        ))}
      </div>

      <button
        ref={markBtnRef}
        type="button"
        className="wp-action-btn"
        onClick={() => {
          const rect = markBtnRef.current?.getBoundingClientRect();
          if (!rect) return;
          setMarkAnchor((prev) => (prev ? null : { x: rect.left, y: rect.bottom + 4 }));
        }}
      >
        <TagIcon size={13} />
        <span>{t("preview.filter.marks")}</span>
      </button>

      <button
        ref={albumBtnRef}
        type="button"
        className="wp-action-btn"
        onClick={handleOpenAlbumMenu}
      >
        <span>{t("work.profile.addToAlbum")}</span>
      </button>

      {extraButton}

      <button
        type="button"
        className="wp-action-btn"
        onClick={() => void handleReveal()}
        title={t("work.profile.reveal")}
      >
        <FolderOpenIcon size={13} />
        <span>{t("work.profile.reveal")}</span>
      </button>

      <button
        type="button"
        className="wp-action-btn"
        onClick={() => void handleCopyPath()}
        title={relativePath}
      >
        <span>{copied ? t("work.profile.pathCopied") : t("work.profile.copyPath")}</span>
      </button>

      {markAnchor && (
        <ContextMenu x={markAnchor.x} y={markAnchor.y}>
          <ObjectMarkMenuTree
            ownMarks={marks}
            partialMarks={[]}
            inheritedMarks={[]}
            extraMarks={availableMarks}
            marks={panelMarks}
            onPersistMarks={onPersistPanelMarks}
            onToggleObjectMark={(m, on) => void handleToggleMark(m, on)}
            onClose={() => setMarkAnchor(null)}
          />
        </ContextMenu>
      )}

      {albumAnchor && (
        <ContextMenu x={albumAnchor.x} y={albumAnchor.y}>
          {albums.length === 0 ? (
            <span className="menu-item dim">{t("work.profile.noAlbums")}</span>
          ) : (
            <div className="pv-menu-scroll">
              {albums.map((album) => (
                <button
                  key={album.id}
                  type="button"
                  className="menu-item"
                  onClick={() => void handleAddToAlbum(album)}
                >
                  {album.name}
                </button>
              ))}
            </div>
          )}
        </ContextMenu>
      )}
    </div>
  );
}
