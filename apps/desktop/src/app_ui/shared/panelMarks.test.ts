import assert from "node:assert/strict";
import test from "node:test";

import {
  PANEL_MARKS_VERSION,
  addCustomMark,
  autoMarksForMediaType,
  customMarkToken,
  dismissedMarksOf,
  emptyPanelMarksState,
  isAutoMark,
  marksOf,
  parsePanelMarksState,
  removeCustomMark,
  serializePanelMarksState,
  syncAlbumAutoMark,
  toggleMarkFromMenu,
} from "./panelMarks.ts";

test("parsePanelMarksState migrates v2 per-scope custom marks into v3 shared array", () => {
  const v2 = JSON.stringify({
    version: 2,
    custom: {
      albums: ["收藏", "  重点  "],
      sources: ["重点", "待整理"],
    },
    marks: {
      albums: { a1: ["custom:收藏", "manga"] },
      sources: { "src:s1": ["custom:待整理"] },
    },
    auto: { albums: { a1: ["image"] }, sources: {} },
    dismissed: { albums: { a1: ["manga"] }, sources: {} },
  });

  const parsed = parsePanelMarksState(v2);
  assert.deepEqual(parsed.custom, ["收藏", "重点", "待整理"]);
  assert.deepEqual(marksOf(parsed, "albums", "a1"), ["custom:收藏", "manga"]);
  assert.deepEqual(marksOf(parsed, "sources", "src:s1"), ["custom:待整理"]);
  // auto entry not present in marks is pruned; dismissed entry conflicting with marks is pruned
  assert.deepEqual(parsed.auto.albums, {});
  assert.deepEqual(parsed.dismissed.albums, {});

  const roundtrip = parsePanelMarksState(serializePanelMarksState(parsed));
  assert.equal(PANEL_MARKS_VERSION, 3);
  assert.deepEqual(roundtrip, parsed);
});

test("addCustomMark and removeCustomMark operate repo-wide across both scopes", () => {
  let state = emptyPanelMarksState();
  const added = addCustomMark(state, "  测试  标记 ");
  assert.ok(added);
  assert.equal(added.name, "测试 标记");
  state = added.state;
  const dup = addCustomMark(state, "测试 标记");
  assert.ok(dup);
  assert.equal(dup.state, state);

  const token = customMarkToken(added.name);
  state = {
    ...state,
    marks: {
      albums: { a1: [token, "book"] },
      sources: { "src:s1": [token, "media"] },
    },
    auto: {
      albums: { a1: [token] },
      sources: {},
    },
    dismissed: {
      albums: {},
      sources: { "dir:s1/sub": [token] },
    },
  };

  const removed = removeCustomMark(state, added.name);
  assert.deepEqual(removed.custom, []);
  assert.deepEqual(marksOf(removed, "albums", "a1"), ["book"]);
  assert.deepEqual(marksOf(removed, "sources", "src:s1"), ["media"]);
  assert.deepEqual(removed.auto.albums, {});
  assert.deepEqual(removed.dismissed.sources, {});
  assert.equal(removeCustomMark(removed, added.name), removed);
});

test("D139 auto mark sync and cancel behavior stays intact in v3", () => {
  assert.deepEqual(autoMarksForMediaType("unlimited"), []);
  assert.deepEqual(autoMarksForMediaType("program"), ["program"]);
  const base = emptyPanelMarksState();
  const synced = syncAlbumAutoMark(base, "a1", "image");
  assert.equal(isAutoMark(synced, "albums", "a1", "image"), true);
  const cancelled = toggleMarkFromMenu(synced, "albums", "a1", "image", false);
  assert.deepEqual(marksOf(cancelled, "albums", "a1"), []);
  assert.deepEqual(dismissedMarksOf(cancelled, "albums", "a1"), ["image"]);
  const resynced = syncAlbumAutoMark(cancelled, "a1", "image");
  assert.deepEqual(marksOf(resynced, "albums", "a1"), []);
});
