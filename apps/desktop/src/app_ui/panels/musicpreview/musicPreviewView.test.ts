import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { FileItem } from "../../shared/types";
import {
  buildMusicTrackEntry,
  clampMusicCoverSize,
  filterAndSortMusicTracks,
  formatMusicDuration,
  normalizeMusicSortDir,
  normalizeMusicSortKey,
  normalizeMusicView,
  placeholderGradientForTitle,
  resolveMusicEffectiveScope,
} from "./musicPreviewView.ts";

function makeFile(id: string, relPath: string, overrides: Partial<FileItem> = {}): FileItem {
  return {
    id,
    source_id: "s1",
    relative_path: relPath,
    media_type: "audio",
    marks: [],
    content_hash: null,
    content_hash_algo: null,
    content_hash_algo_version: null,
    perceptual_hash: null,
    perceptual_hash_algo: null,
    perceptual_hash_algo_version: null,
    size: 1000,
    mtime: "100",
    width: null,
    height: null,
    scan_time: "2026-12-25T00:00:00Z",
    verify_status: "ok",
    thumb_status: "not_generated",
    missing_status: 0,
    ...overrides,
  };
}

describe("musicPreviewView", () => {
  it("normalizes view, sort and cover size with card default", () => {
    assert.equal(normalizeMusicView(undefined), "card");
    assert.equal(normalizeMusicView("invalid"), "card");
    assert.equal(normalizeMusicView("cover"), "cover");
    assert.equal(normalizeMusicView("list"), "list");
    assert.equal(normalizeMusicSortKey("duration"), "duration");
    assert.equal(normalizeMusicSortKey("nope"), "name");
    assert.equal(normalizeMusicSortDir("desc"), "desc");
    assert.equal(normalizeMusicSortDir("weird"), "asc");
    assert.equal(clampMusicCoverSize(50), 100);
    assert.equal(clampMusicCoverSize(320), 260);
    assert.equal(clampMusicCoverSize(164), 160);
    assert.equal(clampMusicCoverSize(Number.NaN), 160);
  });

  it("formats durations cleanly", () => {
    assert.equal(formatMusicDuration(null), "--:--");
    assert.equal(formatMusicDuration(0), "--:--");
    assert.equal(formatMusicDuration(65_000), "01:05");
    assert.equal(formatMusicDuration(3_725_000), "1:02:05");
  });

  it("builds track entries preferring tags over filename fallback", () => {
    const tagged = buildMusicTrackEntry(makeFile("1", "Artist - Fallback.flac"), {
      file_id: "1",
      title: "Real Title",
      artist: "Real Artist",
      album: "Real Album",
      duration_ms: 180_000,
      cover_path: null,
      cover_color: "#334455",
      has_cover_override: true,
      favorited: true,
    });
    assert.equal(tagged.title, "Real Title");
    assert.equal(tagged.artist, "Real Artist");
    assert.equal(tagged.album, "Real Album");
    assert.equal(tagged.ext, "flac");
    assert.equal(tagged.coverColor, "#334455");

    const fallback = buildMusicTrackEntry(makeFile("2", "Band - Song.mp3"), null);
    assert.equal(fallback.title, "Song");
    assert.equal(fallback.artist, "Band");
    assert.equal(fallback.ext, "mp3");
  });

  it("filters by query, music mark, favorite, format and sorts accurately", () => {
    const e1 = buildMusicTrackEntry(
      makeFile("1", "A - Alpha.flac", { marks: ["music"], size: 300, mtime: "10" }),
      {
        file_id: "1",
        title: "Alpha",
        artist: "Zoe",
        album: "One",
        duration_ms: 200_000,
        cover_path: null,
        cover_color: null,
        has_cover_override: false,
        favorited: true,
      },
    );
    const e2 = buildMusicTrackEntry(
      makeFile("2", "B - Beta.mp3", { marks: ["audio"], size: 100, mtime: "20" }),
      {
        file_id: "2",
        title: "Beta",
        artist: "Amy",
        album: "Two",
        duration_ms: 120_000,
        cover_path: null,
        cover_color: null,
        has_cover_override: false,
        favorited: false,
      },
    );
    const base = {
      query: "",
      onlyMusicMark: false,
      onlyFavorites: false,
      exts: [],
      marks: [],
      favoriteIds: new Set(["1"]),
    };
    assert.deepEqual(
      filterAndSortMusicTracks([e1, e2], { ...base, onlyMusicMark: true }, "name", "asc").map(
        (x) => x.file.id,
      ),
      ["1"],
    );
    assert.deepEqual(
      filterAndSortMusicTracks([e1, e2], { ...base, onlyFavorites: true }, "name", "asc").map(
        (x) => x.file.id,
      ),
      ["1"],
    );
    assert.deepEqual(
      filterAndSortMusicTracks([e1, e2], { ...base, query: "amy" }, "name", "asc").map(
        (x) => x.file.id,
      ),
      ["2"],
    );
    assert.deepEqual(
      filterAndSortMusicTracks([e1, e2], { ...base, exts: ["flac"] }, "name", "asc").map(
        (x) => x.file.id,
      ),
      ["1"],
    );
    assert.deepEqual(
      filterAndSortMusicTracks([e1, e2], base, "duration", "asc").map((x) => x.file.id),
      ["2", "1"],
    );
    assert.deepEqual(
      filterAndSortMusicTracks([e1, e2], base, "artist", "asc").map((x) => x.file.id),
      ["2", "1"],
    );
  });

  it("resolves effective scope in auto mode and generates deterministic gradients", () => {
    assert.equal(
      resolveMusicEffectiveScope("auto", { albumId: "a1", sourceId: "s1", dirPath: "sub" }),
      "album",
    );
    assert.equal(
      resolveMusicEffectiveScope("auto", { albumId: null, sourceId: "s1", dirPath: "sub" }),
      "dir",
    );
    assert.equal(
      resolveMusicEffectiveScope("auto", { albumId: null, sourceId: "s1", dirPath: null }),
      "source",
    );
    assert.equal(
      resolveMusicEffectiveScope("auto", { albumId: null, sourceId: null, dirPath: null }),
      "all",
    );
    assert.equal(
      placeholderGradientForTitle("Same"),
      placeholderGradientForTitle("Same"),
    );
  });
});
