/**
 * 程序档案的简介区块：点击直接行内编辑，长文本支持展开/收起。
 */

import { useState, type JSX } from "react";

import { useApp } from "../../core/AppContext";
import { orPlaceholder } from "../programpreview/programView";

export interface ProgramMetaSectionProps {
  description: string | null;
  busy: boolean;
  onSaveDescription: (next: string) => Promise<void>;
}

export function ProgramMetaSection({
  description,
  busy,
  onSaveDescription,
}: ProgramMetaSectionProps): JSX.Element {
  const { t } = useApp();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [expanded, setExpanded] = useState(false);

  const commit = async () => {
    setEditing(false);
    await onSaveDescription(draft);
  };

  if (editing) {
    return (
      <div className="pf-desc-edit-wrap">
        <span className="pf-field-label">{t("program.profile.description")}</span>
        <textarea
          className="pf-edit pf-desc-edit"
          autoFocus
          disabled={busy}
          value={draft}
          onChange={(e) => setDraft(e.currentTarget.value)}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void commit();
            if (e.key === "Escape") setEditing(false);
          }}
        />
      </div>
    );
  }

  return (
    <div className="pf-desc-row">
      <div className="pf-desc-inline">
        <span className="pf-field-label">{t("program.profile.description")}</span>
        <p
          className={`pf-desc pf-editable${expanded ? " expanded" : ""}`}
          title={t("program.profile.editDescription")}
          tabIndex={0}
          role="button"
          onClick={() => {
            setEditing(true);
            setDraft(description ?? "");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              setEditing(true);
              setDraft(description ?? "");
            }
          }}
        >
          {orPlaceholder(description, t("program.profile.descriptionEmpty"))}
        </p>
      </div>
      <div className="pf-desc-actions">
        {(description ?? "").trim().length > 60 && (
          <button
            type="button"
            className="pf-link"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? t("program.profile.collapseDesc") : t("program.profile.expandDesc")}
          </button>
        )}
        <button
          type="button"
          className="pf-link"
          disabled={busy}
          onClick={() => {
            setEditing(true);
            setDraft(description ?? "");
          }}
        >
          {t("program.profile.editDescription")}
        </button>
      </div>
    </div>
  );
}
