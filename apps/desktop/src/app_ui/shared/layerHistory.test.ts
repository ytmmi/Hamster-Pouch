import assert from "node:assert/strict";
import { describe, it, beforeEach } from "node:test";
import {
  clearLayerHistory,
  peekLayerHistory,
  popLayerHistory,
  pushLayerHistory,
} from "./layerHistory.ts";

describe("layerHistory", () => {
  beforeEach(() => {
    clearLayerHistory();
  });

  it("pushes distinct previous layers and pops in LIFO order", () => {
    pushLayerHistory("r1", "l_main", "l_2");
    pushLayerHistory("r1", "l_2", "l_3");
    assert.deepEqual(peekLayerHistory("r1"), ["l_main", "l_2"]);

    const valid = ["l_main", "l_2", "l_3"];
    assert.equal(popLayerHistory("r1", "l_3", valid), "l_2");
    assert.equal(popLayerHistory("r1", "l_2", valid), "l_main");
    assert.equal(popLayerHistory("r1", "l_main", valid), null);
  });

  it("skips deleted layers and same-as-current entries", () => {
    pushLayerHistory("r1", "l_main", "l_deleted");
    pushLayerHistory("r1", "l_deleted", "l_2");
    assert.equal(popLayerHistory("r1", "l_2", ["l_main", "l_2"]), "l_main");
  });

  it("ignores duplicate consecutive or self-transitions", () => {
    pushLayerHistory("r1", "l_main", "l_main");
    pushLayerHistory("r1", "l_main", "l_2");
    pushLayerHistory("r1", "l_main", "l_2");
    assert.deepEqual(peekLayerHistory("r1"), ["l_main"]);
  });

  it("isolates history by repo and caps stack at 32", () => {
    for (let i = 0; i < 40; i += 1) {
      pushLayerHistory("r1", `l_${i}`, `l_${i + 1}`);
    }
    pushLayerHistory("r2", "a", "b");
    assert.equal(peekLayerHistory("r1").length, 32);
    assert.equal(peekLayerHistory("r1")[0], "l_8");
    assert.deepEqual(peekLayerHistory("r2"), ["a"]);
    clearLayerHistory("r1");
    assert.deepEqual(peekLayerHistory("r1"), []);
    assert.deepEqual(peekLayerHistory("r2"), ["a"]);
  });
});
