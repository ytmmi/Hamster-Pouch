/**
 * 蓝图连线落库（RFC 0007 决策 7 / D103 / D109）——**纯函数**：把一条边落进文档，
 * 并把**子节点的引用字段**一起写对。
 *
 * 为什么单独成文件：
 * - **原子性**（缺陷 0031 的教训）：画布早前"先 `onChange` 加边、再回调 `onConnect` 改引用"，
 *   两处各自从**同一份调用前的 `doc`** 派生新文档 → 后一次把刚加的边覆盖掉，表现为
 *   "连完线节点状态没刷新"。现在边与引用字段在**一份文档**上一次算完。
 * - **接线是唯一的引用落定时机**（D109）：新增节点不再自动挂父级（那会让画布上看不出
 *   绑定的节点"不灰显"），因此"拖一条线"必须同时把边与字段都落好——这条规则只此一处。
 * - 纯函数 → 可脱离宿主门禁（`pnpm check:blueprint-nodes`）：断言"连线后该节点不再未接通"
 *   这类**跨模块**结论（`applyConnect` × `blueprintLint.analyzeUnlinked`）。
 */

import type { BlueprintEdge, BlueprintGraph, BlueprintNode } from "@hamster-pouch/config";
import { defaultSubclassFormatFor } from "@hamster-pouch/config";

/** 一条待落的边（画布放开时给出）。 */
export interface ConnectInput {
  from: string;
  to: string;
  kind: BlueprintEdge["kind"];
}

/** 落库结果：是否真的落了（重复边 = `false`）、以及被写了哪些字段（可观察）。 */
export interface ConnectResult {
  doc: BlueprintGraph;
  /** 新落的边（`null` = 同 `(from,to,kind)` 已存在，未改动文档）。 */
  edge: BlueprintEdge | null;
  /** 本次写进子节点的字段（空对象 = 这条边不携带字段语义）。 */
  patch: Partial<BlueprintNode>;
}

/**
 * 一条边应当在**子节点**上写哪些字段。
 *
 * 判据是"父节点类型 + 子节点类型"（与节点标准第 2 节的字段定义表一一对应）：
 * | 边 | 子节点 | 字段 |
 * | --- | --- | --- |
 * | 面板 → 类目 | `class` | `control` |
 * | 类目 → 子类 | `subclass` | `subclass`（同名不同义：子类节点上指**所属类目**）+ 缺省 `format` |
 * | 类目 → 对象 | `object` | `class` |
 * | 子类 → 对象 | `object` | `subclass` |
 * | 对象 → 标记 | `mark` | `object`（v3：`class ⊃ object ⊃ mark`，标记是**单个对象**的细分） |
 * | 面板/类目/子类/标记/对象 → 操作 | `event` | `target`（兼容旧图；正常来源是 `on` 入边） |
 * | 面板/标签组 → 状态 | `action` | `target`（仅当它还没有目标时） |
 *
 * v3 相对 D136 的**删除项**（旧口径 `class ⊃ mark ⊃ object`）：不再有「类目 → 标记 ⇒
 * `patch.class`」（标记改挂对象）与「标记 → 对象 ⇒ `patch.mark_ref`」（方向反过来：
 * 标记挂在对象之下）。两条旧边在 v3 定义表下**本身已非法**——`class.children` 不含
 * `mark`、`object.children` 不含 `mark`，`blueprintPorts.containmentAllows` 会先拒绝，
 * 这里只是不再保留对应的落库分支。
 *
 * ⚠️ **`class` 字段的含义**：只有 `object` 节点上的 `class` 指"所属**类目**"；而
 * `class` 节点自己用另一个字段名 `control` 指"所属**面板**"。这与 `subclass` 字段的
 * "同名不同义"（子类节点上指类目、对象节点上指子类）**不同**，别把两类情况混为一谈。
 *
 * 已经写好同一个值时返回空补丁（**不产生无意义的新文档对象**）；字段为空时才写，
 * 不会清掉使用者在属性面板里填的其它轴字段（`object` 的类目/子类两条轴互斥由后端硬错误守住）。
 */
export function connectPatch(
  child: BlueprintNode,
  parent: BlueprintNode,
): Partial<BlueprintNode> {
  const patch: Partial<BlueprintNode> = {};
  if (child.type === "class" && parent.type === "control" && child.control !== parent.key) {
    patch.control = parent.key;
  } else if (child.type === "subclass" && parent.type === "class") {
    if (child.subclass !== parent.key) {
      patch.subclass = parent.key;
    }
    // 子类光有归属还不算接通（规范第 6 节第 8 条：**缺 `format` = 未接通**）——
    // 一条线应当把它接成"能用"的状态，因此这里补上**所属类目分域的第一项**
    // （与属性面板下拉的缺省、以及旧工厂的 `defaultSubclassFormatFor` 同一口径）；
    // 使用者可在属性面板改成别的细分。该类目没有分域（如 image）时不写，节点保持灰显。
    if (!child.format) {
      const format = defaultSubclassFormatFor(parent.media_type);
      if (format) {
        patch.format = format;
      }
    }
  } else if (child.type === "mark" && parent.type === "object") {
    // 标记从属**对象**（v3：`class ⊃ object ⊃ mark`，标记是对单个对象的细分）。
    // D136 的旧实现写的是 `patch.class = parent.key`（标记从属类目、与子类并列）；
    // 那条边现在**非法**（`class.children` 已不含 `mark`），因此这里只认对象父级。
    if (child.object !== parent.key) {
      patch.object = parent.key;
    }
    // **自愈**：旧文档里残留在标记上的 `class`（D136 的"所属类目"）与更早的 `control`
    // （D136 之前的"所属面板"）在接通对象时一并清掉，让"拖一条线接上即恢复彩色"与画布
    // 语言一致（否则线接好了、节点却仍灰着，因为 `blueprintLint` 把残留旧字段判成未接通）。
    // 写 `undefined` 而不是删键：画布对象的更新是对象展开，`undefined` 表示"该字段未设置"，
    // `parseNode` 同样按未设置处理。
    if (child.class !== undefined) {
      patch.class = undefined;
    }
    if (child.control !== undefined) {
      patch.control = undefined;
    }
  } else if (child.type === "object" && parent.type === "class" && child.class !== parent.key) {
    patch.class = parent.key;
  } else if (
    child.type === "object" &&
    parent.type === "subclass" &&
    child.subclass !== parent.key
  ) {
    patch.subclass = parent.key;
  } else if (
    child.type === "event" &&
    ["object", "class", "subclass", "mark", "control"].includes(parent.type) &&
    child.target !== parent.key
  ) {
    patch.target = parent.key;
  } else if (child.type === "action" && child.target === undefined) {
    // 状态的目标只由属性面板指定；连线只提供**缺省候选**（面板/标签组）。
    if (parent.type === "control" || parent.type === "group") {
      patch.target = parent.key;
    }
  }
  return patch;
}

/**
 * 把一条边落进文档：**边 + 子节点引用字段**一次算好（原子）。
 *
 * 重复边（同 `from`/`to`/`kind`）直接原样返回（`edge: null`）——与画布的落点判定
 * （`blueprintPorts.connectTargets` 的去重）同判据，因此"亮着绿圈"与"放开真能连上"
 * 不会互相矛盾。
 */
export function applyConnect(doc: BlueprintGraph, input: ConnectInput): ConnectResult {
  const child = doc.nodes.find((n) => n.key === input.to);
  const parent = doc.nodes.find((n) => n.key === input.from);
  if (!child || !parent) {
    return { doc, edge: null, patch: {} };
  }
  if (
    doc.edges.some(
      (e) => e.from === input.from && e.to === input.to && e.kind === input.kind,
    )
  ) {
    return { doc, edge: null, patch: {} };
  }
  const patch = connectPatch(child, parent);
  const order = Math.max(0, ...doc.edges.map((e) => e.order)) + 1;
  const edge: BlueprintEdge = {
    from: input.from,
    to: input.to,
    kind: input.kind,
    order,
  };
  return {
    doc: {
      ...doc,
      nodes: Object.keys(patch).length
        ? doc.nodes.map((n) => {
            if (n.key !== child.key) {
              return n;
            }
            const next = { ...n, ...patch } as unknown as Record<string, unknown>;
            for (const [k, v] of Object.entries(patch)) {
              if (v === undefined) {
                delete next[k];
              }
            }
            return next as unknown as BlueprintNode;
          })
        : doc.nodes,
      edges: [...doc.edges, edge],
    },
    edge,
    patch,
  };
}
