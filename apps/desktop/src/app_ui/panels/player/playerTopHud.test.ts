import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PLAYER_TOP_EDGE_PX,
  computePlayerTopHudVisible,
  isInPlayerTopEdge,
} from "./playerTopHud.ts";

describe("playerTopHud", () => {
  it("detects top-edge hover with exact boundary and HiDPI fractional top", () => {
    assert.equal(PLAYER_TOP_EDGE_PX, 48);
    assert.equal(isInPlayerTopEdge(100, 100), true);
    assert.equal(isInPlayerTopEdge(148, 100), true);
    assert.equal(isInPlayerTopEdge(148.5, 100), false);
    assert.equal(isInPlayerTopEdge(220, 100), false);
    assert.equal(isInPlayerTopEdge(99.6, 100.2), true);
  });

  it("computes visibility for video, edge hover, top hover, and rail open states", () => {
    assert.equal(
      computePlayerTopHudVisible({
        hasVideo: true,
        railOpen: false,
        hoveringTop: false,
        edgeHovered: false,
      }),
      false,
    );
    assert.equal(
      computePlayerTopHudVisible({
        hasVideo: true,
        railOpen: false,
        hoveringTop: false,
        edgeHovered: true,
      }),
      true,
    );
    assert.equal(
      computePlayerTopHudVisible({
        hasVideo: true,
        railOpen: false,
        hoveringTop: true,
        edgeHovered: false,
      }),
      true,
    );
    assert.equal(
      computePlayerTopHudVisible({
        hasVideo: true,
        railOpen: true,
        hoveringTop: false,
        edgeHovered: false,
      }),
      true,
    );
    assert.equal(
      computePlayerTopHudVisible({
        hasVideo: false,
        railOpen: false,
        hoveringTop: false,
        edgeHovered: false,
      }),
      true,
    );
  });
});
