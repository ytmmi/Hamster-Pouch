/**
 * 程序档案面板的**两条互不相干的写路径** + tag 候选的纯计算。
 *
 * **零依赖**：不 import React、不 import Tauri、不 import 任何项目模块——门禁
 * （`tools/panels/program-profile.mjs`）可以直接 `import` 这个文件并**驱动**它。
 *
 * ## 为什么单独成文件
 *
 * 门禁要能**按行为**断言「tag 与标记是两块、互不写入对方的表」（裁决 2）。这条判据
 * 写在组件里门禁就够不着（组件要 React 宿主才能跑），因此两条写路径都放在这里，并且
 * **各自只接受自己那一个 API 引用**：
 *
 * - {@link writeProgramTag} 只拿到 `tagAdd` / `tagRemove`（写 `file_tags`）；
 * - {@link writeProgramMark} 只拿到 `fileSetMarks`（写 `file_marks`）。
 *
 * 于是「删一个 tag 会不会顺手改标记」「打一个标记会不会顺手写 tag 表」这两件事
 * **在类型上就答不出来**：门禁把三个间谍函数一起喂进去，断言每次只有该走的那一个被调用。
 *
 * 两条路径**放在同一个文件**也是刻意的：门禁要能把它们**并排**驱动，一处漂移立刻可见。
 *
 * ## 为什么不提供「新建 tag」
 *
 * tag 是**词库**里的条目，词库由「tag表」面板维护（建 / 改名 / 删除 / 拖层级都在那边）。
 * 本面板只做「给这个程序**选**已有的 tag」与「摘掉一个」——造词不是这里的职责。
 */

/**
 * 仓库 tag 树节点的形状（与 `shared/types/tag.ts` 的 `TagTreeNode` 同形）。
 *
 * 本地声明一份而不是 import：模块要保持**零依赖**，这样门禁才能直接 import 它
 * （结构相同 ⇒ 面板里 `TagTreeNode[]` 可直接传进来）。
 */
export interface ProgramTagTreeNode {
  id: string;
  name: string;
  color: string | null;
  count: number;
  /** 交叉 tag（多个层级上级）：在词库里会出现**多次**。 */
  is_cross: boolean;
  children: ProgramTagTreeNode[];
}

/** tag 候选的一行（扁平化后的 tag 名 + 它在词库里的层级深度）。 */
export interface ProgramTagOption {
  name: string;
  /** 词库里的层级深度（根 = 0）。 */
  depth: number;
}

/** tag 的两种写动作（加 / 去）。 */
export type ProgramTagAction = "add" | "remove";

/**
 * tag 写路径用到的 API。
 *
 * **只有 tag 表那两个**：标记的 `fileSetMarks` 不在这里出现——写路径之间不共享 API。
 */
export interface ProgramTagWriteApi {
  tagAdd(args: { repoId: string; fileIds: string[]; tagName: string }): Promise<void>;
  tagRemove(args: { repoId: string; fileIds: string[]; tagName: string }): Promise<void>;
}

/** 标记写路径用到的 API（**只有标记那一个**）。 */
export interface ProgramMarkWriteApi {
  fileSetMarks(args: {
    repoId: string;
    fileIds: string[];
    add?: string[];
    remove?: string[];
  }): Promise<number>;
}

/** 写操作的目标：某个仓库里的某个程序行（`files.id`）。 */
export interface ProgramWriteTarget {
  repoId: string;
  fileId: string;
}

/**
 * 扁平化仓库 tag 词库 → 候选列表。
 *
 * 两件事必须在这里做对：
 *
 * 1. **交叉 tag 只出现一次**：多父级 tag 在词库里会在**每个上级下各出现一次**
 *    （`tag.tree` 的 `is_cross`），直接摊平会出现重复行——同一个 tag 被列两遍。
 *    这里按**名字**去重，深度取**最浅**的那一次（离根最近 = 层级最浅）。
 * 2. **按名字排序**（码点序，不用 `localeCompare`）：菜单顺序稳定，且门禁断言不受
 *    运行机器的 locale 影响。
 */
export function flattenProgramTagTree(
  nodes: readonly ProgramTagTreeNode[],
): ProgramTagOption[] {
  const byName = new Map<string, ProgramTagOption>();
  const walk = (list: readonly ProgramTagTreeNode[], depth: number): void => {
    for (const node of list) {
      const seen = byName.get(node.name);
      if (seen === undefined || depth < seen.depth) {
        byName.set(node.name, { name: node.name, depth });
      }
      walk(node.children, depth + 1);
    }
  };
  walk(nodes, 0);
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * tag 候选 = 词库里**已有**的 tag − 这个程序**已经带**的 tag。
 *
 * 「已有」而不是「随便输入」：tag 是词库里的条目，造词是「tag表」面板的职责
 * （本面板**不**提供自由输入，避免同一件造词的事有两个入口）。
 */
export function programTagCandidates(
  tree: readonly ProgramTagTreeNode[],
  applied: readonly string[],
): ProgramTagOption[] {
  const appliedSet = new Set(applied);
  return flattenProgramTagTree(tree).filter((option) => !appliedSet.has(option.name));
}

/**
 * 给程序**加 / 去**一个 tag（`file_tags`）。
 *
 * **只碰 `tagAdd` / `tagRemove`**：标记的写入口（`fileSetMarks`）在本函数里根本不存在，
 * 因此"删 tag 顺手改标记"这件事**写不出来**（裁决 2 的"两块不混"）。
 */
export async function writeProgramTag(
  action: ProgramTagAction,
  api: ProgramTagWriteApi,
  target: ProgramWriteTarget,
  tagName: string,
): Promise<void> {
  const args = { repoId: target.repoId, fileIds: [target.fileId], tagName };
  if (action === "add") {
    await api.tagAdd(args);
    return;
  }
  await api.tagRemove(args);
}

/**
 * 给程序**打上 / 取消**一个标记（`file_marks`）。
 *
 * **只碰 `fileSetMarks`**：tag 的写入口（`tagAdd` / `tagRemove`）在本函数里根本不存在，
 * 因此"打标记顺手写 tag 表"这件事**写不出来**（裁决 2 的"两块不混"）。
 *
 * `on = true` 打上、`on = false` 取消——与 `file.setMarks` 的"加哪些 / 减哪些"口径一致
 * （两半互斥：一次只动一个方向）。
 */
export async function writeProgramMark(
  api: ProgramMarkWriteApi,
  target: ProgramWriteTarget,
  mark: string,
  on: boolean,
): Promise<number> {
  return api.fileSetMarks({
    repoId: target.repoId,
    fileIds: [target.fileId],
    add: on ? [mark] : undefined,
    remove: on ? undefined : [mark],
  });
}
