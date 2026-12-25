/**
 * 程序图标的**进程内共享缓存**（D272 / 规划 §15.8.6 A2）。
 *
 * ## 为什么需要它
 *
 * `ProgramIcon.tsx` 的做法是**每个格子自己 `useEffect` 取一次** `program.icon`。
 * 在程序预览里那可行（格子数 90+ 量级）；在**相册**里不可行——一次可能几百个程序行，
 * 每个都发一条命令就是几百次 IPC，且没有去重（同一 fileId 出现在多个相册里会各取一遍）。
 *
 * 因此相册 / 媒体预览这条路径必须有一份**进程内缓存**：取过一次就不再发命令，
 * 同一 fileId 无论出现在哪个相册都只取一次。
 *
 * ## 缓存骨架**复用** `shared/urlCache.ts`（不自己写一份）
 *
 * 「先查结果表 → 再合在途表 → 后落缓存」这个次序没有第二种正确写法，写错一处就是
 * **同一个文件被并发请求两次**，或者**失败被永久缓存**（`urlCache.ts` 的头注释）。
 * D208 的 `check:media-url` 把"不许再抄回去"变成了断言：本文件第一版自建了一张在途表，
 * 门禁立刻红了（`useProgramIcons.ts 自建在途表`）。
 *
 * ## 三个刻意的边界
 *
 * 1. **失败也缓存**：`load` 里把异常 `catch` 成 `null`（三档回落全空）。
 *    `urlCache` 的约定是"`load` 抛错不写缓存"，而这里**要**缓存失败——否则一个取不到
 *    图标的程序会在每次滚动经过时都重发一次注定失败的命令。
 * 2. **`refreshSeed` 按 fileId 计数**（与 D266 的 per-file 刷新纪律同向）：
 *    刷新种子**进缓存键**，因此某一格递增时**只有它**换了键、只有它重取，
 *    其余格子仍命中旧键——这不是"全局清空再全量重取"。
 * 3. **不 prefetch**：只有真正被渲染的格子才发起取数（与缩略图"挂载即预热"的窗口
 *    纪律同向）。这里没有"提前取一批"的逻辑——那会在大相册上把几百条命令一次性打出去。
 *
 * ## 为什么不用 `thumbUrl.ts` 那套缓存
 *
 * 那个管的是**内容哈希**命名的缩略图（`thumb.get`）；程序行**没有内容哈希**
 * （方案 C 的硬约束：目录哈希要把 GB 级读一遍），且走的是 `program.icon` 这条不同的命令。
 * 混进同一个缓存会让两条语义不同的取数共用一套失效规则。**骨架**共用、**缓存**分开。
 */

import { useEffect, useState } from "react";

import { assetUrl } from "../shared/assetUrl";
import { programIcon } from "../shared/api/program";
import { createUrlResolver } from "../shared/urlCache";

/**
 * `program.icon` 的进程内解析器。
 *
 * 缓存键 = `repoId` + `fileId` + **刷新种子**：
 * - 带 `repoId`：`fileId` 在仓库间可能复用（`urlCache` 头注释的默认建议）；
 * - 带种子：某格递增种子 ⇒ 它的键变 ⇒ 只有它重取；其余格子仍命中旧键。
 *
 * `load` **不抛**：三档回落全空或命令失败都折成 `null` 并**进缓存**（见头注释第 1 条）。
 */
const iconResolver = createUrlResolver<[string, string, number], string | null>(
  (repoId, fileId, seed) => `${repoId}\u{1f}${fileId}\u{1f}${seed}`,
  async (repoId, fileId, seed) => {
    try {
      // `seed > 0` = 用户显式刷新过这一格 ⇒ 告诉后端"这次是用户要求的"
      // （打破 `icon_status = -1` 的"不重试"口径）。
      const outcome = await programIcon(repoId, fileId, seed > 0);
      return outcome.path;
    } catch {
      // 取图标失败**不是**面板错误：它在回落链里，文字封面恒可画。
      return null;
    }
  },
  { maxEntries: 256 },
);

/**
 * 同步查看缓存中是否已有程序图标路径（`undefined` = 未取过；`null` = 已确认无图标）。
 */
export function peekProgramIconPath(
  repoId: string,
  fileId: string,
  seed = 0,
): string | null | undefined {
  return iconResolver.peek(repoId, fileId, seed);
}

/**
 * 解析程序图标的本地缓存路径（并发同键去重，失败折成 `null` 并缓存）。
 */
export function resolveProgramIconPath(
  repoId: string,
  fileId: string,
  seed = 0,
): Promise<string | null> {
  return iconResolver.resolve(repoId, fileId, seed);
}

function formatIconUrl(path: string | null | undefined, seed: number): string | undefined {
  if (!path) return undefined;
  const base = assetUrl(path);
  return seed > 0 ? `${base}?v=${seed}` : base;
}

/**
 * 在组件里取一个程序图标的**可显示 URL**。
 *
 * - 缓存已有 → `peek` 同步命中，**零命令、零闪烁**（虚拟化滚动会反复重挂格子，
 *   重挂时不能又闪一下文字封面）；
 * - 否则发一次 `program.icon`（并发同键自动合并），完成后 `setState`；
 * - `refreshSeed` 里**本 fileId** 那一项变化时换键重取。
 *
 * 返回 `undefined` = 还没取到 / 取不到（调用方此时画文字封面，**不是空白**）。
 */
export function useProgramIcons(
  repoId: string,
  fileId: string,
  refreshSeed: Record<string, number> = {},
): string | undefined {
  // `fileId` 为空 = **这一格不是程序行**（调用方用空串表示"不取"）。
  // 钩子必须仍然被调用（Hook 规则），但**一条命令都不发**。
  const disabled = fileId === "";
  const seed = refreshSeed[fileId] ?? 0;
  // 同步初值：缓存命中时**不**经过异步（见上面第 1 条）。
  const [url, setUrl] = useState<string | undefined>(() => {
    if (disabled) return undefined;
    const cached = iconResolver.peek(repoId, fileId, seed);
    return formatIconUrl(cached, seed);
  });

  useEffect(() => {
    if (disabled) return;
    let cancelled = false;
    void iconResolver.resolve(repoId, fileId, seed).then((path) => {
      if (cancelled) return;
      setUrl(formatIconUrl(path, seed));
    });
    return () => {
      cancelled = true;
    };
    // `disabled` 是 `fileId === ""` 的派生量，随 `fileId` 一起变，不必单列。
  }, [repoId, fileId, seed]);

  return url;
}
