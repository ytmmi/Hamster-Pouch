import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { convertBookPages, convertZhText, isReaderZhConvert } from "./zhConvert.ts";

describe("zhConvert", () => {
  it("validates conversion modes", () => {
    assert.equal(isReaderZhConvert("none"), true);
    assert.equal(isReaderZhConvert("s2t"), true);
    assert.equal(isReaderZhConvert("t2s"), true);
    assert.equal(isReaderZhConvert("other"), false);
  });

  it("converts phrases and characters in both directions", () => {
    assert.equal(convertZhText("阅读器设置", "none"), "阅读器设置");
    assert.equal(convertZhText("阅读器设置", "s2t"), "閱讀器設定");
    assert.equal(convertZhText("閱讀器設定", "t2s"), "阅读器设置");
    assert.equal(convertZhText("软件网络文件", "s2t"), "軟體網路檔案");
  });

  it("returns same reference for mode none and converts pages immutably", () => {
    const pages = [
      {
        format: "text",
        encoding: "UTF-8",
        text: "书签与笔记",
        blocks: null,
        next_cursor: null,
        section: 0,
        section_count: null,
        title: "第一章",
        page_break_before: false,
        capped: false,
      },
    ];
    assert.equal(convertBookPages(pages, "none"), pages);
    const converted = convertBookPages(pages, "s2t");
    assert.equal(converted[0]?.text, "書籤與筆記");
    assert.equal(pages[0]?.text, "书签与笔记");
  });
});
