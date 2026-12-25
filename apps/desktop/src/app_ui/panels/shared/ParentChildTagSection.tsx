/**
 * 共享父子标签区块（`父：子1 子2`）：用于漫画档案、图书档案、程序档案。
 */

import { useCallback, useState, type JSX, type KeyboardEvent } from "react";

import { useApp } from "../../core/AppContext";
import { tagAddParentChild, tagRemove } from "../../shared/api";
import { errorTextOf } from "../../shared/api/response";
import type { TagWithParentsItem } from "../../shared/types";
import {
  parseParentChildInput,
  type ParentChildTagGroup,
  type TagWithParentsLike,
} from "./parentChildTags";

export interface ParentChildTagSectionProps {
  repoId: string | null;
  fileId: string;
  groups: readonly ParentChildTagGroup[];
  presets: readonly string[];
  onChanged: () => Promise<void> | void;
  onSynced?: () => void;
  onError?: (message: string) => void;
  onTagClick?: (tag: TagWithParentsItem) => void;
}

export function ParentChildTagSection({
  repoId,
  fileId,
  groups,
  presets,
  onChanged,
  onSynced,
  onError,
  onTagClick,
}: ParentChildTagSectionProps): JSX.Element {
  const { t } = useApp();
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [parentDraft, setParentDraft] = useState("");
  const [childrenDraft, setChildrenDraft] = useState("");

  const submit = useCallback(async () => {
    if (!repoId || !fileId || busy) return;
    const rawParent = parentDraft.trim();
    const rawChildren = childrenDraft.trim();
    let parent = rawParent;
    let children: string[] = [];

    if (!rawChildren && (rawParent.includes("：") || rawParent.includes(":"))) {
      const parsed = parseParentChildInput(rawParent);
      if (parsed) {
        parent = parsed.parent;
        children = parsed.children;
      }
    } else if (rawParent && rawChildren) {
      children = Array.from(
        new Set(rawChildren.split(/\s+/).map((s) => s.trim()).filter(Boolean)),
      );
    }

    if (!parent || children.length === 0) return;
    setBusy(true);
    try {
      await tagAddParentChild(repoId, fileId, parent, children);
      setParentDraft("");
      setChildrenDraft("");
      setAdding(false);
      await onChanged();
      onSynced?.();
    } catch (err) {
      onError?.(errorTextOf(t, err));
    } finally {
      setBusy(false);
    }
  }, [repoId, fileId, busy, parentDraft, childrenDraft, onChanged, onSynced, onError, t]);

  const removeChild = useCallback(
    async (child: TagWithParentsLike) => {
      if (!repoId || !fileId || busy) return;
      setBusy(true);
      try {
        await tagRemove({ repoId, fileIds: [fileId], tagName: child.name });
        await onChanged();
        onSynced?.();
      } catch (err) {
        onError?.(errorTextOf(t, err));
      } finally {
        setBusy(false);
      }
    },
    [repoId, fileId, busy, onChanged, onSynced, onError, t],
  );

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void submit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      setAdding(false);
    }
  };

  return (
    <div className="pf-parent-tags" data-block="parent-tags">
      <div className="pf-parent-tags-head">
        <span className="pf-block-title">{t("work.tags.parentSectionTitle")}</span>
        <button
          type="button"
          className="pf-tag-add-btn"
          title={t("work.tags.addParentChild")}
          disabled={busy || !repoId}
          onClick={() => setAdding((v) => !v)}
        >
          +
        </button>
      </div>

      {groups.length === 0 && !adding && (
        <span className="pf-collapsed">{t("work.tags.empty")}</span>
      )}

      {groups.map((group) => (
        <div key={group.parentName} className="pf-parent-tag-row">
          <span className="pf-parent-tag-key">{group.parentName}：</span>
          <div className="pf-parent-tag-values">
            {group.children.map((child) => (
              <span key={child.tagId} className="pf-chip pf-chip-tag">
                {onTagClick ? (
                  <button
                    type="button"
                    className="pf-chip-link"
                    onClick={() => onTagClick(child as TagWithParentsItem)}
                  >
                    {child.name}
                  </button>
                ) : (
                  child.name
                )}
                <button
                  type="button"
                  className="tag-pill-x"
                  title={t("tag.removeTitle")}
                  aria-label={t("tag.removeTitle")}
                  disabled={busy}
                  onClick={(e) => {
                    e.stopPropagation();
                    void removeChild(child);
                  }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      ))}

      {adding && (
        <div className="pf-parent-tag-editor">
          <div className="pf-parent-tag-presets">
            {presets.map((preset) => (
              <button
                key={preset}
                type="button"
                className={`pf-chip pf-preset-chip${parentDraft === preset ? " active" : ""}`}
                onClick={() => setParentDraft(preset)}
              >
                {preset}
              </button>
            ))}
          </div>
          <div className="pf-parent-tag-inputs">
            <input
              type="text"
              className="pf-input"
              placeholder={t("work.tags.parentPlaceholder")}
              value={parentDraft}
              onChange={(e) => setParentDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={busy}
            />
            <span className="pf-parent-tag-sep">：</span>
            <input
              type="text"
              className="pf-input"
              placeholder={t("work.tags.childrenPlaceholder")}
              value={childrenDraft}
              onChange={(e) => setChildrenDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              disabled={busy}
            />
            <button
              type="button"
              className="btn-primary small"
              disabled={busy}
              onClick={() => void submit()}
            >
              {t("work.tags.addParentChild")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
