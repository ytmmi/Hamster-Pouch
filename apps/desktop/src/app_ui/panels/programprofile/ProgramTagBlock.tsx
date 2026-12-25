/**
 * 程序档案面板的 **tag 块**（七块里的第 5 块 —— tag 与标记是**两块**，裁决 2）。
 *
 * - tag 外观与「标签/评分」面板同款圆角矩形（`.pf-chip-tag`）。
 * - 点击 `+` 图标在末尾出现一个临时空圆角矩形输入框，失焦或按 Esc 未回车即销毁。
 * - 输入时检索「tag表」词库进行联想（前缀匹配优先），支持鼠标或方向键 + 回车选择；
 *   首个完整前缀匹配的未输入部分以灰色内联显示，按 Tab 键填充。
 * - 写路径**只有一条**：`writeProgramTag("add" | "remove", …)`（`file_tags`），不碰 `fileSetMarks`。
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type JSX,
} from "react";

import { useApp } from "../../core/AppContext";
import { tagAdd, tagFileWithParents, tagRemove, tagTree } from "../../shared/api";
import { errorTextOf } from "../../shared/api/response";
import { ParentChildTagSection } from "../shared/ParentChildTagSection";
import {
  PROGRAM_PARENT_TAG_PRESETS,
  partitionFileTags,
  type TagWithParentsLike,
} from "../shared/parentChildTags";
import {
  programTagCandidates,
  writeProgramTag,
  type ProgramTagOption,
  type ProgramTagTreeNode,
} from "./programProfileOps";

/** {@link ProgramTagBlock} 的入参。 */
export interface ProgramTagBlockProps {
  /** 当前仓库 id（读词库用）；`null` = 还没有仓库，此时不读词库。 */
  repoId: string | null;
  /** 当前程序行 id（`files.id`）。 */
  fileId: string;
  /** 这个程序**已带**的 tag 名（`ProgramDetail.tags`）。 */
  tags: readonly string[];
  /** 写成功后刷新（父面板的 `reload()`：重拉 `program.get`）。 */
  onChanged: () => Promise<void>;
  /** 写成功后通知其它面板（如标签/评分、tag表）同步刷新。 */
  onSynced?: () => void;
  /** 报错（父面板的 `error` 状态 → `.pf-error`）。 */
  onError: (message: string) => void;
}

/**
 * tag 块：圆角矩形 chips（各带 ✕ 摘除）+ `+` 图标 + 内联临时输入与词库联想。
 */
export function ProgramTagBlock({
  repoId,
  fileId,
  tags,
  onChanged,
  onSynced,
  onError,
}: ProgramTagBlockProps): JSX.Element {
  const { t } = useApp();
  /** 仓库 tag 词库（树）。 */
  const [tree, setTree] = useState<ProgramTagTreeNode[]>([]);
  /** 文件的完整标签（含父标签信息，用于 A4 去重分区）。 */
  const [tagsWithParents, setTagsWithParents] = useState<TagWithParentsLike[]>([]);
  /** 写操作进行中（按钮禁用，避免重复提交）。 */
  const [busy, setBusy] = useState(false);
  /** 是否正在通过 `+` 出现的临时圆角矩形输入。 */
  const [drafting, setDrafting] = useState(false);
  const [draftValue, setDraftValue] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const draftInputRef = useRef<HTMLInputElement>(null);
  const activeItemRef = useRef<HTMLButtonElement>(null);

  /** 拉仓库的 tag 词库。 */
  const loadTree = useCallback(async () => {
    if (!repoId) {
      setTree([]);
      return;
    }
    try {
      setTree(await tagTree(repoId));
    } catch (e) {
      onError(t("program.profile.tagListFailed", { err: errorTextOf(t, e) }));
    }
  }, [repoId, t, onError]);

  useEffect(() => {
    void loadTree();
  }, [loadTree]);

  const loadTagsWithParents = useCallback(async () => {
    if (!repoId || !fileId) {
      setTagsWithParents([]);
      return;
    }
    try {
      setTagsWithParents(await tagFileWithParents(repoId, fileId));
    } catch {
      setTagsWithParents([]);
    }
  }, [repoId, fileId]);

  useEffect(() => {
    void loadTagsWithParents();
  }, [loadTagsWithParents, tags]);

  const partitioned = useMemo(
    () => partitionFileTags(tagsWithParents),
    [tagsWithParents],
  );
  const plainTagNames = useMemo(
    () => (tagsWithParents.length > 0 ? partitioned.plain.map((x) => x.name) : [...tags]),
    [tagsWithParents, partitioned.plain, tags],
  );

  useEffect(() => {
    if (drafting) {
      draftInputRef.current?.focus();
    }
  }, [drafting]);

  useEffect(() => {
    if (activeIndex >= 0) {
      activeItemRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex]);

  /** 候选 = 词库里**已有**的 tag − 这个程序**已带**的 tag。 */
  const candidates = useMemo(() => programTagCandidates(tree, tags), [tree, tags]);

  /** 按当前输入检索 tag 表：前缀匹配优先，其次子串匹配。 */
  const suggestions = useMemo<ProgramTagOption[]>(() => {
    const q = draftValue.trim().toLowerCase();
    if (!q) return [];
    const prefix: ProgramTagOption[] = [];
    const contains: ProgramTagOption[] = [];
    for (const option of candidates) {
      const lower = option.name.toLowerCase();
      if (lower.startsWith(q)) {
        prefix.push(option);
      } else if (lower.includes(q)) {
        contains.push(option);
      }
    }
    return [...prefix, ...contains];
  }, [candidates, draftValue]);

  /** 完整前缀匹配的第一个候选及其未输入部分（灰色提示 + Tab 填充）。 */
  const firstPrefixMatch = useMemo(() => {
    if (!draftValue) return null;
    const lowerInput = draftValue.toLowerCase();
    return (
      candidates.find((option) => option.name.toLowerCase().startsWith(lowerInput)) ?? null
    );
  }, [candidates, draftValue]);

  const ghostSuffix = useMemo(() => {
    if (!firstPrefixMatch || firstPrefixMatch.name.length <= draftValue.length) {
      return "";
    }
    return firstPrefixMatch.name.slice(draftValue.length);
  }, [firstPrefixMatch, draftValue]);

  const cancelDraft = useCallback(() => {
    setDrafting(false);
    setDraftValue("");
    setActiveIndex(-1);
  }, []);

  /**
   * 加 / 去一个 tag（`file_tags`）。
   *
   * 成功后**重拉一次详情**（`onChanged`）并通知全局刷新（`onSynced`），不做本地乐观更新。
   */
  const applyTag = useCallback(
    async (action: "add" | "remove", name: string) => {
      if (!repoId || !fileId || busy) return;
      cancelDraft();
      setBusy(true);
      try {
        await writeProgramTag(action, { tagAdd, tagRemove }, { repoId, fileId }, name);
        await onChanged();
        onSynced?.();
      } catch (e) {
        const err = errorTextOf(t, e);
        onError(
          action === "add"
            ? t("program.profile.tagAddFailed", { err })
            : t("program.profile.tagRemoveFailed", { err }),
        );
      } finally {
        setBusy(false);
      }
    },
    [repoId, fileId, busy, cancelDraft, onChanged, onSynced, onError, t],
  );

  const submitInput = useCallback(
    async (rawName?: string) => {
      const trimmed = (rawName ?? draftValue).trim();
      cancelDraft();
      if (!trimmed || busy || tags.includes(trimmed)) return;
      await applyTag("add", trimmed);
      void loadTree();
    },
    [draftValue, cancelDraft, busy, tags, applyTag, loadTree],
  );

  const startDraft = () => {
    if (busy) return;
    void loadTree();
    setDrafting(true);
    setDraftValue("");
    setActiveIndex(-1);
  };

  const handleDraftKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown") {
      if (suggestions.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex((prev) => (prev < 0 ? 0 : (prev + 1) % suggestions.length));
      }
      return;
    }
    if (e.key === "ArrowUp") {
      if (suggestions.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
      }
      return;
    }
    if (e.key === "Tab") {
      if (activeIndex >= 0 && activeIndex < suggestions.length) {
        e.preventDefault();
        e.stopPropagation();
        setDraftValue(suggestions[activeIndex].name);
        setActiveIndex(-1);
        return;
      }
      if (firstPrefixMatch && ghostSuffix.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        setDraftValue(firstPrefixMatch.name);
        setActiveIndex(-1);
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (activeIndex >= 0 && activeIndex < suggestions.length) {
        void submitInput(suggestions[activeIndex].name);
      } else {
        void submitInput(draftValue);
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancelDraft();
    }
  };

  return (
    <section className="pf-block" data-block="tags">
      <ParentChildTagSection
        repoId={repoId}
        fileId={fileId}
        groups={partitioned.grouped}
        presets={PROGRAM_PARENT_TAG_PRESETS}
        onChanged={async () => {
          await onChanged();
          await loadTagsWithParents();
        }}
        onSynced={onSynced}
        onError={onError}
      />
      <h2 className="pf-block-title">{t("program.profile.tags")}</h2>
      <div className="pf-chips">
        {(tags.length === 0 || plainTagNames.length === 0) && !drafting && (
          <span className="pf-collapsed">{t("program.profile.tagsEmpty")}</span>
        )}
        {plainTagNames.map((tag) => (
          <span key={tag} className="pf-chip pf-chip-tag">
            {tag}
            {/* 摘除这一个 tag（`tag.remove`）：与标记块的「从菜单里取消」是两条路径。 */}
            <button
              type="button"
              className="tag-pill-x"
              title={t("tag.removeTitle")}
              aria-label={t("tag.removeTitle")}
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation();
                void applyTag("remove", tag);
              }}
            >
              ×
            </button>
          </span>
        ))}
        {drafting && (
          <div className="pf-tag-draft-wrap">
            <div className="pf-tag-draft">
              <span className="pf-tag-draft-mirror" aria-hidden="true">
                <span className="pf-tag-draft-typed">{draftValue}</span>
                {ghostSuffix && <span className="pf-tag-draft-ghost">{ghostSuffix}</span>}
              </span>
              <input
                ref={draftInputRef}
                type="text"
                className="pf-tag-draft-input"
                disabled={busy}
                value={draftValue}
                onChange={(e) => {
                  setDraftValue(e.target.value);
                  setActiveIndex(-1);
                }}
                onBlur={cancelDraft}
                onKeyDown={handleDraftKeyDown}
              />
            </div>
            {suggestions.length > 0 && (
              <div className="pf-tag-suggest" role="listbox">
                {suggestions.map((option, idx) => (
                  <button
                    key={option.name}
                    ref={idx === activeIndex ? activeItemRef : undefined}
                    type="button"
                    role="option"
                    aria-selected={idx === activeIndex}
                    className={`pf-tag-suggest-item${idx === activeIndex ? " active" : ""}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => void applyTag("add", option.name)}
                  >
                    {option.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <button
          type="button"
          className="pf-tag-add-btn"
          title={t("program.profile.addTag")}
          aria-label={t("program.profile.addTag")}
          disabled={busy}
          onClick={startDraft}
        >
          +
        </button>
      </div>
    </section>
  );
}
