/**
 * 正文**块模型的文本遍历与阅读权重计算**（读 EPUB / Markdown 的块、拼出纯文本与等效字符权重）。
 *
 * ## 为什么单独立一个文件
 *
 * 这个遍历有**多个消费方**，而它们分属不同的组件：
 * - `BookReaderPanel`：新建高亮时取"当前页开头一小段"作为兜底原文；
 * - `ReaderStage`：判**正文语言档**（`cjk` / `latin` ⇒ 首行缩进 2em / 1em）；
 * - `BookBlocks`：在顶层块上挂载 `data-block-weight`，供阅读区按等效字数加权计算页内进度。
 *
 * 放在任何一个组件里都会引出**循环依赖**（`BookReaderPanel` 已经 import
 * `ReaderStage`），复制一份又必然漂移。因此抽到这个两边都能引的叶子里。
 *
 * **零依赖**（只依赖共享类型）：门禁可以直接 import 驱动它。
 */

import type { BookBlockItem, BookSpanItem } from "../../shared/types";

/** 单张图片折算的等效阅读字符数（与 Rust `hp_book::IMAGE_EQUIVALENT_CHARS` 严格一致）。 */
export const READER_IMAGE_EQUIVALENT_CHARS = 200;

/** 把一组块拼成纯文本（块之间用换行分隔）。 */
export function collectBlockText(blocks: BookBlockItem[]): string {
  const parts: string[] = [];
  const walk = (list: BookBlockItem[]): void => {
    for (const block of list) {
      if (block.text) parts.push(block.text);
      if (block.spans) for (const span of block.spans) parts.push(span.text);
      if (block.head) for (const cell of block.head) for (const span of cell) parts.push(span.text);
      if (block.rows) {
        for (const row of block.rows) {
          for (const cell of row.cells) for (const span of cell) parts.push(span.text);
        }
      }
      if (block.list_items) for (const item of block.list_items) walk(item.blocks);
      if (block.blocks) walk(block.blocks);
      if (block.definitions) {
        for (const definition of block.definitions) {
          for (const span of definition.term) parts.push(span.text);
          for (const group of definition.definitions) walk(group);
        }
      }
    }
  };
  walk(blocks);
  return parts.join("\n");
}

function spansCharLen(spans: readonly BookSpanItem[] | null | undefined): number {
  if (!spans) return 0;
  let total = 0;
  for (const span of spans) total += span.text.length;
  return total;
}

function spansImageCount(spans: readonly BookSpanItem[] | null | undefined): number {
  if (!spans) return 0;
  let total = 0;
  for (const span of spans) {
    if (span.image) total += 1;
  }
  return total;
}

/** 递归统计单个块包含的图片数（`figure` 与内部 `image` 不重复计数）。 */
export function blockImageCount(block: BookBlockItem): number {
  if (block.kind === "image") return 1;
  if (block.kind === "figure") {
    return block.figure ? Math.max(1, blockImageCount(block.figure)) : 1;
  }
  let count = 0;
  if (block.spans) count += spansImageCount(block.spans);
  if (block.head) for (const cell of block.head) count += spansImageCount(cell);
  if (block.rows) {
    for (const row of block.rows) {
      for (const cell of row.cells) count += spansImageCount(cell);
    }
  }
  if (block.list_items) {
    for (const item of block.list_items) {
      for (const child of item.blocks) count += blockImageCount(child);
    }
  }
  if (block.blocks) {
    for (const child of block.blocks) count += blockImageCount(child);
  }
  if (block.definitions) {
    for (const def of block.definitions) {
      count += spansImageCount(def.term);
      for (const group of def.definitions) {
        for (const child of group) count += blockImageCount(child);
      }
    }
  }
  return count;
}

function blockTextCharCount(block: BookBlockItem): number {
  let total = 0;
  if (block.text) total += block.text.length;
  if (block.spans) total += spansCharLen(block.spans);
  if (block.caption) total += spansCharLen(block.caption);
  if (block.head) for (const cell of block.head) total += spansCharLen(cell);
  if (block.rows) {
    for (const row of block.rows) {
      for (const cell of row.cells) total += spansCharLen(cell);
    }
  }
  if (block.list_items) {
    for (const item of block.list_items) {
      for (const child of item.blocks) total += blockTextCharCount(child);
    }
  }
  if (block.blocks) {
    for (const child of block.blocks) total += blockTextCharCount(child);
  }
  if (block.definitions) {
    for (const def of block.definitions) {
      total += spansCharLen(def.term);
      for (const group of def.definitions) {
        for (const child of group) total += blockTextCharCount(child);
      }
    }
  }
  return total;
}

/** 单个块的等效阅读字符权重（文本字符数 + 图片数 × 200，最小返回 1）。 */
export function blockReadingWeight(block: BookBlockItem): number {
  const chars = blockTextCharCount(block);
  const images = blockImageCount(block);
  return Math.max(1, chars + images * READER_IMAGE_EQUIVALENT_CHARS);
}
