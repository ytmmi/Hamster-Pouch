/**
 * 程序档案面板的 **tag 块**（七块里的第 5 块 —— tag 与标记是**两块**，裁决 2）。
 *
 * ## 为什么 tag 单独成文件
 *
 * 裁决 2 的要害是「两块不混」：tag 写 `file_tags`（自由命名、有词库），标记写
 * `file_marks`（固定清单、蓝图按 id 分派）。合成一块的后果是可预见的——自定义 tag 被
 * 拿去当标记匹配（永远匹配不上），或者标记被写进 tag 表（蓝图读不到）。
 *
 * 因此这里**只**长 tag 的交互：chips（各带一个 ✕ 摘除）+「添加 tag」按钮 + 候选菜单。
 * 标记那一块留在 `ProgramProfilePanel.tsx` 里，两边**不共用任何写路径**（见
 * `programProfileOps.ts`：tag 路径只拿得到 `tagAdd` / `tagRemove`，标记路径只拿得到
 * `fileSetMarks`）。
 *
 * ## 候选从哪来
 *
 * **仓库 tag 词库**（`api.tagTree(repoId)`，即「tag表」面板里那棵树）。本面板**不提供
 * 自由输入**：造词（新建 / 改名 / 删词 / 拖层级）是「tag表」面板的职责，同一件事不该有
 * 两个入口。已带在这个程序上的 tag 从候选里排除（已带的不再列）。
 *
 * ## 缺值口径
 *
 * 与标记块同款：**没有 tag 时整块收起**（显示一行暗色的「未添加 tag」，不是「暂无」）——
 * 见 `programStyle.ts` 的 `blockFallback("tags") === "collapse"`。收起的是**内容**，
 * 「添加 tag」按钮永远在（否则空状态下就再也加不上了，与标记块同款）。
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState, type JSX } from "react";

import { useApp } from "../../core/AppContext";
import { ContextMenu } from "../../menu/ContextMenu";
import { useDismissableLayer } from "../../menu/useDismissableLayer";
import { tagAdd, tagRemove, tagTree } from "../../shared/api";
import { errorTextOf } from "../../shared/api/response";
import {
  programTagCandidates,
  writeProgramTag,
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
  /** 报错（父面板的 `error` 状态 → `.pf-error`）。 */
  onError: (message: string) => void;
  /** 候选菜单的位置（`null` = 关闭）；**由父面板持有**，因此两个菜单不会同时开着。 */
  menu: { x: number; y: number } | null;
  /** 打开候选菜单（父面板把菜单种类切成 `tags`）。 */
  onOpenMenu: (x: number, y: number) => void;
  /** 收起候选菜单。 */
  onCloseMenu: () => void;
}

/**
 * tag 块：chips（各带 ✕ 摘除）+「添加 tag」按钮 + 候选菜单。
 *
 * 写路径**只有一条**：`writeProgramTag("add" | "remove", …)`（`file_tags`）。
 * 这里**不出现** `fileSetMarks`——标记是另一块的事。
 */
export function ProgramTagBlock({
  repoId,
  fileId,
  tags,
  onChanged,
  onError,
  menu,
  onOpenMenu,
  onCloseMenu,
}: ProgramTagBlockProps): JSX.Element {
  const { t } = useApp();
  /** 仓库 tag 词库（树）。 */
  const [tree, setTree] = useState<ProgramTagTreeNode[]>([]);
  /** 写操作进行中（按钮禁用，避免重复提交）。 */
  const [busy, setBusy] = useState(false);
  const [inputValue, setInputValue] = useState("");
  const listId = useId();
  const btnRef = useRef<HTMLButtonElement>(null);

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

  /** 收起候选菜单（统一实现：D257 的「点别处 / Esc 即收」）。 */
  const close = useCallback(() => {
    onCloseMenu();
  }, [onCloseMenu]);
  useDismissableLayer({ active: menu !== null, onDismiss: close, triggerRef: btnRef });

  /** 候选 = 词库里**已有**的 tag − 这个程序**已带**的 tag。 */
  const candidates = useMemo(() => programTagCandidates(tree, tags), [tree, tags]);

  /**
   * 加 / 去一个 tag（`file_tags`）。
   *
   * 成功后**重拉一次详情**（`onChanged`）：chips 一律以服务端返回的 `detail.tags` 为准，
   * 不做本地乐观更新——失败时界面就还是原样，不会出现「加了却没加上」的半更新状态。
   */
  const applyTag = useCallback(
    async (action: "add" | "remove", name: string) => {
      if (!repoId || !fileId || busy) return;
      close();
      setBusy(true);
      try {
        await writeProgramTag(action, { tagAdd, tagRemove }, { repoId, fileId }, name);
        await onChanged();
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
    [repoId, fileId, busy, close, onChanged, onError, t],
  );

  /** 打开候选菜单（位置取按钮下沿；顺带重拉一次词库）。 */
  const openMenu = () => {
    const rect = btnRef.current?.getBoundingClientRect();
    const x = rect !== undefined ? rect.left : window.innerWidth / 2;
    const y = rect !== undefined ? rect.bottom : 120;
    // 词库可能刚在「tag表」里改过：开菜单时重拉一次，候选才不是旧的。
    void loadTree();
    onOpenMenu(x, y);
  };

  /** 通过输入框直接添加 tag（若词库中不存在则由后端 `tag.add` 自动创建并挂上）。 */
  const submitInput = useCallback(async () => {
    const trimmed = inputValue.trim();
    if (!trimmed || busy) return;
    if (tags.includes(trimmed)) {
      setInputValue("");
      return;
    }
    await applyTag("add", trimmed);
    setInputValue("");
    void loadTree();
  }, [inputValue, busy, tags, applyTag, loadTree]);

  return (
    <section className="pf-block" data-block="tags">
      <h2 className="pf-block-title">{t("program.profile.tags")}</h2>
      {tags.length === 0 ? (
        <span className="pf-collapsed">{t("program.profile.tagsEmpty")}</span>
      ) : (
        <div className="pf-chips">
          {tags.map((tag) => (
            <span key={tag} className="pf-chip pf-chip-tag">
              {tag}
              {/* 摘除这一个 tag（`tag.remove`）：与标记块的「从菜单里取消」是两条路径。 */}
              <button
                className="tag-pill-x"
                title={t("tag.removeTitle")}
                aria-label={t("tag.removeTitle")}
                disabled={busy}
                onClick={() => void applyTag("remove", tag)}
              >
                ✕
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="pf-block-actions">
        <div className="pf-tag-input-row">
          <input
            type="text"
            className="pf-tag-input"
            list={listId}
            disabled={busy}
            value={inputValue}
            placeholder={t("program.profile.tagInputPlaceholder")}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void submitInput();
              }
            }}
          />
          <datalist id={listId}>
            {candidates.map((option) => (
              <option key={option.name} value={option.name} />
            ))}
          </datalist>
          <button
            type="button"
            className="pf-btn"
            disabled={busy || inputValue.trim().length === 0}
            onClick={() => void submitInput()}
          >
            {t("program.profile.addTagConfirm")}
          </button>
        </div>
        <button className="pf-btn" ref={btnRef} onClick={openMenu} disabled={busy}>
          {t("program.profile.addTag")}
        </button>
      </div>

      {menu !== null && (
        <ContextMenu x={menu.x} y={menu.y}>
          <div className="menu-label dim">{t("program.profile.pickTag")}</div>
          {candidates.length === 0 ? (
            <div className="menu-item static">{t("program.profile.noTagCandidates")}</div>
          ) : (
            candidates.map((option) => (
              <button
                key={option.name}
                className="menu-item"
                // 层级缩进：词库里 tag 有上下级（与「tag表」同款）。
                style={{ paddingLeft: 8 + option.depth * 12 }}
                onClick={() => void applyTag("add", option.name)}
              >
                {option.name}
              </button>
            ))
          )}
        </ContextMenu>
      )}
    </section>
  );
}
