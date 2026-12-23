import assert from "node:assert/strict";
import test from "node:test";

import {
  commonInheritedMarks,
  effectiveMarksForAlbum,
  effectiveMarksForObject,
  effectiveMarksForSourceNode,
  inheritedMarksForAlbum,
  inheritedMarksForObject,
  inheritedMarksForSourceNode,
  isMarkLockedByInheritance,
  sourceAncestorKeysForObject,
  type AlbumParentNode,
} from "./markInheritance.ts";
import { emptyPanelMarksState, setMark } from "./panelMarks.ts";

test("nested album inheritance propagates down and keeps parent marks locked", () => {
  const albumById = new Map<string, AlbumParentNode>([
    ["root", { id: "root", parent_album_id: null }],
    ["child", { id: "child", parent_album_id: "root" }],
    ["grand", { id: "grand", parent_album_id: "child" }],
  ]);

  let state = emptyPanelMarksState();
  state = setMark(state, "albums", "root", "manga", true);
  state = setMark(state, "albums", "child", "custom:连载", true);
  state = setMark(state, "albums", "grand", "book", true);

  assert.deepEqual(inheritedMarksForAlbum(state, "root", albumById), []);
  assert.deepEqual(inheritedMarksForAlbum(state, "child", albumById), ["manga"]);
  assert.deepEqual(inheritedMarksForAlbum(state, "grand", albumById), ["manga", "custom:连载"]);
  assert.deepEqual(effectiveMarksForAlbum(state, "grand", albumById), [
    "book",
    "manga",
    "custom:连载",
  ]);

  const objectInherited = inheritedMarksForObject(state, {
    kind: "album",
    albumId: "root",
    leafAlbumId: "grand",
    albumById,
  });
  assert.deepEqual(objectInherited, ["manga", "custom:连载", "book"]);
  assert.equal(isMarkLockedByInheritance("manga", objectInherited), true);
  assert.equal(isMarkLockedByInheritance("image", objectInherited), false);
});

test("album chain inheritance does not mix physical source marks (A1)", () => {
  const albumById = new Map<string, AlbumParentNode>([
    ["a1", { id: "a1", parent_album_id: null }],
  ]);
  let state = emptyPanelMarksState();
  state = setMark(state, "sources", "src:s1", "video", true);
  state = setMark(state, "albums", "a1", "manga", true);

  const inherited = inheritedMarksForObject(state, {
    kind: "album",
    albumId: "a1",
    albumById,
  });
  assert.deepEqual(inherited, ["manga"]);
  assert.equal(inherited.includes("video"), false);
});

test("album cycle guard terminates without infinite loop", () => {
  const albumById = new Map<string, AlbumParentNode>([
    ["a", { id: "a", parent_album_id: "b" }],
    ["b", { id: "b", parent_album_id: "a" }],
  ]);
  let state = emptyPanelMarksState();
  state = setMark(state, "albums", "a", "image", true);
  state = setMark(state, "albums", "b", "book", true);

  assert.deepEqual(inheritedMarksForAlbum(state, "a", albumById), ["book"]);
  assert.deepEqual(effectiveMarksForAlbum(state, "a", albumById), ["image", "book"]);
});

test("source hierarchy inheritance and program root boundary (A2 + A3)", () => {
  const programRoots = [{ source_id: "s1", dir_relative_path: "games/MyGame" }];
  let state = emptyPanelMarksState();
  state = setMark(state, "sources", "src:s1", "media", true);
  state = setMark(state, "sources", "dir:s1/games", "program", true);
  // Stale mark on program directory should NOT pass down to inner scanned files.
  state = setMark(state, "sources", "dir:s1/games/MyGame", "custom:stale", true);

  assert.deepEqual(inheritedMarksForSourceNode(state, "s1", null, programRoots), []);
  assert.deepEqual(inheritedMarksForSourceNode(state, "s1", "games", programRoots), ["media"]);
  assert.deepEqual(effectiveMarksForSourceNode(state, "s1", "games", programRoots), [
    "program",
    "media",
  ]);

  // Program directory object inherits only strict ancestors (src + games).
  const progInherited = inheritedMarksForObject(state, {
    kind: "source",
    sourceId: "s1",
    relativePath: "games/MyGame",
    isProgramDir: true,
    programRoots,
  });
  assert.deepEqual(progInherited, ["media", "program"]);

  // Inner file inside a program inherits ancestors ABOVE the program, NOT the program itself.
  assert.deepEqual(
    sourceAncestorKeysForObject("s1", "games/MyGame/assets/pic.png", false, programRoots),
    ["src:s1", "dir:s1/games"],
  );
  const innerFileInherited = inheritedMarksForObject(state, {
    kind: "source",
    sourceId: "s1",
    relativePath: "games/MyGame/assets/pic.png",
    isProgramDir: false,
    programRoots,
  });
  assert.deepEqual(innerFileInherited, ["media", "program"]);
  assert.equal(innerFileInherited.includes("custom:stale"), false);

  // Regular file outside any program inherits full directory chain.
  const normalFileInherited = inheritedMarksForObject(state, {
    kind: "source",
    sourceId: "s1",
    relativePath: "games/covers/a.png",
    isProgramDir: false,
    programRoots,
  });
  assert.deepEqual(normalFileInherited, ["media", "program"]);
});

test("overlapping own and inherited marks restore own mark when collection drops it (A5)", () => {
  const own = ["book", "manga"];
  const inheritedWithOverlap = ["manga", "custom:精选"];
  assert.deepEqual(effectiveMarksForObject(own, inheritedWithOverlap), [
    "book",
    "manga",
    "custom:精选",
  ]);
  assert.equal(isMarkLockedByInheritance("manga", inheritedWithOverlap), true);
  assert.equal(isMarkLockedByInheritance("book", inheritedWithOverlap), false);

  // After collection removes manga, own mark remains intact and unlocked.
  const afterCollectionRemoved: string[] = [];
  assert.deepEqual(effectiveMarksForObject(own, afterCollectionRemoved), ["book", "manga"]);
  assert.equal(isMarkLockedByInheritance("manga", afterCollectionRemoved), false);
});

test("commonInheritedMarks returns intersection across multi-selection", () => {
  assert.deepEqual(commonInheritedMarks([]), []);
  assert.deepEqual(commonInheritedMarks([["a", "b"]]), ["a", "b"]);
  assert.deepEqual(commonInheritedMarks([["a", "b", "c"], ["b", "c", "d"], ["c", "b"]]), [
    "b",
    "c",
  ]);
});
