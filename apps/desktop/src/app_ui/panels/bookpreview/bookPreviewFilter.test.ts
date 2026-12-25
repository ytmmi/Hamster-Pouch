import assert from "node:assert/strict";
import { test } from "node:test";

import {
  classifyReadStatus,
  collectPresentMarks,
  fileExtensionOf,
  filterAndSortBooks,
} from "./bookPreviewFilter.ts";

test("fileExtensionOf extracts lowercased extension", () => {
  assert.equal(fileExtensionOf("a/b/novel.EPUB"), "epub");
  assert.equal(fileExtensionOf("readme"), "");
});

test("classifyReadStatus classifies unread, reading, finished", () => {
  assert.equal(classifyReadStatus(undefined), "unread");
  assert.equal(
    classifyReadStatus({
      readCount: 1,
      totalDurationSec: 30,
      lastReadAt: "2026-01-01T00:00:00Z",
      lastChapterKey: null,
      lastPageIndex: 1,
      lastPageCount: 10,
      lastProgress: 0.4,
    }),
    "reading",
  );
  assert.equal(
    classifyReadStatus({
      readCount: 2,
      totalDurationSec: 90,
      lastReadAt: "2026-01-02T00:00:00Z",
      lastChapterKey: null,
      lastPageIndex: 10,
      lastPageCount: 10,
      lastProgress: 1.0,
    }),
    "finished",
  );
});

test("filterAndSortBooks filters by format, query, marks, readStatus and sorts by lastRead", () => {
  const books = [
    { id: "1", relative_path: "a.epub", size: 100, mtime: "2026-01-01", marks: ["book"] },
    { id: "2", relative_path: "b.txt", size: 300, mtime: "2026-01-03", marks: ["book", "fav"] },
    { id: "3", relative_path: "c.pdf", size: 200, mtime: "2026-01-02", marks: [] },
  ];
  const statsById = {
    "1": {
      readCount: 1,
      totalDurationSec: 10,
      lastReadAt: "2026-02-01T00:00:00Z",
      lastChapterKey: null,
      lastPageIndex: 0,
      lastPageCount: 5,
      lastProgress: 0.2,
    },
    "2": {
      readCount: 3,
      totalDurationSec: 50,
      lastReadAt: "2026-03-01T00:00:00Z",
      lastChapterKey: null,
      lastPageIndex: 5,
      lastPageCount: 5,
      lastProgress: 1.0,
    },
  };

  assert.deepEqual(
    filterAndSortBooks(books, {
      query: "",
      selectedFormats: ["epub", "txt"],
      readStatus: "all",
      selectedMarks: ["book"],
      sortKey: "lastRead",
      sortDir: "desc",
      statsById,
    }).map((b) => b.id),
    ["2", "1"],
  );

  assert.deepEqual(
    filterAndSortBooks(books, {
      query: "c.",
      selectedFormats: [],
      readStatus: "unread",
      selectedMarks: [],
      sortKey: "name",
      sortDir: "asc",
      statsById,
    }).map((b) => b.id),
    ["3"],
  );
});

test("collectPresentMarks returns only marks present on items plus active selections", () => {
  const books = [
    { marks: ["book", "fav"] },
    { marks: ["book", " ", "manga"] },
    { marks: [] },
  ];
  assert.deepEqual(collectPresentMarks(books), ["book", "fav", "manga"]);
  assert.deepEqual(collectPresentMarks(books, ["reading"]), ["book", "fav", "manga", "reading"]);
  assert.deepEqual(collectPresentMarks([]), []);
});
