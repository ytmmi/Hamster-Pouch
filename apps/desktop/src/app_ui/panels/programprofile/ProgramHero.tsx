/**
 * 程序档案的头图与标题区：封面（原图 → 图标 → 文字封面）+ 点击直编的名称与版本。
 */

import { useRef, useState, type DragEvent, type JSX } from "react";

import { useApp } from "../../core/AppContext";
import type { TranslationKey } from "../../i18n";
import { assetUrl } from "../../shared/assetUrl";
import { isExternalFileDrag, resolveDroppedFilePaths } from "../programpreview/programExternalDrop";
import { TextCover } from "../programpreview/ProgramIcon";
import { orPlaceholder } from "../programpreview/programView";

const COVER_DROP_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".svg", ".ico"]);

function isCoverImageFile(path: string): boolean {
  const lower = path.toLowerCase();
  for (const ext of COVER_DROP_EXTS) {
    if (lower.endsWith(ext)) return true;
  }
  return false;
}

export interface ProgramHeroProps {
  name: string;
  dirRelativePath: string;
  version: string | null;
  engine: string | null;
  coverPath: string | null;
  iconPath: string | null;
  iconRev?: number;
  busy: boolean;
  onSaveName: (next: string) => Promise<void>;
  onSaveVersion: (next: string) => Promise<void>;
  onOpenCoverMenu: (x: number, y: number) => void;
  onDropCustomCover: (sourcePath: string) => Promise<void>;
  onError: (message: string) => void;
}

export function ProgramHero({
  name,
  dirRelativePath,
  version,
  engine,
  coverPath,
  iconPath,
  iconRev = 0,
  busy,
  onSaveName,
  onSaveVersion,
  onOpenCoverMenu,
  onDropCustomCover,
  onError,
}: ProgramHeroProps): JSX.Element {
  const { t } = useApp();
  const [editingField, setEditingField] = useState<"name" | "version" | null>(null);
  const [draft, setDraft] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const dragDepthRef = useRef(0);

  const isIconFallback = coverPath === null && iconPath !== null;
  const isIconCover =
    isIconFallback ||
    (coverPath === null && iconPath === null) ||
    (coverPath !== null && coverPath.toLowerCase().endsWith(".ico"));
  const imagePath = coverPath ?? iconPath;
  const coverSrc = imagePath
    ? isIconFallback && iconRev > 0
      ? `${assetUrl(imagePath)}?v=${iconRev}`
      : assetUrl(imagePath)
    : null;

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setDragOver(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (!dragOver) setDragOver(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!isExternalFileDrag(e)) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setDragOver(false);
    }
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setDragOver(false);
    if (busy) return;
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length === 0) return;
    try {
      const paths = await resolveDroppedFilePaths(files);
      const imagePathFound = paths.find(isCoverImageFile);
      if (!imagePathFound) {
        onError(t("program.profile.dropCoverOnlyImage"));
        return;
      }
      await onDropCustomCover(imagePathFound);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "NO_WEBVIEW2_DROP_BRIDGE") {
        onError(t("program.drop.unavailable"));
      } else {
        onError(msg);
      }
    }
  };

  const commit = async () => {
    const field = editingField;
    setEditingField(null);
    if (field === "name") await onSaveName(draft);
    if (field === "version") await onSaveVersion(draft);
  };

  return (
    <div className="pf-hero-media-and-head">
      <div
        className={`pf-cover${isIconCover ? " pf-cover-square" : ""}${dragOver ? " drag-over" : ""}`}
        title={t("program.profile.coverHint")}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={(e) => void handleDrop(e)}
        onContextMenu={(e) => {
          e.preventDefault();
          onOpenCoverMenu(e.clientX, e.clientY);
        }}
      >
        {coverSrc ? (
          <img
            className={isIconFallback ? "pf-cover-img pf-cover-icon-fallback" : "pf-cover-img"}
            src={coverSrc}
            alt={name}
            draggable={false}
          />
        ) : (
          <TextCover name={name} size={180} />
        )}
        {dragOver && (
          <div className="pf-cover-drop-hint">{t("program.profile.dropCoverHint")}</div>
        )}
        <button
          type="button"
          className="pf-cover-pick"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            onOpenCoverMenu(rect.left, rect.bottom + 4);
          }}
          title={t("program.profile.coverHint")}
        >
          {t("program.profile.cover")}
        </button>
      </div>

      <div className="pf-head-fields">
        {editingField === "name" ? (
          <input
            className="pf-edit pf-title-edit"
            autoFocus
            disabled={busy}
            value={draft}
            onChange={(e) => setDraft(e.currentTarget.value)}
            onBlur={() => void commit()}
            onKeyDown={(e) => {
              if (e.key === "Enter") void commit();
              if (e.key === "Escape") setEditingField(null);
            }}
          />
        ) : (
          <h1
            className="pf-title pf-editable"
            title={t("program.profile.editName")}
            tabIndex={0}
            role="button"
            onClick={() => {
              setEditingField("name");
              setDraft(name);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setEditingField("name");
                setDraft(name);
              }
            }}
          >
            {orPlaceholder(name)}
          </h1>
        )}

        <div className="pf-sub-row">
          <span className="pf-field-label">{t("program.profile.version")}</span>
          {editingField === "version" ? (
            <input
              className="pf-edit pf-version-edit"
              autoFocus
              disabled={busy}
              value={draft}
              onChange={(e) => setDraft(e.currentTarget.value)}
              onBlur={() => void commit()}
              onKeyDown={(e) => {
                if (e.key === "Enter") void commit();
                if (e.key === "Escape") setEditingField(null);
              }}
            />
          ) : (
            <span
              className="pf-version pf-editable"
              title={t("program.profile.editVersion")}
              tabIndex={0}
              role="button"
              onClick={() => {
                setEditingField("version");
                setDraft(version ?? "");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setEditingField("version");
                  setDraft(version ?? "");
                }
              }}
            >
              {orPlaceholder(version, t("program.profile.versionUnknown"))}
            </span>
          )}
          <span className="pf-path-badge" title={dirRelativePath}>
            {dirRelativePath}
          </span>
          {engine && (
            <span className="pf-engine-badge">
              {t(`program.engine.${engine}` as TranslationKey)}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
