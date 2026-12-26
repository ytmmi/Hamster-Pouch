/**
 * 长任务进度 store（扫描 / 卸载共用）— 模块级 store + `useSyncExternalStore`。
 *
 * **为什么不放在 AppContext**：进度事件很频繁（扫描按 80 ms 节流，大源上百次；
 * 卸载按相册上报）。若进度存在 context 里，每个事件都会让 `ctxValue` 换新身份，
 * 于是**所有面板**重渲染，而面板普遍写成
 * `const load = useCallback(..., [app]); useEffect(() => { void load(); }, [load, app.refreshKey])`，
 * 结果每次进度都把所有面板的库查询重跑一遍（媒体预览查文件、媒体源面板重建整棵目录树……）。
 * 放进独立 store 后，只有订阅者（进度浮窗、媒体源面板）重渲染。
 *
 * 订阅只在启动时注册一次（`startTaskEvents`），回调通过 `bindTaskActions` 取最新的
 * `status` / `refresh` / `t`，因此切语言、换仓库都不会出现"监听空窗期"。
 */

import { useSyncExternalStore } from "react";

import { listenHp } from "../shared/events";

import { createStore } from "./createStore";

import type { Translate, TranslationKey } from "../i18n";
import type {
  DataCheckPayload,
  FileBackfillCompletedPayload,
  FileChangedPayload,
  FileCreatedPayload,
  FileMissingPayload,
  FileRestoredPayload,
  FileBackfillProgressPayload,
  ProgramCandidatesCompletedPayload,
  ProgramCandidatesErrorPayload,
  ProgramCandidatesProgressPayload,
  ProgramScanCompletedPayload,
  ProgramScanErrorPayload,
  ProgramScanProgressPayload,
  ScanCompletedPayload,
  ScanErrorPayload,
  ScanProgressPayload,
  SourceUnmountCompletedPayload,
  SourceUnmountErrorPayload,
  SourceUnmountProgressPayload,
  StatusType,
} from "../shared/types";
import type { TaskProgress } from "./AppContext";

interface TaskActions {
  status: (message: string, type?: StatusType) => void;
  refresh: () => void;
  t: Translate;
}

const store = createStore<TaskProgress | null>(null);
let actions: TaskActions | null = null;
let started = false;
/** 实时文件变更的合并刷新定时器（`null` = 当前没有待执行的刷新）。 */
let fileRefreshTimer: ReturnType<typeof globalThis.setTimeout> | null = null;

/**
 * 实时文件变更（`file.created|changed|missing|restored`）的合并刷新窗口。
 *
 * 取 400 ms：比 watch 侧的 900 ms 静默去抖短，因此"一批拖进来"通常只触发一次；
 * 又不至于短到把同一次写入产生的连续几条事件拆成两次刷新。
 */
const FILE_REFRESH_DELAY_MS = 400;

/** 排一次合并刷新：窗口内的后续事件只延长时间，不叠加次数。 */
function scheduleFileRefresh() {
  if (fileRefreshTimer !== null) {
    globalThis.clearTimeout(fileRefreshTimer);
  }
  fileRefreshTimer = globalThis.setTimeout(() => {
    fileRefreshTimer = null;
    // 回调时刻才取 `actions`：切语言、换仓库都不会让这次刷新落到旧的闭包上。
    actions?.refresh();
  }, FILE_REFRESH_DELAY_MS);
}

/** 更新任务进度（`null` = 无任务）。同一对象重复写入不再触发重渲染（D205）。 */
export function setTask(next: TaskProgress | null) {
  store.set(next);
}

export function getTask(): TaskProgress | null {
  return store.get();
}

export function subscribeTask(listener: () => void): () => void {
  return store.subscribe(listener);
}

/** 订阅任务进度（仅订阅者重渲染）。 */
export function useTask(): TaskProgress | null {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

const getHasActiveTask = () => store.get() !== null;

/** 仅订阅「当前是否有后台任务」布尔值，避免扫描 12.5Hz 进度帧触发树面板高频重渲染。 */
export function useHasActiveTask(): boolean {
  return useSyncExternalStore(store.subscribe, getHasActiveTask, getHasActiveTask);
}

/** 宿主每次渲染后绑定最新的 status / refresh / t（不是订阅，不会触发重渲染）。 */
export function bindTaskActions(next: TaskActions) {
  actions = next;
}

/**
 * 注册长任务事件监听（幂等）。返回卸载函数。
 */
export function startTaskEvents(): () => void {
  if (started) {
    return () => undefined;
  }
  started = true;
  const now = () => Date.now();

  const unlisten = [
    // ── 扫描 ──
    listenHp<ScanProgressPayload>("scan.progress", (e) => {
      const p = e.payload;
      const walking = p.phase === "walking";
      setTask({
        titleKey: "scan.title",
        taskId: p.taskId,
        sourceId: p.sourceId,
        subtitle:
          getTask()?.sourceId === p.sourceId ? (getTask()?.subtitle ?? null) : null,
        messageKey: walking ? "scan.walking" : "scan.indexing",
        messageParams: walking
          ? { count: p.processed }
          : { processed: p.processed, total: p.total },
        processed: p.processed,
        total: p.total,
        current: p.current ?? null,
        cancellable: true,
        // 暂停能力由**事件载荷**给出，不在前端写死：整源扫描可暂停/恢复，
        // 单文件「重新分析」没有暂停点（`pausable: false` → 浮窗不显示该按钮）。
        pausable: p.pausable,
        updatedAt: now(),
      });
    }),
    listenHp<ScanCompletedPayload>("scan.completed", (e) => {
      const p = e.payload;
      setTask(null);
      const a = actions;
      if (!a) return;
      if (p.cancelled) {
        a.status(a.t("scan.cancelled"), "info");
      } else {
        a.status(
          a.t("source.scanCompleted", {
            indexed: p.indexed,
            changed: p.changed,
            missing: p.missing,
            removed: p.removed,
          }),
          "ok",
        );
      }
      a.refresh();
    }),
    listenHp<ScanErrorPayload>("scan.error", (e) => {
      setTask(null);
      const a = actions;
      if (!a) return;
      a.status(a.t("source.scanError", { err: e.payload.error }), "error");
    }),

    // ── 图片尺寸回填（0043 阶段 2）──
    // 后台补偿任务：没有待补的行时后端根本不发事件（`total === 0` 直接收尾），
    // 所以"打开仓库就闪一下进度浮窗"不会发生。
    listenHp<FileBackfillProgressPayload>("file.backfill.progress", (e) => {
      const p = e.payload;
      setTask({
        titleKey: "backfill.title",
        taskId: p.taskId,
        sourceId: null,
        subtitle: null,
        messageKey: "backfill.progress",
        messageParams: { processed: p.processed, total: p.total },
        processed: p.processed,
        total: p.total,
        current: null,
        cancellable: true,
        // 回填没有暂停点（每张图是一次读头，粒度已经足够细）。
        pausable: false,
        updatedAt: now(),
      });
    }),
    listenHp<FileBackfillCompletedPayload>("file.backfill.completed", (e) => {
      const p = e.payload;
      setTask(null);
      const a = actions;
      if (!a) return;
      if (p.error) {
        a.status(a.t("backfill.error", { err: p.error }), "error");
        return;
      }
      if (p.cancelled) {
        a.status(a.t("backfill.cancelled", { filled: p.filled }), "info");
        return;
      }
      // 一轮什么都没做（本来就没有待补的行）→ 不打扰。
      if (p.filled === 0 && p.failed === 0) return;
      a.status(
        a.t("backfill.completed", { filled: p.filled, failed: p.failed }),
        p.failed > 0 ? "info" : "ok",
      );
      // 宽度变了 = 布局可以按真实比例排，媒体预览与胶片栏要重排一次。
      a.refresh();
    }),

    // ── 卸载（完全卸载）──
    listenHp<SourceUnmountProgressPayload>("source.unmount.progress", (e) => {
      const p = e.payload;
      // 阶段 → 文案；total === 0 的阶段（统计 / 删源记录）按不定进度显示
      const messageKey: TranslationKey =
        p.phase === "counting"
          ? "unmount.counting"
          : p.phase === "syncRules"
            ? "unmount.syncRules"
            : p.phase === "children"
              ? "unmount.children"
              : p.phase === "derived"
                ? "unmount.derived"
                : p.phase === "files"
                  ? "unmount.files"
                  : p.phase === "source"
                    ? "unmount.source"
                    : "unmount.preparing";
      setTask({
        titleKey: "unmount.title",
        taskId: p.taskId,
        sourceId: p.sourceId,
        subtitle: getTask()?.sourceId === p.sourceId ? (getTask()?.subtitle ?? null) : null,
        messageKey,
        messageParams: p.total > 0 ? { processed: p.processed, total: p.total } : {},
        processed: p.processed,
        total: p.total,
        current: null,
        cancellable: true,
        // 卸载不可暂停：清理循环在单事务里推进，没有暂停点
        pausable: false,
        updatedAt: now(),
      });
    }),
    listenHp<SourceUnmountCompletedPayload>("source.unmount.completed", (e) => {
      const p = e.payload;
      setTask(null);
      const a = actions;
      if (!a) return;
      if (p.cancelled) {
        a.status(a.t("unmount.cancelled"), "info");
      } else {
        a.status(
          a.t("unmount.done", {
            files: p.files,
            tags: p.tags,
            ratings: p.ratings,
            members: p.members,
          }),
          "ok",
        );
      }
      a.refresh();
    }),
    listenHp<SourceUnmountErrorPayload>("source.unmount.error", (e) => {
      setTask(null);
      const a = actions;
      if (!a) return;
      a.status(a.t("source.unmountFailed", { err: e.payload.error }), "error");
      a.refresh();
    }),

    // ── 程序候选探测（D262 阶段 3）──
    // 探测是**一条长任务**：后端在后台线程走文件系统，进度与取消走这一族事件。
    // 浮窗与抽屉**同时**看它：浮窗给出全局的"正在探测"（含取消按钮），
    // 抽屉给出就地的进度与取消。
    //
    // `total === 0` = 目录总数未知（走之前不知道）⇒ 不定进度条。
    listenHp<ProgramCandidatesProgressPayload>("program.candidates.progress", (e) => {
      const p = e.payload;
      setTask({
        titleKey: "program.candidates.scanning",
        taskId: p.taskId,
        sourceId: null,
        subtitle: null,
        messageKey: "program.candidates.scannedDirs",
        messageParams: { count: p.processed },
        processed: p.processed,
        total: p.total,
        current: p.current ?? null,
        cancellable: true,
        // 候选探测**没有暂停点**（一次目录枚举是一口气做完的）。
        pausable: false,
        updatedAt: now(),
      });
    }),
    listenHp<ProgramCandidatesCompletedPayload>("program.candidates.completed", (e) => {
      const p = e.payload;
      setTask(null);
      const a = actions;
      if (!a) return;
      if (p.cancelled) {
        a.status(a.t("program.candidates.cancelled"), "info");
      }
    }),
    listenHp<ProgramCandidatesErrorPayload>("program.candidates.error", (e) => {
      const p = e.payload;
      setTask(null);
      const a = actions;
      if (!a) return;
      a.status(a.t("program.candidates.failed", { err: p.error }), "error");
    }),

    // ── 程序目录的按需扫描（D264）──
    // 「扫描媒体 / 扫描文档 / 扫描全量」走**自己的**事件族
    // （`program.scan.*`），不复用 `scan.*`——那条族是整源扫描的，
    // 前端分不清这次扫的是整源还是一棵子树（收尾动作也不同：
    // 按需扫描后要刷的是**程序目录内部**那几棵树）。
    //
    // 进度帧的"总量"口径是**这一棵子树**的文件数（遍历阶段为 0 = 未知）。
    listenHp<ProgramScanProgressPayload>("program.scan.progress", (e) => {
      const p = e.payload;
      const walking = p.phase === "walking";
      setTask({
        titleKey: "source.programScan.title",
        taskId: p.taskId,
        sourceId: p.sourceId,
        // 副标题：被扫的程序目录名（**不**是源名——浮窗标题已经说了"程序目录"）。
        // 首帧之前面板已经挂好了浮窗（那时 `taskId` 还是空的），因此这里**不**按
        // `sourceId` 对齐，直接用事件带来的目录路径末段。
        subtitle: p.dirRelativePath.split("/").filter(Boolean).pop() ?? null,
        messageKey: walking ? "scan.walking" : "scan.indexing",
        messageParams: walking
          ? { count: p.processed }
          : { processed: p.processed, total: p.total },
        processed: p.processed,
        total: p.total,
        current: p.current ?? null,
        cancellable: true,
        // 按需扫描**没有暂停点**（只扫一棵子树，没有"停在两个文件之间"的边界）。
        pausable: false,
        updatedAt: now(),
      });
    }),
    listenHp<ProgramScanCompletedPayload>("program.scan.completed", (e) => {
      const p = e.payload;
      setTask(null);
      const a = actions;
      if (!a) return;
      if (p.cancelled) {
        a.status(a.t("scan.cancelled"), "info");
      } else {
        a.status(
          a.t("source.programScanCompleted", {
            indexed: p.indexed,
            changed: p.changed,
          }),
          "ok",
        );
      }
      // 程序内部现在有索引行了：各面板都要重新取数。
      a.refresh();
    }),
    listenHp<ProgramScanErrorPayload>("program.scan.error", (e) => {
      const p = e.payload;
      setTask(null);
      const a = actions;
      if (!a) return;
      a.status(a.t("source.programScanFailed", { err: p.error }), "error");
    }),

    // ── 实时文件变更（D9 / D238）──
    // 这四条**不弹浮窗、不改状态栏文案**：它们是"磁盘上发生了点什么"的通知，
    // 不是用户发起的任务。watch 侧已经按 900 ms 静默去抖并在需要时自动补一次
    // 增量扫描，前端只负责让界面别停在旧数据上。
    //
    // 四种事件合并成**一次**去抖刷新：往文件夹里拖 200 张图会来 200 条 `file.created`，
    // 逐条 `refresh()` 等于把每个面板的库查询重跑 200 遍（`refresh()` 会让全部面板
    // 的 `useEffect` 重新拉数据）。等这一波安静下来再刷一次，代价与拖 1 张图相同。
    listenHp<FileCreatedPayload>("file.created", () => scheduleFileRefresh()),
    listenHp<FileChangedPayload>("file.changed", () => scheduleFileRefresh()),
    listenHp<FileMissingPayload>("file.missing", () => scheduleFileRefresh()),
    listenHp<FileRestoredPayload>("file.restored", () => scheduleFileRefresh()),

    // ── 启动期数据检查（D256）──
    // 格式归一 / 完整性清理发生在 `repo.open` 里，**不弹浮窗**（它不是用户发起的任务）。
    // 后端在"一行都没改"时根本不发这条事件，所以这里不需要再判一次"要不要打扰"；
    // 真正发出来就说明库里确实有东西被修正（或清理失败），值得占一行状态栏。
    listenHp<DataCheckPayload>("data.check", (e) => {
      const p = e.payload;
      const a = actions;
      if (!a) return;
      if (p.error) {
        a.status(a.t("dataCheck.failed", { err: p.error }), "error");
        return;
      }
      const lines: string[] = [];
      if (p.formatNormalized) lines.push(a.t("dataCheck.format", { version: p.formatVersion }));
      if (p.mtimes + p.palettes + p.subtypeMarks + p.subtypeCleared + p.thumbStatus > 0) {
        lines.push(
          a.t("dataCheck.converted", {
            count: p.mtimes + p.palettes + p.subtypeMarks + p.subtypeCleared + p.thumbStatus,
          }),
        );
      }
      if (p.missingMarked > 0) lines.push(a.t("dataCheck.marked", { count: p.missingMarked }));
      if (p.removed > 0) lines.push(a.t("dataCheck.removed", { count: p.removed }));
      if (lines.length === 0) return;
      a.status(lines.join(" · "), "ok");
      // 索引行变了（删行 / 折算标记）→ 面板要重新取数一次。
      if (p.removed > 0 || p.subtypeMarks > 0) a.refresh();
    }),
  ];

  return () => {
    started = false;
    if (fileRefreshTimer !== null) {
      globalThis.clearTimeout(fileRefreshTimer);
      fileRefreshTimer = null;
    }
    for (const un of unlisten) {
      void un.then((fn) => fn());
    }
  };
}
