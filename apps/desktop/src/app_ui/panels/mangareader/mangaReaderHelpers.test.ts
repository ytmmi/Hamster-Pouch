import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  clampMangaPage,
  clampMangaZoom,
  decodeMangaBookmarkCursor,
  encodeMangaBookmarkCursor,
  mangaProgress,
  resolveMangaStageClick,
  stepMangaPage,
  visiblePageIndices,
} from "./mangaReaderHelpers.ts";

describe("mangaReaderHelpers", () => {
  it("computes single and double page spreads and steps cleanly", () => {
    assert.deepEqual(visiblePageIndices(0, 10, "single"), [0]);
    assert.deepEqual(visiblePageIndices(0, 10, "double"), [0, 1]);
    assert.deepEqual(visiblePageIndices(9, 10, "double"), [9]);
    assert.equal(stepMangaPage(0, 10, "double", 1), 2);
    assert.equal(stepMangaPage(1, 10, "single", -1), 0);
    assert.equal(clampMangaPage(99, 5), 4);
    assert.equal(clampMangaZoom(99), 4);
    assert.equal(clampMangaZoom(0.01), 0.25);
    assert.equal(mangaProgress(0, 10), 0.1);
    assert.equal(mangaProgress(9, 10), 1);
  });

  it("supports double-page cover offset pairing and stepping", () => {
    assert.deepEqual(visiblePageIndices(0, 6, "double", true), [0]);
    assert.deepEqual(visiblePageIndices(1, 6, "double", true), [1, 2]);
    assert.deepEqual(visiblePageIndices(2, 6, "double", true), [1, 2]);
    assert.deepEqual(visiblePageIndices(5, 6, "double", true), [5]);
    assert.equal(stepMangaPage(0, 6, "double", 1, true), 1);
    assert.equal(stepMangaPage(1, 6, "double", 1, true), 3);
    assert.equal(stepMangaPage(3, 6, "double", -1, true), 1);
    assert.equal(stepMangaPage(1, 6, "double", -1, true), 0);
  });

  it("encodes and decodes manga bookmark cursors", () => {
    const encoded = encodeMangaBookmarkCursor("ch:01", 12);
    assert.equal(encoded, "manga:ch:01:12");
    assert.deepEqual(decodeMangaBookmarkCursor(encoded), {
      chapterKey: "ch:01",
      pageIndex: 12,
    });
    assert.deepEqual(decodeMangaBookmarkCursor("manga::0"), {
      chapterKey: null,
      pageIndex: 0,
    });
    assert.equal(decodeMangaBookmarkCursor("cursor:120"), null);
  });

  it("resolves 3-zone stage clicks respecting mode, direction, and railsOpen", () => {
    assert.equal(resolveMangaStageClick(0.1, "single", "rtl", true), "close-rails");
    assert.equal(resolveMangaStageClick(0.5, "single", "ltr", true), "close-rails");
    assert.equal(resolveMangaStageClick(0.1, "strip", "rtl", false), "toggle-hud");
    assert.equal(resolveMangaStageClick(0.9, "strip", "ltr", false), "toggle-hud");
    assert.equal(resolveMangaStageClick(0.2, "single", "rtl", false), "next");
    assert.equal(resolveMangaStageClick(0.8, "single", "rtl", false), "prev");
    assert.equal(resolveMangaStageClick(0.5, "single", "rtl", false), "toggle-hud");
    assert.equal(resolveMangaStageClick(0.2, "double", "ltr", false), "prev");
    assert.equal(resolveMangaStageClick(0.8, "double", "ltr", false), "next");
    assert.equal(resolveMangaStageClick(0.5, "double", "ltr", false), "toggle-hud");
  });
});
