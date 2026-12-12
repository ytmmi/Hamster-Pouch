/**
 * 程序档案的头图与标题区：封面（原图 → 图标 → 文字封面）+ 点击直编的名称与版本。
 */

import { useState, type JSX } from "react";

import { useApp } from "../../core/AppContext";
import { assetUrl } from "../../shared/assetUrl";
import { TextCover } from "../programpreview/ProgramIcon";
import { orPlaceholder } from "../programpreview/programView";

export interface ProgramHeroProps {
  name: string;
  dirRelativePath: string;
  version: string | null;
  coverPath: string | null;
  iconPath: string | null;
  iconRev?: number;
  busy: boolean;
  onSaveName: (next: string) => Promise<void>;
  onSaveVersion: (next: string) => Promise<void>;
  onOpenCoverMenu: (x: number, y: number) => void;
}

export function ProgramHero({
  name,
  dirRelativePath,
  version,
  coverPath,
  iconPath,
  iconRev = 0,
  busy,
  onSaveName,
  onSaveVersion,
  onOpenCoverMenu,
}: ProgramHeroProps): JSX.Element {
  const { t } = useApp();
  const [editingField, setEditingField] = useState<"name" | "version" | null>(null);
  const [draft, setDraft] = useState("");

  const isIconFallback = coverPath === null && iconPath !== null;
  const imagePath = coverPath ?? iconPath;
  const coverSrc = imagePath
    ? isIconFallback && iconRev > 0
      ? `${assetUrl(imagePath)}?v=${iconRev}`
      : assetUrl(imagePath)
    : null;

  const commit = async () => {
    const field = editingField;
    setEditingField(null);
    if (field === "name") await onSaveName(draft);
    if (field === "version") await onSaveVersion(draft);
  };

  return (
    <div className="pf-hero-media-and-head">
      <div
        className="pf-cover"
        title={t("program.profile.coverHint")}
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
            onClick={() => {
              setEditingField("name");
              setDraft(name);
            }}
          >
            {orPlaceholder(name)}
          </h1>
        )}

        <div className="pf-sub-row">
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
              onClick={() => {
                setEditingField("version");
                setDraft(version ?? "");
              }}
            >
              {orPlaceholder(version)}
            </span>
          )}
          <span className="pf-path-badge" title={dirRelativePath}>
            {dirRelativePath}
          </span>
        </div>
      </div>
    </div>
  );
}
