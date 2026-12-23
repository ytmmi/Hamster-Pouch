/**
 * 作品档案共享组件（`mangaprofile` 与 `bookprofile` 共用）：
 * - 封面（对象 `cover`）
 * - 行内可编辑标题
 * - 父子属性标签区块（`ParentChildTagSection`：`父：子1 子2`，A4 去重）
 * - 开始 / 继续阅读按钮（对象 `read`）
 * - 章节列表（如果有；点击继承 `read` 的蓝图行为）
 * - 简介（可编辑）
 * - 普通标签区块（对象 `tag`，仅无父标签）
 * - 阅读统计（次数 / 时长 / 进度 / 最近阅读）
 * - 可选的 `footer` 插槽（漫画档案放入多格预览 `preview`；图书档案留空）
 */

import { useCallback, useEffect, useMemo, useState, type JSX, type ReactNode } from "react";

import { useApp } from "../../core/AppContext";
import {
  tagAdd,
  tagFileWithParents,
  tagRemove,
  workProfile,
  workUpdateProfile,
} from "../../shared/api";
import { errorTextOf } from "../../shared/api/response";
import type { TagWithParentsItem, WorkProfileView as WorkProfileDto } from "../../shared/types";
import { ParentChildTagSection } from "../shared/ParentChildTagSection";
import {
  WORK_PARENT_TAG_PRESETS,
  partitionFileTags,
} from "../shared/parentChildTags";
import "../workPanels.css";

export interface WorkChapterDisplay {
  key: string;
  title: string;
  subtitle?: string;
}

export interface WorkProfileShellProps {
  panelId: "mangaprofile" | "bookprofile";
  fileId: string | null;
  coverUrl: string | null;
  chapters?: readonly WorkChapterDisplay[];
  onStartRead: (chapterKey?: string | null) => void;
  onCoverClick: () => void;
  onTagClick: (tag: TagWithParentsItem) => void;
  footer?: ReactNode;
}

function formatDuration(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  return `${h}h ${min % 60}m`;
}

export function WorkProfileShell({
  panelId,
  fileId,
  coverUrl,
  chapters = [],
  onStartRead,
  onCoverClick,
  onTagClick,
  footer,
}: WorkProfileShellProps): JSX.Element {
  const { t, repoId, refreshKey, refresh } = useApp();
  const [profile, setProfile] = useState<WorkProfileDto | null>(null);
  const [tags, setTags] = useState<TagWithParentsItem[]>([]);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [editingDesc, setEditingDesc] = useState(false);
  const [descDraft, setDescDraft] = useState("");
  const [newTagDraft, setNewTagDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!repoId || !fileId) {
      setProfile(null);
      setTags([]);
      return;
    }
    try {
      const [p, tg] = await Promise.all([
        workProfile(repoId, fileId),
        tagFileWithParents(repoId, fileId),
      ]);
      setProfile(p);
      setTags(tg);
      setTitleDraft(p.displayTitle ?? p.defaultTitle);
      setDescDraft(p.description ?? "");
      setError(null);
    } catch (err) {
      setError(errorTextOf(t, err));
    }
  }, [repoId, fileId, t]);

  useEffect(() => {
    void reload();
  }, [reload, refreshKey]);

  const partitioned = useMemo(() => partitionFileTags(tags), [tags]);

  const saveTitle = async () => {
    setEditingTitle(false);
    if (!repoId || !fileId || !profile) return;
    try {
      const next = await workUpdateProfile(repoId, fileId, { displayTitle: titleDraft });
      setProfile(next);
      refresh();
    } catch (err) {
      setError(errorTextOf(t, err));
    }
  };

  const saveDesc = async () => {
    setEditingDesc(false);
    if (!repoId || !fileId || !profile) return;
    try {
      const next = await workUpdateProfile(repoId, fileId, { description: descDraft });
      setProfile(next);
    } catch (err) {
      setError(errorTextOf(t, err));
    }
  };

  const addPlainTag = async () => {
    const name = newTagDraft.trim();
    if (!repoId || !fileId || !name) return;
    try {
      await tagAdd({ repoId, fileIds: [fileId], tagName: name });
      setNewTagDraft("");
      await reload();
    } catch (err) {
      setError(errorTextOf(t, err));
    }
  };

  const removePlainTag = async (name: string) => {
    if (!repoId || !fileId) return;
    try {
      await tagRemove({ repoId, fileIds: [fileId], tagName: name });
      await reload();
    } catch (err) {
      setError(errorTextOf(t, err));
    }
  };

  if (!fileId) {
    return <div className="panel-empty">{t("work.profile.empty")}</div>;
  }

  const displayTitle = profile?.displayTitle ?? profile?.defaultTitle ?? "";
  const hasProgress = (profile?.reading.readCount ?? 0) > 0;
  const progressPct = Math.round((profile?.reading.lastProgress ?? 0) * 100);

  return (
    <div className="panel-shell work-profile-panel" data-panel={panelId}>
      {error && <div className="pf-error">{error}</div>}

      <div className="work-profile-hero">
        <button
          type="button"
          className="work-profile-cover"
          onClick={onCoverClick}
          title={displayTitle}
        >
          {coverUrl ? (
            <img src={coverUrl} alt={displayTitle} />
          ) : (
            <div className="manga-card-placeholder">{displayTitle.slice(0, 1) || "?"}</div>
          )}
        </button>

        <div className="work-profile-info">
          {editingTitle ? (
            <input
              type="text"
              className="pf-input work-title-input"
              value={titleDraft}
              autoFocus
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => void saveTitle()}
              onKeyDown={(e) => {
                if (e.key === "Enter") void saveTitle();
                if (e.key === "Escape") setEditingTitle(false);
              }}
            />
          ) : (
            <h1 className="work-profile-title" onClick={() => setEditingTitle(true)}>
              {displayTitle}
            </h1>
          )}

          <div className="work-profile-actions">
            <button
              type="button"
              className="btn-primary"
              onClick={() => onStartRead(profile?.reading.lastChapterKey ?? null)}
            >
              {hasProgress ? t("work.profile.continueReading") : t("work.profile.startReading")}
            </button>
          </div>

          <ParentChildTagSection
            repoId={repoId}
            fileId={fileId}
            groups={partitioned.grouped}
            presets={WORK_PARENT_TAG_PRESETS}
            onChanged={reload}
            onSynced={refresh}
            onError={setError}
            onTagClick={onTagClick}
          />
        </div>
      </div>

      {chapters.length > 0 && (
        <section className="pf-block" data-block="chapters">
          <h2 className="pf-block-title">{t("work.profile.chapters")}</h2>
          <div className="work-chapter-list">
            {chapters.map((ch) => (
              <button
                key={ch.key}
                type="button"
                className="work-chapter-item"
                onClick={() => onStartRead(ch.key)}
              >
                <span>{ch.title}</span>
                {ch.subtitle && <span className="pf-collapsed">{ch.subtitle}</span>}
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="pf-block" data-block="description">
        <h2 className="pf-block-title">{t("work.profile.description")}</h2>
        {editingDesc ? (
          <textarea
            className="pf-textarea"
            value={descDraft}
            autoFocus
            rows={4}
            onChange={(e) => setDescDraft(e.target.value)}
            onBlur={() => void saveDesc()}
          />
        ) : (
          <div
            className="work-profile-desc"
            onClick={() => setEditingDesc(true)}
          >
            {profile?.description || (
              <span className="pf-collapsed">{t("work.profile.descriptionPlaceholder")}</span>
            )}
          </div>
        )}
      </section>

      <section className="pf-block" data-block="plain-tags">
        <h2 className="pf-block-title">{t("work.tags.plainSectionTitle")}</h2>
        <div className="pf-chips">
          {partitioned.plain.map((tag) => (
            <span key={tag.tagId} className="pf-chip pf-chip-tag">
              <button
                type="button"
                className="pf-chip-link"
                onClick={() => onTagClick(tag as TagWithParentsItem)}
              >
                {tag.name}
              </button>
              <button
                type="button"
                className="tag-pill-x"
                title={t("tag.removeTitle")}
                aria-label={t("tag.removeTitle")}
                onClick={() => void removePlainTag(tag.name)}
              >
                ✕
              </button>
            </span>
          ))}
          <input
            type="text"
            className="pf-input work-tag-input"
            value={newTagDraft}
            placeholder="+"
            onChange={(e) => setNewTagDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void addPlainTag();
              }
            }}
          />
        </div>
      </section>

      {profile && (
        <section className="pf-block" data-block="stats">
          <h2 className="pf-block-title">{t("work.profile.stats")}</h2>
          <div className="work-stats-grid">
            <div>
              <span className="pf-collapsed">{t("work.profile.readCount")}</span>
              <strong>{profile.reading.readCount}</strong>
            </div>
            <div>
              <span className="pf-collapsed">{t("work.profile.duration")}</span>
              <strong>{formatDuration(profile.reading.totalDurationSec)}</strong>
            </div>
            <div>
              <span className="pf-collapsed">{t("work.profile.progress")}</span>
              <strong>{progressPct}%</strong>
            </div>
          </div>
        </section>
      )}

      {footer}
    </div>
  );
}
