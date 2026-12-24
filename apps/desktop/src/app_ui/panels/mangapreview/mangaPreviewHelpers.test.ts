import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MANGA_COVER_SIZE_DEFAULT,
  MANGA_COVER_SIZE_MAX,
  MANGA_COVER_SIZE_MIN,
  clampMangaCoverSize,
  filterAndSortMangaItems,
  type MangaSortableItem,
} from "./mangaPreviewHelpers.ts";

const SAMPLE: MangaSortableItem[] = [
  { display_name: "Vol.10", media_type: "archive", mtime: 300, size: 1200 },
  { display_name: "Vol.2", media_type: "folder", mtime: 100, size: 3000 },
  { display_name: "alpha", media_type: "pdf", mtime: 200, size: 500 },
];

describe("clampMangaCoverSize", () => {
  it("falls back to default for non-finite values", () => {
    assert.equal(clampMangaCoverSize(Number.NaN), MANGA_COVER_SIZE_DEFAULT);
    assert.equal(clampMangaCoverSize(Number.POSITIVE_INFINITY), MANGA_COVER_SIZE_DEFAULT);
  });

  it("clamps to min/max bounds", () => {
    assert.equal(clampMangaCoverSize(20), MANGA_COVER_SIZE_MIN);
    assert.equal(clampMangaCoverSize(999), MANGA_COVER_SIZE_MAX);
  });

  it("snaps to step of 8", () => {
    assert.equal(clampMangaCoverSize(155), 152);
    assert.equal(clampMangaCoverSize(157), 160);
  });
});

describe("filterAndSortMangaItems", () => {
  it("filters by media_type and case-insensitive query", () => {
    assert.deepEqual(
      filterAndSortMangaItems(SAMPLE, "folder", "", "name", "asc").map((i) => i.display_name),
      ["Vol.2"],
    );
    assert.deepEqual(
      filterAndSortMangaItems(SAMPLE, "all", "VOL", "name", "asc").map((i) => i.display_name),
      ["Vol.2", "Vol.10"],
    );
  });

  it("sorts naturally by name in asc and desc order", () => {
    assert.deepEqual(
      filterAndSortMangaItems(SAMPLE, "all", "", "name", "asc").map((i) => i.display_name),
      ["alpha", "Vol.2", "Vol.10"],
    );
    assert.deepEqual(
      filterAndSortMangaItems(SAMPLE, "all", "", "name", "desc").map((i) => i.display_name),
      ["Vol.10", "Vol.2", "alpha"],
    );
  });

  it("sorts by numeric and ISO string mtime, and by size", () => {
    assert.deepEqual(
      filterAndSortMangaItems(SAMPLE, "all", "", "mtime", "desc").map((i) => i.display_name),
      ["Vol.10", "alpha", "Vol.2"],
    );
    assert.deepEqual(
      filterAndSortMangaItems(SAMPLE, "all", "", "size", "asc").map((i) => i.display_name),
      ["alpha", "Vol.10", "Vol.2"],
    );
    const isoItems: MangaSortableItem[] = [
      { display_name: "old", media_type: "archive", mtime: "2024-01-01T00:00:00Z", size: 10 },
      { display_name: "new", media_type: "archive", mtime: "2026-05-01T00:00:00Z", size: 10 },
      { display_name: "mid", media_type: "archive", mtime: "2025-03-01T00:00:00Z", size: 10 },
    ];
    assert.deepEqual(
      filterAndSortMangaItems(isoItems, "all", "", "mtime", "desc").map((i) => i.display_name),
      ["new", "mid", "old"],
    );
  });
});
