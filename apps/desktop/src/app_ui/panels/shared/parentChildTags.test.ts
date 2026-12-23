import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  formatParentChildGroup,
  parseParentChildInput,
  partitionFileTags,
} from "./parentChildTags.ts";

describe("parentChildTags", () => {
  it("parses full-width and ASCII colons with multiple space-separated children", () => {
    assert.deepEqual(parseParentChildInput("aa：bb cc"), {
      parent: "aa",
      children: ["bb", "cc"],
    });
    assert.deepEqual(parseParentChildInput("作者: 尾田荣一郎   集英社  尾田荣一郎"), {
      parent: "作者",
      children: ["尾田荣一郎", "集英社"],
    });
    assert.equal(parseParentChildInput("没有冒号"), null);
    assert.equal(parseParentChildInput("：只有子标签"), null);
    assert.equal(parseParentChildInput("只有父标签："), null);
  });

  it("partitions tags with A4 deduplication (grouped top, plain bottom)", () => {
    const result = partitionFileTags([
      { tagId: "1", name: "尾田荣一郎", parentNames: ["作者"], source: "user" },
      { tagId: "2", name: "助手A", parentNames: ["作者"], source: "user" },
      { tagId: "3", name: "热血", parentNames: [], source: "user" },
      { tagId: "4", name: "连载中", parentNames: ["连载状态"], source: "user" },
    ]);

    assert.equal(result.grouped.length, 2);
    assert.equal(formatParentChildGroup(result.grouped[0]), "作者：尾田荣一郎 助手A");
    assert.equal(formatParentChildGroup(result.grouped[1]), "连载状态：连载中");
    assert.deepEqual(
      result.plain.map((t) => t.name),
      ["热血"],
    );
  });
});
