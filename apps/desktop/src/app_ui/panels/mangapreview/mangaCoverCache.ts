/**
 * 漫画封面 LRU 缓存与有界并发加载队列（最多并发 3）。
 *
 * 复用 `shared/urlCache.ts` 的 `createUrlResolver`，遵守 `check:media-url` 单一骨架约束，
 * 并在仓库切换时自动清空缓存与待发队列。
 */

import { mangaCover } from "../../shared/api";
import { assetUrl } from "../../shared/assetUrl";
import { createUrlResolver, registerRepoCacheCleaner } from "../../shared/urlCache";

const MANGA_COVER_CACHE_MAX = 256;
const MANGA_COVER_CONCURRENCY = 3;

interface QueueJob {
  run: () => void;
}

const pendingQueue: QueueJob[] = [];
let inFlightCount = 0;

function pumpQueue(): void {
  while (inFlightCount < MANGA_COVER_CONCURRENCY && pendingQueue.length > 0) {
    const job = pendingQueue.shift();
    if (!job) break;
    inFlightCount += 1;
    job.run();
  }
}

function enqueueCoverTask<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    pendingQueue.push({
      run: () => {
        task()
          .then(resolve, reject)
          .finally(() => {
            inFlightCount = Math.max(0, inFlightCount - 1);
            pumpQueue();
          });
      },
    });
    pumpQueue();
  });
}

const coverResolver = createUrlResolver<[string, string, number], string>(
  (repoId, fileId, seed) => `${repoId}/${fileId}@${seed}`,
  (repoId, fileId) =>
    enqueueCoverTask(() =>
      mangaCover(repoId, fileId)
        .then((cover) => (cover ? assetUrl(cover.path) : ""))
        .catch(() => ""),
    ),
  { maxEntries: MANGA_COVER_CACHE_MAX },
);

/** 同步读取已缓存的漫画封面 URL（未命中返回 `undefined`）。 */
export function peekMangaCover(repoId: string, fileId: string, seed = 0): string | undefined {
  return coverResolver.peek(repoId, fileId, seed);
}

/** 异步解析漫画封面 URL（带 LRU 缓存、in-flight 去重与并发上限 3）。 */
export function resolveMangaCover(repoId: string, fileId: string, seed = 0): Promise<string> {
  return coverResolver.resolve(repoId, fileId, seed);
}

/** 清空待发封面请求队列（面板切后台或切库时调用）。 */
export function clearMangaCoverQueue(): void {
  pendingQueue.length = 0;
}

registerRepoCacheCleaner(() => {
  clearMangaCoverQueue();
});
