import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  clampMangaPage,
  clampMangaZoom,
  mangaProgress,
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
});
