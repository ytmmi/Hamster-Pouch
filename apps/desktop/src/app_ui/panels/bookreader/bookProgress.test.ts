import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BookBlockItem } from "../../shared/types";
import { blockImageCount, blockReadingWeight, READER_IMAGE_EQUIVALENT_CHARS } from "./bookText.ts";
import {
  buildWeightPrefixSums,
  cursorToWeightedPosition,
  readerChapterProgress,
  readerWeightedOffsetInPage,
  readerWeightedProgress,
  weightedFractionToCursor,
} from "./readerView.ts";

function makeBlock(partial: Partial<BookBlockItem> & { kind: string }): BookBlockItem {
  return {
    level: null,
    spans: null,
    path: null,
    lang: null,
    text: null,
    blocks: null,
    quote_kind: null,
    ordered: null,
    start: null,
    list_items: null,
    align: null,
    head: null,
    rows: null,
    label: null,
    definitions: null,
    figure: null,
    caption: null,
    full_page: null,
    ...partial,
  };
}

describe("bookProgress equivalent-char weighting", () => {
  it("converts image and figure blocks without double-counting", () => {
    const img = makeBlock({ kind: "image", path: "/a.png" });
    const fig = makeBlock({
      kind: "figure",
      figure: img,
      caption: [
        {
          text: "插图",
          styles: [],
          href: null,
          image: null,
          color: null,
          bg: null,
          size_em: null,
        },
      ],
    });
    assert.equal(READER_IMAGE_EQUIVALENT_CHARS, 200);
    assert.equal(blockImageCount(img), 1);
    assert.equal(blockImageCount(fig), 1);
    assert.equal(blockReadingWeight(img), 200);
    assert.equal(blockReadingWeight(fig), 202);
  });

  it("dramatically reduces image-heavy chapter share in overall progress", () => {
    // 10 张插画页（各 200 等效字）+ 8 章正文（各 15,000 字）
    const weights = [...Array(10).fill(200), ...Array(8).fill(15_000)];
    const prefix = buildWeightPrefixSums(weights);
    assert.ok(prefix);
    assert.equal(prefix[prefix.length - 1], 122_000);

    // 翻完前 10 张插画：旧口径 10/18 = 55.56%，新口径 2000/122000 ≈ 1.64%
    const afterIllus = readerWeightedProgress(10, weights.length, prefix);
    assert.ok(afterIllus !== null);
    assert.ok(Math.abs(afterIllus - 2000 / 122_000) < 1e-6);
    assert.ok(afterIllus < 0.02);

    // 逆映射：拖动到等效进度 50% 应当落在第 14 章附近，而不是第 9 张插画
    const cursorAtHalf = weightedFractionToCursor(0.5, prefix);
    assert.ok(cursorAtHalf > 13 && cursorAtHalf < 14.5);
    assert.ok(Math.abs(cursorToWeightedPosition(cursorAtHalf, prefix) - 61_000) < 1);
  });

  it("weights chapter progress when a chapter mixes illustrations and long text", () => {
    const weights = [200, 200, 10_000];
    const prefix = buildWeightPrefixSums(weights);
    const toc = [{ cursor: "0" }, { cursor: "3" }];
    // 看完前 2 张插画页（游标 2），旧口径 2/3 = 66.7%，新口径 400/10400 ≈ 3.85%
    const chProg = readerChapterProgress(toc, 2, 3, prefix);
    assert.ok(chProg);
    assert.ok(Math.abs(chProg.progress - 400 / 10_400) < 1e-6);

    // 不传 prefix 时保持原均匀口径
    const unweighted = readerChapterProgress(toc, 2, 3);
    assert.ok(unweighted);
    assert.ok(Math.abs(unweighted.progress - 2 / 3) < 1e-6);
  });

  it("weights in-page offset by top-level block equivalent chars", () => {
    // 一页内：上方 800px 大插画（权重 200）+ 下方 400px 文本（权重 1800）
    const blocks = [
      { weight: 200, start: 0, end: 800 },
      { weight: 1800, start: 800, end: 1200 },
    ];
    // 滚过整张 800px 插画到达文本起点：像素比例 66.7%，但等效字数进度仅 200/2000 = 10%
    assert.ok(Math.abs(readerWeightedOffsetInPage(blocks, 800, 0.66) - 0.1) < 1e-6);
    // 再读完一半文本（1000px）：(200 + 900) / 2000 = 55%
    assert.ok(Math.abs(readerWeightedOffsetInPage(blocks, 1000, 0.83) - 0.55) < 1e-6);
    // 少于 2 个块时回落 fallback
    assert.equal(readerWeightedOffsetInPage([blocks[0]], 400, 0.37), 0.37);
  });
});
