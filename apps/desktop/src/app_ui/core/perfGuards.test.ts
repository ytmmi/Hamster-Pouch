/**
 * 核心性能底座纯逻辑单测（零外部/DOM 依赖，可直接被 `node --test` 执行）：
 * - `urlCache` 有界 LRU 驱逐、热度刷新、`peek()` 同步读取与切库统一清理；
 * - 独立 `clearOnRepoSwitch: false` 缓存不受切库清理影响。
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { clearAllRepoScopedCaches, createUrlResolver } from "../shared/urlCache.ts";

test("createUrlResolver evicts least-recently-used entries when exceeding maxEntries", async () => {
  let calls = 0;
  const resolver = createUrlResolver<[string], string>(
    (k) => k,
    async (k) => {
      calls += 1;
      return `v:${k}`;
    },
    { maxEntries: 2 },
  );

  assert.equal(await resolver.resolve("a"), "v:a");
  assert.equal(await resolver.resolve("b"), "v:b");
  // 访问 a 刷新其 LRU 热度，使 b 成为最旧项
  assert.equal(await resolver.resolve("a"), "v:a");
  assert.equal(calls, 2);

  // 写入 c 应驱逐 b 而保留 a
  assert.equal(await resolver.resolve("c"), "v:c");
  assert.equal(resolver.peek("a"), "v:a");
  assert.equal(resolver.peek("b"), undefined);
  assert.equal(resolver.peek("c"), "v:c");

  clearAllRepoScopedCaches();
  assert.equal(resolver.peek("a"), undefined);
  assert.equal(resolver.peek("c"), undefined);
});

test("createUrlResolver respects clearOnRepoSwitch: false", async () => {
  const resolver = createUrlResolver<[string], string>(
    (k) => k,
    async (k) => `keep:${k}`,
    { maxEntries: 4, clearOnRepoSwitch: false },
  );

  assert.equal(await resolver.resolve("x"), "keep:x");
  clearAllRepoScopedCaches();
  assert.equal(resolver.peek("x"), "keep:x");
  resolver.clear();
  assert.equal(resolver.peek("x"), undefined);
});
