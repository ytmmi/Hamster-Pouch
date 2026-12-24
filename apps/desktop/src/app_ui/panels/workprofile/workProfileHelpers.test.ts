import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  clampProgressPercent,
  filterAndOrderChapters,
  formatLastReadTime,
  formatReadingDuration,
} from "./workProfileHelpers.ts";

describe("clampProgressPercent", () => {
  it("clamps invalid and out-of-range values", () => {
    assert.equal(clampProgressPercent(null), 0);
    assert.equal(clampProgressPercent(undefined), 0);
    assert.equal(clampProgressPercent(Number.NaN), 0);
    assert.equal(clampProgressPercent(-0.2), 0);
    assert.equal(clampProgressPercent(1.5), 100);
  });

  it("rounds fractions to whole percentages", () => {
    assert.equal(clampProgressPercent(0.426), 43);
    assert.equal(clampProgressPercent(0), 0);
    assert.equal(clampProgressPercent(1), 100);
  });
});

describe("formatReadingDuration", () => {
  const units = {
    hours: (h: number, m: number) => `${h}h ${m}m`,
    minutes: (m: number) => `${m}m`,
    seconds: (s: number) => `${s}s`,
    empty: "—",
  };

  it("handles empty or zero values", () => {
    assert.equal(formatReadingDuration(0, units), "—");
    assert.equal(formatReadingDuration(-5, units), "—");
    assert.equal(formatReadingDuration(null, units), "—");
  });

  it("formats seconds, minutes, and hours", () => {
    assert.equal(formatReadingDuration(45, units), "45s");
    assert.equal(formatReadingDuration(125, units), "2m");
    assert.equal(formatReadingDuration(3720, units), "1h 2m");
  });
});

describe("formatLastReadTime", () => {
  it("handles empty and invalid inputs", () => {
    assert.equal(formatLastReadTime(null, "—"), "—");
    assert.equal(formatLastReadTime("", "—"), "—");
    assert.equal(formatLastReadTime("not-a-date", "—"), "—");
  });

  it("formats unix seconds and ISO dates as YYYY-MM-DD", () => {
    assert.equal(formatLastReadTime("2026-05-03T12:00:00Z", "—"), "2026-05-03");
    assert.match(formatLastReadTime(1700000000, "—"), /^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("filterAndOrderChapters", () => {
  const chapters = [
    { key: "1", title: "Chapter 1", subtitle: "18 pages" },
    { key: "2", title: "Chapter 2", subtitle: "24 pages" },
    { key: "3", title: "Extra Story", subtitle: "12 pages" },
  ];

  it("filters by title or subtitle case-insensitively", () => {
    assert.deepEqual(
      filterAndOrderChapters(chapters, "chapter", false).map((c) => c.key),
      ["1", "2"],
    );
    assert.deepEqual(
      filterAndOrderChapters(chapters, "12 PAGES", false).map((c) => c.key),
      ["3"],
    );
  });

  it("reverses order when descending is true", () => {
    assert.deepEqual(
      filterAndOrderChapters(chapters, "", true).map((c) => c.key),
      ["3", "2", "1"],
    );
    assert.deepEqual(
      filterAndOrderChapters(chapters, "chapter", true).map((c) => c.key),
      ["2", "1"],
    );
  });
});
