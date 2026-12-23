/**
 * 父子标签纯逻辑助手（`父：子1 子2` / A4 去重分区）。
 *
 * 零 React / Tauri 依赖，可直接被 `node --test` 驱动。
 */

export interface TagWithParentsLike {
  tagId: string;
  name: string;
  parentNames: string[];
  source: string;
}

export interface ParentChildTagGroup {
  parentName: string;
  children: TagWithParentsLike[];
}

export interface PartitionedFileTags {
  grouped: ParentChildTagGroup[];
  plain: TagWithParentsLike[];
}

export interface ParsedParentChildInput {
  parent: string;
  children: string[];
}

/**
 * 解析「父：子1 子2」或「父:子1 子2」输入。
 * 冒号同时接受全角 `：` 与半角 `:`；子标签按空白切分并去重。
 */
export function parseParentChildInput(raw: string): ParsedParentChildInput | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const colonIdx = (() => {
    const full = trimmed.indexOf("：");
    const ascii = trimmed.indexOf(":");
    if (full < 0) return ascii;
    if (ascii < 0) return full;
    return Math.min(full, ascii);
  })();
  if (colonIdx <= 0) return null;
  const parent = trimmed.slice(0, colonIdx).trim();
  const rest = trimmed.slice(colonIdx + 1).trim();
  if (!parent || !rest) return null;
  const seen = new Set<string>();
  const children: string[] = [];
  for (const part of rest.split(/\s+/)) {
    const item = part.trim();
    if (item && !seen.has(item)) {
      seen.add(item);
      children.push(item);
    }
  }
  return children.length > 0 ? { parent, children } : null;
}

/**
 * 按 A4 裁决对文件标签去重分区：
 * - 有 ≥1 个层级父标签的 tag 归入顶部 `grouped`（以 `父：子1 子2` 显示）；
 * - 无父标签的 tag 归入底部 `plain`。
 */
export function partitionFileTags(tags: readonly TagWithParentsLike[]): PartitionedFileTags {
  const groupMap = new Map<string, TagWithParentsLike[]>();
  const plain: TagWithParentsLike[] = [];

  for (const tag of tags) {
    if (tag.parentNames.length === 0) {
      plain.push(tag);
      continue;
    }
    for (const parent of tag.parentNames) {
      const key = parent.trim();
      if (!key) continue;
      const list = groupMap.get(key) ?? [];
      if (!list.some((item) => item.tagId === tag.tagId)) {
        list.push(tag);
      }
      groupMap.set(key, list);
    }
  }

  const grouped: ParentChildTagGroup[] = Array.from(groupMap.entries()).map(
    ([parentName, children]) => ({ parentName, children }),
  );
  return { grouped, plain };
}

/** 将单个分组格式化为「父：子1 子2」文本。 */
export function formatParentChildGroup(group: ParentChildTagGroup): string {
  return `${group.parentName}：${group.children.map((c) => c.name).join(" ")}`;
}

/** 漫画/图书作品档案默认父 tag 预设。 */
export const WORK_PARENT_TAG_PRESETS = ["作者", "出版社", "系列", "连载状态", "汉化组"] as const;

/** 程序档案默认父 tag 预设。 */
export const PROGRAM_PARENT_TAG_PRESETS = ["开发商", "出版社", "系列", "引擎"] as const;
