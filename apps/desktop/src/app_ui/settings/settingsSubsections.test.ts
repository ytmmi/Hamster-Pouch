import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SettingDecl } from "@hamster-pouch/config";
import {
  findAdvancedSectionKeyForDecl,
  groupSectionDecls,
} from "./settingsSubsections.ts";

function makeDecl(
  id: string,
  sectionKey?: string,
  advanced?: boolean,
): SettingDecl {
  return {
    id,
    category: "panel",
    owner: { kind: "panel", id: "player" },
    title_key: `player.settings.${id}`,
    kind: "switch",
    section_key: sectionKey,
    advanced,
  };
}

describe("settingsSubsections", () => {
  it("没有 section_key 时返回 null 保持扁平渲染", () => {
    const result = groupSectionDecls([makeDecl("a"), makeDecl("b")]);
    assert.equal(result, null);
  });

  it("按首次出现顺序聚合并拆分主项与高级项", () => {
    const result = groupSectionDecls([
      makeDecl("autoPause", "sec.general"),
      makeDecl("volume", "sec.general", true),
      makeDecl("eqEnabled", "sec.audio"),
      makeDecl("eqBand31", "sec.audio", true),
      makeDecl("aspectRatio", "sec.general"),
    ]);
    assert.ok(result);
    assert.equal(result.length, 2);
    assert.equal(result[0].sectionKey, "sec.general");
    assert.deepEqual(
      result[0].primary.map((d) => d.id),
      ["autoPause", "aspectRatio"],
    );
    assert.deepEqual(
      result[0].advanced.map((d) => d.id),
      ["volume"],
    );
    assert.equal(result[1].sectionKey, "sec.audio");
    assert.deepEqual(
      result[1].primary.map((d) => d.id),
      ["eqEnabled"],
    );
    assert.deepEqual(
      result[1].advanced.map((d) => d.id),
      ["eqBand31"],
    );
  });

  it("能定位高级设置项所属的子分节以便搜索自动展开", () => {
    const grouped = groupSectionDecls([
      makeDecl("autoPause", "sec.general"),
      makeDecl("eqBand31", "sec.audio", true),
    ]);
    const keyOf = (d: SettingDecl) => `panel.player.${d.id}`;
    assert.equal(
      findAdvancedSectionKeyForDecl(grouped, "panel.player.eqBand31", keyOf),
      "sec.audio",
    );
    assert.equal(
      findAdvancedSectionKeyForDecl(grouped, "panel.player.autoPause", keyOf),
      null,
    );
  });
});
