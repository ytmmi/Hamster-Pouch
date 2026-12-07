/**
 * 媒体源**路径健康**的接线（D258）：取一次状态、缓存起来、并在点击时决定要不要扫。
 *
 * ## 它解决的是哪一个具体缺陷
 *
 * 开发数据里「音乐」源的路径已被删除，但：
 * - 启动检查把它当**源离线**整源跳过（诊断日志里的「跳过源 1」）；
 * - 扫描在 `!root.exists()` 处**直接报错返回**，走不到缺失检测。
 *
 * 于是那 256 行旧索引永远停在 `missing_status = 0`，界面照常显示一排点不开的空格子，
 * 而用户点源、点相册**都不会触发任何清理**。
 *
 * ## 现在的口径
 *
 * 点源 / 点相册时，**只有路径可疑（`deleted`）的源**才自动发起一次「扫描-基础」：
 * 这一扫会把陈旧索引置位（界面立刻不再显示空格子）、并把「路径已失效」如实报出来。
 * 健康的源点了**什么也不发生**——增删改的检测是实时监听与定期兜底的职责，
 * 点一下就起长任务会把界面搞得很吵。
 *
 * 相册点击的范围是「该相册有成员、且路径可疑的源」——跨源相册只处理其中可疑的那几个，
 * 不打扰健康大源。
 */

import { useCallback, useEffect } from "react";

import * as api from "../shared/api";
import { errorTextOf } from "../shared/api/response";
import { useApp } from "./AppContext";
import { getTask, setTask } from "./taskStore";
import {
  getSourceHealth,
  getSuspectAlbumSources,
  setSourceHealth,
  setSuspectAlbumSources,
  shouldScanOnClick,
  type SourceHealth,
} from "./sourceHealthStore";

/**
 * 挂载时取一次全仓库的源路径状态，并写入 store。
 *
 * **为什么在仓库打开后取一次就够**：路径状态的变化由后端在扫描 / 启动检查时如实报告，
 * 界面不需要轮询；用户点右键「扫描-基础」后由 `scan.completed` 事件触发刷新。
 */
export function useSourceHealth(): void {
  const app = useApp();
  const { repoId, refreshKey } = app;

  useEffect(() => {
    if (!repoId) {
      setSourceHealth(new Map());
      setSuspectAlbumSources(new Map());
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const result = await api.sourceHealth({ repoId });
        if (cancelled) return;
        const next = new Map<string, SourceHealth>();
        for (const item of result.items) {
          next.set(item.sourceId, {
            sourceId: item.sourceId,
            rootState: item.rootState as SourceHealth["rootState"],
            fileCount: item.fileCount,
            pathInvalid: item.pathInvalid,
          });
        }
        setSourceHealth(next);
        setSuspectAlbumSources(
          new Map<string, readonly string[]>(Object.entries(result.suspectAlbumSourceIds)),
        );
      } catch {
        // 取不到状态**不是错误**：界面退回"不知道"，此时点击不触发扫描
        // （`shouldScanOnClick` 对未知一律返回 false）——宁可少扫，不要乱扫。
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [repoId, refreshKey]);
}

/**
 * 为「点击某个源 / 相册」提供**按需扫描**的能力。
 *
 * 返回的函数接收一组候选源 id，**只对其中路径可疑的**发起「扫描-基础」。
 *
 * **一次最多扫一个源**：单任务闸门只允许一条长任务（`task_shell`），第二个请求会被拒成
 * 「已有任务正在进行中」。因此这里只取第一个可疑源发起扫描，其余的等用户再点。
 */
export function useClickScan(): (candidateSourceIds: readonly string[]) => void {
  const app = useApp();
  const { t, status } = app;

  return useCallback(
    (candidateSourceIds: readonly string[]) => {
      if (!app.repoId) return;
      if (getTask()) {
        // 已有任务在跑：不插队（与「扫描」按钮同一条口径）。
        return;
      }
      const suspect = candidateSourceIds.find((id) => shouldScanOnClick(id));
      if (!suspect) return;

      void (async () => {
        try {
          const taskId = await api.sourceScan({
            repoId: app.repoId!,
            sourceId: suspect,
            full: false,
          });
          setTask({
            titleKey: "scan.title",
            taskId,
            sourceId: suspect,
            subtitle: null,
            messageKey: "scan.walking",
            messageParams: { count: 0 },
            processed: 0,
            total: 0,
            current: null,
            cancellable: true,
            pausable: true,
            updatedAt: Date.now(),
          });
          status(t("source.autoScanStarted"), "info");
        } catch (e) {
          status(t("source.scanStartFailed", { err: errorTextOf(t, e) }), "error");
        }
      })();
    },
    [app.repoId, status, t],
  );
}

/**
 * 某个相册的**可疑源**（成员来自哪些路径已失效的源）。
 *
 * 点相册时用它决定"扫哪些源"——**只扫可疑的**，健康源不惊动。
 */
export function suspectSourcesOfAlbum(albumId: string): readonly string[] {
  return getSuspectAlbumSources().get(albumId) ?? [];
}

/** 读当前缓存的路径状态（面板渲染时用；不订阅，因此不会触发重渲染）。 */
export function currentSourceHealth(): ReturnType<typeof getSourceHealth> {
  return getSourceHealth();
}
