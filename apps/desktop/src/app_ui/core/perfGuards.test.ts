/**
 * 核心性能底座纯逻辑单测（零外部/DOM 依赖，可直接被 `node --test` 执行）：
 * - `urlCache` 有界 LRU 驱逐、热度刷新、`peek()` 同步读取与切库统一清理；
 * - 独立 `clearOnRepoSwitch: false` 缓存不受切库清理影响。
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { clearAllRepoScopedCaches, createUrlResolver } from "../shared/urlCache.ts";
import { colorMatchesTarget, sortFiles } from "../panels/mediaPreviewView.ts";
import { filterAndSortBooks } from "../panels/bookpreview/bookPreviewFilter.ts";
import { filterAndSortMangaItems } from "../panels/mangapreview/mangaPreviewHelpers.ts";
import { sortPrograms } from "../panels/programpreview/programView.ts";
import { convertBookPages } from "../panels/bookreader/zhConvert.ts";
import { edgeCurveBoundingBox, pointInRect, sampleEdgeCurve } from "../panels/blueprintGeometry.ts";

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

test("mediaPreviewView.sortFiles sorts across all keys and directions without mutating input", () => {
  const input = [
    { relative_path: "b/img10.jpg", size: 300, mtime: "1600000000000000000", media_type: "image" },
    { relative_path: "a/img2.jpg", size: 100, mtime: "1700000000000000000", media_type: "image" },
    { relative_path: "c/clip.mp4", size: 200, mtime: "1500000000000000000", media_type: "video" },
  ];
  assert.deepEqual(
    sortFiles(input, "name", "asc").map((f) => f.relative_path),
    ["c/clip.mp4", "a/img2.jpg", "b/img10.jpg"],
  );
  assert.deepEqual(
    sortFiles(input, "name", "desc").map((f) => f.relative_path),
    ["b/img10.jpg", "a/img2.jpg", "c/clip.mp4"],
  );
  assert.deepEqual(
    sortFiles(input, "size", "asc").map((f) => f.relative_path),
    ["a/img2.jpg", "c/clip.mp4", "b/img10.jpg"],
  );
  assert.deepEqual(
    sortFiles(input, "time", "asc").map((f) => f.relative_path),
    ["c/clip.mp4", "b/img10.jpg", "a/img2.jpg"],
  );
  assert.deepEqual(
    sortFiles(input, "type", "asc").map((f) => f.relative_path),
    ["a/img2.jpg", "b/img10.jpg", "c/clip.mp4"],
  );
  assert.equal(input[0].relative_path, "b/img10.jpg");
});

test("mediaPreviewView.colorMatchesTarget returns consistent results across cache hits", () => {
  const first = colorMatchesTarget("#d96b6b", "#d96b6b");
  const second = colorMatchesTarget("#d96b6b", "#d96b6b");
  const grayVsRed = colorMatchesTarget("#808080", "#d96b6b");
  assert.equal(first, true);
  assert.equal(second, true);
  assert.equal(grayVsRed, false);
});

test("filterAndSortBooks and filterAndSortMangaItems filter marks without Set churn and sort deterministically", () => {
  const books = [
    { id: "b1", relative_path: "vol10.epub", size: 20, mtime: "100", marks: ["book", "sci-fi"] },
    { id: "b2", relative_path: "vol2.epub", size: 50, mtime: "200", marks: ["book"] },
    { id: "b3", relative_path: "notes.txt", size: 10, mtime: "300", marks: [] },
  ];
  assert.deepEqual(
    filterAndSortBooks(books, {
      query: "",
      selectedFormats: [],
      readStatus: "all",
      selectedMarks: ["book"],
      sortKey: "name",
      sortDir: "asc",
      statsById: {},
    }).map((b) => b.id),
    ["b2", "b1"],
  );
  assert.deepEqual(
    filterAndSortBooks(books, {
      query: "",
      selectedFormats: [],
      readStatus: "all",
      selectedMarks: ["book", "sci-fi"],
      sortKey: "size",
      sortDir: "desc",
      statsById: {},
    }).map((b) => b.id),
    ["b1"],
  );

  const mangas = [
    { id: "m1", display_name: "ch10", media_type: "folder", mtime: "100", size: 10, marks: ["manga", "fav"] },
    { id: "m2", display_name: "ch2", media_type: "folder", mtime: "200", size: 20, marks: ["manga"] },
  ];
  assert.deepEqual(
    filterAndSortMangaItems(mangas, "folder", "", "name", "asc", { selectedMarks: ["manga"] }).map((m) => m.id),
    ["m2", "m1"],
  );
  assert.deepEqual(
    filterAndSortMangaItems(mangas, "all", "", "size", "desc", { selectedMarks: ["fav"] }).map((m) => m.id),
    ["m1"],
  );
});

test("programView.sortPrograms keeps null lastLaunchedAt at tail for both directions", () => {
  const rows = [
    { file_id: "p1", name: "Beta", last_launched_at: "2026-12-01T00:00:00Z", total_run_seconds: 10, launch_count: 1, size: 1 },
    { file_id: "p2", name: "Alpha", last_launched_at: null, total_run_seconds: 99, launch_count: 5, size: 1 },
    { file_id: "p3", name: "Gamma", last_launched_at: "2026-12-02T00:00:00Z", total_run_seconds: 20, launch_count: 2, size: 1 },
  ];
  assert.deepEqual(
    sortPrograms(rows, "lastLaunched", "asc").map((r) => r.file_id),
    ["p1", "p3", "p2"],
  );
  assert.deepEqual(
    sortPrograms(rows, "lastLaunched", "desc").map((r) => r.file_id),
    ["p3", "p1", "p2"],
  );
});

test("convertBookPages caches converted pages via WeakMap and separates s2t/t2s", () => {
  const p1 = {
    format: "text",
    encoding: "UTF-8",
    section: 0,
    section_count: 2,
    title: "阅读器设置",
    text: "计算机网络",
    blocks: null,
    next_cursor: "1",
    capped: false,
  };
  const p2 = {
    format: "text",
    encoding: "UTF-8",
    section: 1,
    section_count: 2,
    title: "书签",
    text: "数据库服务器",
    blocks: null,
    next_cursor: null,
    capped: false,
  };

  assert.equal(convertBookPages([p1], "none")[0], p1);
  const firstS2t = convertBookPages([p1], "s2t");
  assert.equal(firstS2t[0].title, "閱讀器設定");
  assert.equal(firstS2t[0].text, "電腦網路");

  // 追加新页时不重转旧页（复用 WeakMap 中缓存引用）
  const secondS2t = convertBookPages([p1, p2], "s2t");
  assert.equal(secondS2t[0], firstS2t[0]);
  assert.equal(secondS2t[1].title, "書籤");
  assert.equal(secondS2t[1].text, "資料庫伺服器");

  // 不同模式独立缓存
  const t2s = convertBookPages([p1], "t2s");
  assert.notEqual(t2s[0], firstS2t[0]);
  assert.equal(convertBookPages([p1], "t2s")[0], t2s[0]);
});

test("blueprintGeometry.edgeCurveBoundingBox strictly contains all sampled curve points", () => {
  const cases = [
    [
      { x: 0, y: 0 },
      { x: 200, y: 120 },
    ],
    [
      { x: 400, y: 300 },
      { x: 100, y: 50 },
    ],
    [
      { x: 10, y: 10 },
      { x: 12, y: 200 },
    ],
  ] as const;

  for (const [a, b] of cases) {
    const box = edgeCurveBoundingBox(a, b, 0);
    const samples = sampleEdgeCurve(a, b, 24);
    for (const pt of samples) {
      assert.equal(
        pointInRect(pt, box),
        true,
        `sample (${pt.x}, ${pt.y}) outside box ${JSON.stringify(box)}`,
      );
    }
  }
});
