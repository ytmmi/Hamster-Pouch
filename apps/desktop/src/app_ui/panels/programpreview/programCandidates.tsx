/**
 * 「添加程序」候选抽屉（D266 阶段 2 / P7）。
 *
 * 从 `ProgramPreviewPanel.tsx` 拆出来——那个文件原本 687 行，其中约 140 行是
 * 抽屉本体与探测状态。拆出来之后主面板只管网格与交互，抽屉只管"发现 → 勾选 → 确认"。
 *
 * ## 探测是**按范围**跑的（D262 阶段 3）
 *
 * 旧实现每次打开抽屉都做一次**全仓库、全深度**的走查：大游戏库上那是几十秒起步的
 * 静默冻结。现在默认只看**当前上下文**（当前目录 → 当前源），整库是**显式动作**。
 *
 * 探测本身是**异步长任务**：后端在后台线程走文件系统，进度与取消走
 * `program.candidates.*` 事件族，抽屉据此显示进度并给出「取消探测」按钮。
 *
 * ## 为什么状态放在钩子里（`useCandidateProbe`）而不是抽屉组件里
 *
 * 打开抽屉的动作在**工具条**（`ProgramToolbar` 的「添加程序」），而抽屉本体在
 * 面板底部——两处要共享同一份 `open` / `candidates` / `probe`。放进钩子后，
 * 面板只拿一个 `drawer` 对象，不必自己维护七八个 `useState`。
 */

import { useCallback, useEffect, useRef, useState, type JSX } from "react";

import { useApp } from "../../core/AppContext";
import { programCandidates, taskCancel, taskStatus } from "../../shared/api";
import { errorTextOf } from "../../shared/api/response";
import type { ProgramCandidate } from "./programTypes";
import {
  candidateScopeArgs,
  CANDIDATE_SCOPES,
  dirTail,
  evidenceSummary,
  isCandidateScopeAvailable,
  normalizeCandidateScope,
  normalizeRootKind,
  PROGRAM_PLACEHOLDER,
  selectedCandidates,
  suggestedExe,
  type CandidateScope,
} from "./programView";
import type { ProgramLinkContext } from "./programLink";

/** 探测进度（`null` = 没在探测）。 */
export interface CandidateProbe {
  processed: number;
  current: string | null;
}

/** 候选抽屉的全部状态与动作（面板只消费，不再自己管 state）。 */
export interface CandidateDrawerState {
  /** 抽屉是否打开。 */
  open: boolean;
  candidates: readonly ProgramCandidate[] | null;
  picked: Readonly<Record<string, boolean>>;
  scope: CandidateScope;
  probe: CandidateProbe | null;
  error: string | null;
  /** 打开抽屉并按当前上下文探测一次。 */
  openDrawer: (context: ProgramLinkContext) => Promise<void>;
  close: () => void;
  toggle: (dirRelativePath: string) => void;
  changeScope: (next: CandidateScope) => void;
  cancelProbe: () => Promise<void>;
}

export function useCandidateProbe(): CandidateDrawerState {
  const app = useApp();
  const { t } = app;
  const repoId = app.repoId;

  const [open, setOpen] = useState(false);
  const [candidates, setCandidates] = useState<readonly ProgramCandidate[] | null>(null);
  const [picked, setPicked] = useState<Readonly<Record<string, boolean>>>({});
  const [scope, setScope] = useState(normalizeCandidateScope(undefined));
  const [probe, setProbe] = useState<CandidateProbe | null>(null);
  const [error, setError] = useState<string | null>(null);
  /**
   * 探测是否**还没收口**（迟到的进度事件必须靠它挡掉）。
   *
   * 为什么需要它：进度事件是后台线程发的，命令应答回来之后可能还有一两条在路上。
   * 旧实现直接在监听器里 `setProbe(...)`，于是 `finally { setProbe(null) }` 之后
   * 被迟到事件重新写回非 `null`——脚注按钮 `disabled={probe !== null}` 就**永远灰着**，
   * 用户看到的就是"能勾选、点不动添加"。收口后置 `false`，迟到事件一律丢弃。
   */
  const probingRef = useRef(false);
  /** 探测用的上下文（打开那一刻的快照：探测中用户换目录不该中途换范围）。 */
  const [context, setContext] = useState<ProgramLinkContext>({ sourceId: null, dirPath: null });

  /**
   * 按当前档位跑一次探测。
   *
   * **失败不留转圈**：候选清空 + 抽屉里给一条话（后端忙 / 探测失败都在这里落地）。
   */
  const runProbe = useCallback(
    async (nextScope: CandidateScope, ctx: ProgramLinkContext) => {
      if (!repoId) return;
      const args = candidateScopeArgs(nextScope, ctx);
      probingRef.current = true;
      setProbe({ processed: 0, current: null });
      setError(null);
      try {
        const result = await programCandidates({
          repoId,
          sourceId: args.sourceId ?? undefined,
          dirPrefix: args.dirPrefix ?? undefined,
        });
        setCandidates(result.candidates);
        setPicked({});
      } catch (e) {
        setCandidates(null);
        setError(errorTextOf(t, e));
      } finally {
        probingRef.current = false;
        setProbe(null);
      }
    },
    [repoId, t],
  );

  const openDrawer = useCallback(
    async (ctx: ProgramLinkContext) => {
      if (!repoId) return;
      setContext(ctx);
      setOpen(true);
      setError(null);
      setProbe(null);
      await runProbe(scope, ctx);
    },
    [repoId, scope, runProbe],
  );

  const close = useCallback(() => {
    setOpen(false);
    setCandidates(null);
    setProbe(null);
    setError(null);
  }, []);

  const toggle = useCallback((dirRelativePath: string) => {
    setPicked((prev) => ({ ...prev, [dirRelativePath]: prev[dirRelativePath] !== true }));
  }, []);

  const changeScope = useCallback(
    (next: CandidateScope) => {
      setScope(next);
      void runProbe(next, context);
    },
    [runProbe, context],
  );

  /** 取消正在跑的探测（走既有 `task.cancel` 通道——探测命令不返回 taskId）。 */
  const cancelProbe = useCallback(async () => {
    try {
      const status = await taskStatus();
      if (status.taskId) await taskCancel(status.taskId);
    } catch {
      /* 取消失败不弹错：任务可能恰好已经结束 */
    }
    probingRef.current = false;
    setError(t("program.candidates.cancelled"));
    setProbe(null);
  }, [t]);

  /**
   * 探测的**进度事件**（`program.candidates.progress`）。
   *
   * 终止事件（completed / error）由命令应答收口——命令**等**后台跑完并直接返回结果，
   * 因此不必再听终止事件。
   */
  useEffect(() => {
    if (!open) return;
    let disposed = false;
    const unlisten: Array<() => void> = [];
    void (async () => {
      const { listenHp } = await import("../../shared/events");
      const off = await listenHp<{ processed: number; current: string | null }>(
        "program.candidates.progress",
        (event) => {
          // 收口之后（或抽屉已关）的迟到事件一律丢弃，见 `probingRef` 的说明。
          if (disposed || !probingRef.current) return;
          setProbe({
            processed: event.payload.processed,
            current: event.payload.current ?? null,
          });
        },
      );
      if (disposed) off();
      else unlisten.push(off);
    })();
    return () => {
      disposed = true;
      for (const off of unlisten) off();
    };
  }, [open]);

  return {
    open,
    candidates,
    picked,
    scope,
    probe,
    error,
    openDrawer,
    close,
    toggle,
    changeScope,
    cancelProbe,
  };
}

/**
 * 抽屉的**渲染**（只读 props，不持状态）。
 *
 * 每行显示：目录名 · 命中的特征 · 推断的主 exe · **程序根的判定依据** · 勾选框。
 * 底部「登记选中」一次提交。
 */
export function ProgramCandidateDrawer({
  candidates,
  picked,
  busy,
  scope,
  scopeContext,
  probe,
  error,
  onScopeChange,
  onToggle,
  onCancel,
  onCancelProbe,
  onConfirm,
}: {
  candidates: readonly ProgramCandidate[];
  picked: Readonly<Record<string, boolean>>;
  busy: boolean;
  scope: CandidateScope;
  scopeContext: ProgramLinkContext;
  probe: CandidateProbe | null;
  error: string | null;
  onScopeChange: (scope: CandidateScope) => void;
  onToggle: (dirRelativePath: string) => void;
  onCancel: () => void;
  onCancelProbe: () => void;
  onConfirm: () => void;
}): JSX.Element {
  const { t } = useApp();
  const chosen = selectedCandidates(candidates, picked).length;
  // **不可用的档位不出现**：一个点下去必然退化成别的档位的选项是噪声。
  const scopes = CANDIDATE_SCOPES.filter((s) => isCandidateScopeAvailable(s, scopeContext));
  return (
    <div className="pp-drawer">
      <div className="pp-drawer-head">
        <span>{t("program.preview.candidates")}</span>
        <div className="pp-drawer-head-actions">
          {probe !== null ? (
            <>
              <span className="pp-candidate-progress">
                {t("program.candidates.scannedDirs", { count: probe.processed })}
              </span>
              <button className="pp-btn" onClick={onCancelProbe}>
                {t("program.candidates.cancel")}
              </button>
            </>
          ) : (
            <>
              <select
                className="pp-select"
                value={scope}
                onChange={(e) => onScopeChange(e.currentTarget.value as CandidateScope)}
                title={t(`program.candidates.scopeHint.${scope}`)}
              >
                {scopes.map((s) => (
                  <option key={s} value={s}>
                    {t(`program.candidates.scope.${s}`)}
                  </option>
                ))}
              </select>
              <button className="pp-btn" onClick={onCancel}>
                {t("common.cancel")}
              </button>
            </>
          )}
        </div>
      </div>
      <div className="pp-drawer-body">
        {error !== null && <div className="pp-error">{error}</div>}
        {probe !== null && (
          <div className="pp-candidate-progress" title={probe.current ?? undefined}>
            {t("program.candidates.scanning")}
          </div>
        )}
        {probe === null && error === null && candidates.length === 0 && (
          <div className="pp-empty">{t("program.preview.noCandidates")}</div>
        )}
        {candidates.map((c) => {
          const exe = suggestedExe(c.exeCandidates);
          const rootKind = normalizeRootKind(c.rootKind);
          return (
            <label className="pp-candidate" key={`${c.sourceId}:${c.dirRelativePath}`}>
              <input
                type="checkbox"
                checked={picked[c.dirRelativePath] === true}
                onChange={() => onToggle(c.dirRelativePath)}
              />
              <span className="pp-candidate-name" title={c.dirRelativePath}>
                {dirTail(c.dirRelativePath)}
              </span>
              <span className="pp-candidate-evidence">
                {evidenceSummary(c.evidence, c.exeCandidates.length)}
              </span>
              <span className="pp-candidate-exe">{exe ?? PROGRAM_PLACEHOLDER}</span>
              {/* **程序根是怎么判出来的**（规划 §4.3 的核心开放点）：用户有权看到
                  「为什么是这一层」并据此改判（登记到别的层）。 */}
              <span className="pp-candidate-rootkind">
                {t(`program.candidates.rootKind.${rootKind}`)}
              </span>
              {c.nestedProgramHint !== null && c.nestedProgramHint !== undefined && (
                <span className="pp-candidate-hint">
                  {t("program.preview.nestedHint", { dir: c.nestedProgramHint })}
                </span>
              )}
            </label>
          );
        })}
      </div>
      <div className="pp-drawer-foot">
        {chosen === 0 && probe === null && candidates.length > 0 && (
          <span className="pp-drawer-hint">{t("program.preview.registerSelectedHint")}</span>
        )}
        <button
          className="pp-btn primary"
          disabled={busy || chosen === 0 || probe !== null}
          onClick={onConfirm}
        >
          {t("program.preview.registerSelected")}
          {chosen > 0 ? ` (${chosen})` : ""}
        </button>
      </div>
    </div>
  );
}
