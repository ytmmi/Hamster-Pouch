/**
 * 作品档案共享组件（`mangaprofile` 与 `bookprofile` 共用）：
 * - 杂志感柔和封面氛围 Hero + 模块化 Bento 区块
 * - 封面（对象 `cover`，`2:3` 图书 / `3:4` 漫画）
 * - 行内可编辑标题（Enter / 失焦提交，Esc 取消）
 * - 36px 主 CTA（开始/继续阅读）+ 内联阅读进度条
 * - 父子属性标签区块（`ParentChildTagSection`）
 * - 可搜索、可正/倒序切换的章节列表
 * - 简介卡片、普通标签胶囊、阅读统计指标卡
 * - 可选的 `footer` 插槽（漫画档案放入多格预览 `preview`；图书档案留空）
 */

import { useCallback, useEffect, useMemo, useState, type JSX, type ReactNode } from "react";

import { useApp } from "../../core/AppContext";
import { useAllMarks } from "../../core/markStore";
import { usePanelMarks } from "../../core/panelMarksStore";
import {
  tagAdd,
  tagFileWithParents,
  tagRemove,
  workProfile,
  workUpdateProfile,
} from "../../shared/api";
import { errorTextOf } from "../../shared/api/response";
import { formatByteSize } from "../../shared/format";
import type { RelatedWorkItem, TagWithParentsItem, WorkProfileView as WorkProfileDto } from "../../shared/types";
import { BookOpenIcon, SearchIcon, SortAscIcon, SortDescIcon } from "../shared/icons";
import { ParentChildTagSection } from "../shared/ParentChildTagSection";
import {
  WORK_PARENT_TAG_PRESETS,
  partitionFileTags,
} from "../shared/parentChildTags";
import { WorkProfileActions } from "./WorkProfileActions";
import { WorkProfileHistory } from "./WorkProfileHistory";
import { WorkProfileRelated } from "./WorkProfileRelated";
import {
  clampProgressPercent,
  filterAndOrderChapters,
  formatLastReadTime,
  formatReadingDuration,
} from "./workProfileHelpers";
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
  coverSlot?: ReactNode;
  coverAspect?: "2/3" | "3/4";
  chapters?: readonly WorkChapterDisplay[];
  extraMeta?: ReactNode;
  extraActionButton?: ReactNode;
  onStartRead: (chapterKey?: string | null, pageIndex?: number) => void;
  onCoverClick: () => void;
  onTagClick: (tag: TagWithParentsItem) => void;
  footer?: ReactNode;
}

export function WorkProfileShell({
  panelId,
  fileId,
  coverUrl,
  coverSlot,
  coverAspect = "3/4",
  chapters = [],
  extraMeta,
  extraActionButton,
  onStartRead,
  onCoverClick,
  onTagClick,
  footer,
}: WorkProfileShellProps): JSX.Element {
  const { t, repoId, refreshKey, refresh, status, setSelectedFile } = useApp();
  const allMarks = useAllMarks();
  const { marks: panelMarks, persist: persistPanelMarks } = usePanelMarks(repoId);
  const [profile, setProfile] = useState<WorkProfileDto | null>(null);
  const [tags, setTags] = useState<TagWithParentsItem[]>([]);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [editingDesc, setEditingDesc] = useState(false);
  const [descDraft, setDescDraft] = useState("");
  const [newTagDraft, setNewTagDraft] = useState("");
  const [chapterQuery, setChapterQuery] = useState("");
  const [chapterDesc, setChapterDesc] = useState(false);
  const [failedCoverSrc, setFailedCoverSrc] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setEditingTitle(false);
    setEditingDesc(false);
    setChapterQuery("");
  }, [fileId]);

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

  const visibleChapters = useMemo(
    () => filterAndOrderChapters(chapters, chapterQuery, chapterDesc),
    [chapters, chapterQuery, chapterDesc],
  );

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
  const progressPct = clampProgressPercent(profile?.reading.lastProgress);
  const durationLabel = formatReadingDuration(profile?.reading.totalDurationSec, {
    hours: (h, m) => t("work.profile.durationHours", { hours: h, minutes: m }),
    minutes: (m) => t("work.profile.durationMinutes", { minutes: m }),
    seconds: (s) => t("work.profile.durationSeconds", { seconds: s }),
    empty: "—",
  });
  const lastReadLabel = formatLastReadTime(profile?.reading.lastReadAt, "—");

  return (
    <div className="panel-shell wp-panel" data-panel={panelId}>
      {error && <div className="pf-error">{error}</div>}

      <div className="wp-hero">
        {coverUrl && coverUrl !== failedCoverSrc && (
          <div
            className="wp-hero-backdrop"
            style={{ backgroundImage: `url(${JSON.stringify(coverUrl)})` }}
            aria-hidden="true"
          />
        )}
        <div className="wp-hero-inner">
          <button
            type="button"
            className={`wp-hero-cover${coverAspect === "2/3" ? " is-book" : " is-manga"}`}
            onClick={onCoverClick}
            title={displayTitle}
          >
            {coverSlot ? (
              coverSlot
            ) : coverUrl && coverUrl !== failedCoverSrc ? (
              <img
                src={coverUrl}
                alt={displayTitle}
                onError={() => setFailedCoverSrc(coverUrl)}
              />
            ) : (
              <div className="manga-card-placeholder">{displayTitle.slice(0, 1) || "?"}</div>
            )}
          </button>

          <div className="wp-hero-info">
            {editingTitle ? (
              <input
                type="text"
                className="pf-input wp-title-input"
                value={titleDraft}
                autoFocus
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => void saveTitle()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void saveTitle();
                  if (e.key === "Escape") {
                    setTitleDraft(displayTitle);
                    setEditingTitle(false);
                  }
                }}
              />
            ) : (
              <h1
                className="wp-title"
                title={t("work.profile.editHint")}
                onClick={() => setEditingTitle(true)}
              >
                {displayTitle}
              </h1>
            )}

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

            <div className="wp-cta-row">
              <button
                type="button"
                className="wp-cta-btn"
                onClick={() =>
                  onStartRead(
                    profile?.reading.lastChapterKey ?? null,
                    profile?.reading.lastPageIndex ?? 0,
                  )
                }
              >
                <BookOpenIcon size={16} />
                <span>
                  {hasProgress ? t("work.profile.continueReading") : t("work.profile.startReading")}
                </span>
              </button>

              {progressPct > 0 && (
                <div className="wp-cta-progress">
                  <div className="wp-progress-track">
                    <div className="wp-progress-fill" style={{ width: `${progressPct}%` }} />
                  </div>
                  <span className="wp-progress-text">
                    {t("work.profile.progressLabel", { percent: progressPct })}
                  </span>
                </div>
              )}
            </div>

            {profile && (
              <>
                <div className="wp-meta-strip">
                  <span className="wp-meta-pill">{profile.mediaType.toUpperCase()}</span>
                  <span className="wp-meta-item">{formatByteSize(profile.size)}</span>
                  <span className="wp-meta-item">{formatLastReadTime(profile.mtime, "—")}</span>
                  {extraMeta}
                </div>
                <WorkProfileActions
                  repoId={repoId}
                  fileId={fileId}
                  relativePath={profile.relativePath}
                  rating={profile.rating}
                  marks={profile.marks}
                  availableMarks={allMarks}
                  panelMarks={panelMarks}
                  onPersistPanelMarks={persistPanelMarks}
                  onRatingChanged={(next) =>
                    setProfile((prev) => (prev ? { ...prev, rating: next } : prev))
                  }
                  onChanged={reload}
                  onStatus={status}
                  extraButton={extraActionButton}
                  t={t}
                />
              </>
            )}
          </div>
        </div>
      </div>

      <div className="wp-body">
        {profile && (
          <section className="wp-card wp-card-stats" data-block="stats">
            <h2 className="wp-section-title">{t("work.profile.stats")}</h2>
            <div className="wp-metrics-grid">
              <div className="wp-metric-card">
                <span className="wp-metric-label">{t("work.profile.readCount")}</span>
                <strong className="wp-metric-value">{profile.reading.readCount}</strong>
              </div>
              <div className="wp-metric-card">
                <span className="wp-metric-label">{t("work.profile.duration")}</span>
                <strong className="wp-metric-value">{durationLabel}</strong>
              </div>
              <div className="wp-metric-card">
                <span className="wp-metric-label">{t("work.profile.progress")}</span>
                <strong className="wp-metric-value">{progressPct}%</strong>
                <div className="wp-progress-track wp-metric-bar">
                  <div className="wp-progress-fill" style={{ width: `${progressPct}%` }} />
                </div>
              </div>
              <div className="wp-metric-card">
                <span className="wp-metric-label">{t("work.profile.lastRead")}</span>
                <strong className="wp-metric-value wp-metric-date">{lastReadLabel}</strong>
              </div>
            </div>
          </section>
        )}

        <section className="wp-card" data-block="description">
          <h2 className="wp-section-title">{t("work.profile.description")}</h2>
          {editingDesc ? (
            <textarea
              className="pf-textarea wp-desc-textarea"
              value={descDraft}
              autoFocus
              rows={4}
              onChange={(e) => setDescDraft(e.target.value)}
              onBlur={() => void saveDesc()}
            />
          ) : (
            <div className="wp-desc" onClick={() => setEditingDesc(true)}>
              {profile?.description || (
                <span className="wp-muted">{t("work.profile.descriptionPlaceholder")}</span>
              )}
            </div>
          )}
        </section>

        {chapters.length > 0 && (
          <section className="wp-card" data-block="chapters">
            <div className="wp-section-head">
              <div className="wp-section-title-group">
                <h2 className="wp-section-title">{t("work.profile.chapters")}</h2>
                <span className="wp-count-pill">
                  {t("work.profile.chapterCount", { count: chapters.length })}
                </span>
              </div>
              <div className="wp-chapter-tools">
                <div className="wp-chapter-search">
                  <span className="wp-chapter-search-icon" aria-hidden="true">
                    <SearchIcon size={12} />
                  </span>
                  <input
                    type="search"
                    value={chapterQuery}
                    onChange={(e) => setChapterQuery(e.target.value)}
                    placeholder={t("work.profile.chapterSearch")}
                    aria-label={t("work.profile.chapterSearch")}
                  />
                </div>
                <button
                  type="button"
                  className="wp-order-btn"
                  onClick={() => setChapterDesc((v) => !v)}
                  title={
                    chapterDesc
                      ? t("work.profile.chapterOrderDesc")
                      : t("work.profile.chapterOrderAsc")
                  }
                >
                  {chapterDesc ? <SortDescIcon size={13} /> : <SortAscIcon size={13} />}
                  <span>
                    {chapterDesc
                      ? t("work.profile.chapterOrderDesc")
                      : t("work.profile.chapterOrderAsc")}
                  </span>
                </button>
              </div>
            </div>

            {visibleChapters.length === 0 ? (
              <div className="wp-muted">{t("work.profile.chaptersEmptySearch")}</div>
            ) : (
              <div className="wp-chapter-list">
                {visibleChapters.map((ch) => (
                  <button
                    key={ch.key}
                    type="button"
                    className="wp-chapter-row"
                    onClick={() => onStartRead(ch.key)}
                  >
                    <span className="wp-chapter-title">{ch.title}</span>
                    {ch.subtitle && <span className="wp-chapter-sub">{ch.subtitle}</span>}
                  </button>
                ))}
              </div>
            )}
          </section>
        )}

        <section className="wp-card" data-block="plain-tags">
          <h2 className="wp-section-title">{t("work.tags.plainSectionTitle")}</h2>
          <div className="wp-tags-row">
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
                  onClick={(e) => {
                    e.stopPropagation();
                    void removePlainTag(tag.name);
                  }}
                >
                  ×
                </button>
              </span>
            ))}
            <input
              type="text"
              className="pf-input wp-tag-input"
              value={newTagDraft}
              placeholder={t("work.profile.addTagPlaceholder")}
              aria-label={t("work.profile.addTagPlaceholder")}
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

        {footer}

        <WorkProfileHistory
          repoId={repoId}
          fileId={fileId}
          refreshKey={refreshKey}
          onJump={(chapterKey, pageIndex) => onStartRead(chapterKey, pageIndex)}
          t={t}
        />

        <WorkProfileRelated
          repoId={repoId}
          fileId={fileId}
          kind={panelId === "mangaprofile" ? "manga" : "book"}
          refreshKey={refreshKey}
          onSelectWork={(item: RelatedWorkItem) =>
            setSelectedFile({
              id: item.fileId,
              source_id: profile?.sourceId ?? "",
              relative_path: item.relativePath,
              media_type: item.mediaType,
              marks: panelId === "mangaprofile" ? ["manga"] : [],
              size: 0,
              mtime: "",
              width: null,
              height: null,
            })
          }
          t={t}
        />
      </div>
    </div>
  );
}
