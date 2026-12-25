/**
 * 「解析一次、结果留住、在途合并」的唯一实现（URL 类缓存的骨架）。
 *
 * 缩略图、全分辨率预览、媒体源三处曾各写一份完全同形的代码：一张结果表、一张
 * 在途表，命中就返回 → 在途就返回同一个 Promise → 否则发请求并在兑现后落缓存；
 * 清空时两张表一起清。
 *
 * 三份的差别只有：键怎么拼（缩略图带分辨率档）、失败怎么表达（`null` 还是带
 * `error` 的对象）。这些正是调用方自己的事；而「先查、再合、后落、清两张表」的
 * 次序没有第二种正确写法——写错一处就是**同一个文件被并发请求两次**（后端多做一次
 * 解码/转码），或者**失败被永久缓存**。
 *
 * 因此骨架收在这里，调用方只给两样东西：
 *
 * - `keyOf(...args)`：把这次请求折成一个缓存键；
 * - `load(...args)`：真正发请求。**失败语义由它决定**——想「失败也算一种结果」就在
 *   里面 `catch` 成值（会被缓存）；想「失败不缓存、下次重试」就直接抛，骨架只缓存
 *   **兑现**的结果。
 *
 * 键里该不该带仓库 id 由调用方决定（`fileId` 在仓库间可能复用，带上是更稳的默认）。
 */

/** 一个键值缓存的解析入口。 */
export interface UrlResolver<Args extends readonly unknown[], T> {
  /** 命中缓存 / 合并在途请求 / 否则发起一次 `load`。 */
  resolve(...args: Args): Promise<T>;
  /**
   * **同步**查结果表（D272 补）：命中返回已兑现的值，**未命中返回 `undefined`**。
   *
   * ## 为什么需要它
   *
   * `resolve` 永远是异步的（返回 Promise），哪怕命中缓存也要等一个微任务。
   * 对**虚拟化列表里的格子**这不可接受：格子随滚动反复卸载 / 重挂，每次重挂都会
   * 先渲染一帧"还没取到"再变成"取到了"——缓存明明命中，界面却每次都闪一下。
   * （程序图标就是这种场景：相册里几百个程序行，滚动时同一格会重挂很多次。）
   *
   * `peek` 让调用方把"缓存命中"变成**初值**（`useState(() => peek(...))`），
   * 于是重挂时零命令、零闪烁。
   *
   * ## 两条纪律
   *
   * - **不发起请求**：未命中就是 `undefined`，调用方要么等 `resolve`，要么自己降级。
   * - **`undefined` 不等于"取不到"**：`T` 自己可能是 `null`（"取过、确实没有"）。
   *   要区分两者，判 `=== undefined`，**不要**写 `if (!peek(...))`。
   */
  peek(...args: Args): T | undefined;
  /** 清空结果表与在途表（仓库切换后旧 fileId 恒失效）。 */
  clear(): void;
}

/** 可选的缓存配置（支持有界 LRU 与切库自动清理）。 */
export interface UrlResolverOptions {
  /** 结果表最大条目数；超过后按 LRU 驱逐最久未访问项。默认无上限。 */
  maxEntries?: number;
  /** 是否在仓库切换（`clearAllRepoScopedCaches()`）时自动清空。默认 `true`。 */
  clearOnRepoSwitch?: boolean;
}

const repoCleaners = new Set<() => void>();

/** 注册一个仓库级缓存清理器（仓库切换或最小化回收时统一调用）。 */
export function registerRepoCacheCleaner(cleaner: () => void): () => void {
  repoCleaners.add(cleaner);
  return () => {
    repoCleaners.delete(cleaner);
  };
}

/** 一键清空所有已登记的仓库级内存缓存。 */
export function clearAllRepoScopedCaches(): void {
  for (const cleaner of [...repoCleaners]) {
    cleaner();
  }
}

/**
 * 造一个解析器。
 *
 * `load` 抛错时**不写缓存**：错误原样传给这次（及并发的）调用方，下次再调会重新请求。
 */
export function createUrlResolver<Args extends readonly unknown[], T>(
  keyOf: (...args: Args) => string,
  load: (...args: Args) => Promise<T>,
  options: UrlResolverOptions = {},
): UrlResolver<Args, T> {
  const settled = new Map<string, T>();
  const inflight = new Map<string, Promise<T>>();
  const maxEntries = options.maxEntries;

  const trim = (): void => {
    if (maxEntries === undefined || maxEntries <= 0) return;
    while (settled.size > maxEntries) {
      const oldest = settled.keys().next().value;
      if (oldest === undefined) break;
      settled.delete(oldest);
    }
  };

  const resolver: UrlResolver<Args, T> = {
    resolve(...args: Args): Promise<T> {
      const key = keyOf(...args);
      if (settled.has(key)) {
        const hit = settled.get(key) as T;
        // LRU 刷新热度
        if (maxEntries !== undefined) {
          settled.delete(key);
          settled.set(key, hit);
        }
        return Promise.resolve(hit);
      }
      const running = inflight.get(key);
      if (running) {
        return running;
      }
      const pending = load(...args)
        .then((value): T => {
          settled.delete(key);
          settled.set(key, value);
          trim();
          return value;
        })
        .finally(() => {
          inflight.delete(key);
        });
      inflight.set(key, pending);
      return pending;
    },
    peek(...args: Args): T | undefined {
      const key = keyOf(...args);
      return settled.has(key) ? settled.get(key) : undefined;
    },
    clear(): void {
      settled.clear();
      inflight.clear();
    },
  };

  if (options.clearOnRepoSwitch !== false) {
    registerRepoCacheCleaner(() => resolver.clear());
  }
  return resolver;
}
