/**
 * 蓝图节点删除——**软删除**（RFC 0007 / 产品规则）。
 *
 * 规则（与早前的级联删除相反，用户明确要求）：
 * - **只删被点名的节点**，以及挂在它身上的边；
 * - **关联节点全部保留**：因引用丢失而无法工作的节点变灰表示"不通"，不再级联删除；
 * - 指向被删节点的字段引用**就地清空**（避免脏 key）；由画布/`blueprintLint` 判定其
 *   为未接通并灰显，用户重新接好即恢复。
 *
 * 这样"删除"不会连带清掉用户辛苦搭的其它节点，未接通状态也一目了然；后端校验把
 * 未接通类问题降级为软告警（不阻塞保存），所以删除后可以直接保存。
 *
 * **例外是"删除层"（D55）**：删除层 = **直接删除该层**（连同层内节点），语义类似删除蓝图，
 * **不是软删除**；禁止删除最后一层（至少保留一层）。见 `removeLayer`。
 *
 * 纯函数，便于脱离宿主验证（见 tools/blueprint-delete-check.mjs）。
 */

import type { BlueprintEdge, BlueprintGraph, BlueprintNode } from "@hamster-pouch/config";
import { effectiveLayers, nodeLayerKey } from "@hamster-pouch/config";

const REF_FIELDS = ["control", "class", "subclass", "object", "target", "mark_ref"] as const;

/** 清理节点上指向被删节点的引用字段（使用 delete 避免留下显式 undefined 键）。 */
function clearRefsTo(
  node: BlueprintNode,
  doomed: ReadonlySet<string>,
): { node: BlueprintNode; cleared: boolean } {
  const record = node as unknown as Record<string, unknown>;
  let nextRecord: Record<string, unknown> | null = null;
  let cleared = false;
  const ensureCopy = () => {
    if (!nextRecord) {
      nextRecord = { ...record };
    }
    return nextRecord;
  };
  for (const field of REF_FIELDS) {
    const val = record[field];
    if (typeof val === "string" && doomed.has(val)) {
      delete ensureCopy()[field];
      cleared = true;
    }
  }
  const visible = (node.default_visible ?? []).filter((k) => !doomed.has(k));
  if (visible.length !== (node.default_visible ?? []).length) {
    ensureCopy().default_visible = visible;
  }
  if (node.hide_direction?.startsWith("toward:")) {
    const target = node.hide_direction.slice("toward:".length);
    if (doomed.has(target)) {
      delete ensureCopy().hide_direction;
    }
  }
  return {
    node: (nextRecord ?? node) as unknown as BlueprintNode,
    cleared,
  };
}

export interface SoftRemoveResult {
  doc: BlueprintGraph;
  /** 实际被移除的节点 key（软删除下就是根节点自身，或其不存在时为空）。 */
  removed: string[];
  /** 因引用被清空而变成"未接通"的节点 key（画布灰显），仅供提示用。 */
  unlinked: string[];
}

/**
 * 软删除：移除 `rootKey` 节点与其关联边；其它节点保留，指向它的字段引用清空。
 * 节点不存在时原样返回。
 */
export function softRemove(doc: BlueprintGraph, rootKey: string): SoftRemoveResult {
  if (!doc.nodes.some((n) => n.key === rootKey)) {
    return { doc, removed: [], unlinked: [] };
  }
  const doomed = new Set([rootKey]);
  const cleared: string[] = [];
  const nodes: BlueprintNode[] = [];
  for (const node of doc.nodes) {
    if (node.key === rootKey) {
      continue;
    }
    const { node: next, cleared: wasCleared } = clearRefsTo(node, doomed);
    if (wasCleared) {
      cleared.push(node.key);
    }
    nodes.push(next);
  }

  return {
    doc: {
      ...doc,
      nodes,
      edges: doc.edges.filter((e) => e.from !== rootKey && e.to !== rootKey),
    },
    removed: [rootKey],
    unlinked: cleared,
  };
}

/** 一次划线的批量删除结果（节点 + 连线）。 */
export interface BladeRemoveResult {
  doc: BlueprintGraph;
  /** 实际被移除的节点 key（按去重后的命中顺序）。 */
  removed: string[];
  /** 因引用被清空而变成"未接通"的节点 key（画布灰显），仅供提示用。 */
  unlinked: string[];
}

export interface RemoveEdgesResult {
  doc: BlueprintGraph;
  removed: BlueprintEdge[];
  unlinked: string[];
}

/**
 * 删边并同步清理子节点上对应的引用字段（与 `applyConnect` 对称）。
 * 只有当剩余边中不再有同类指向该父节点的边时才清除，避免误删。
 */
export function removeEdges(
  doc: BlueprintGraph,
  edgeIndexes: number[],
): RemoveEdgesResult {
  const drop = new Set(edgeIndexes.filter((i) => i >= 0 && i < doc.edges.length));
  if (drop.size === 0) {
    return { doc, removed: [], unlinked: [] };
  }
  const removed: BlueprintEdge[] = [];
  const remaining: BlueprintEdge[] = [];
  doc.edges.forEach((e, i) => {
    if (drop.has(i)) {
      removed.push(e);
    } else {
      remaining.push(e);
    }
  });

  const unlinkedSet = new Set<string>();
  const patches = new Map<string, Set<string>>();
  const markClear = (childKey: string, field: string) => {
    if (!patches.has(childKey)) {
      patches.set(childKey, new Set());
    }
    patches.get(childKey)!.add(field);
    unlinkedSet.add(childKey);
  };

  const hasRemaining = (from: string, to: string, kind?: BlueprintEdge["kind"]) =>
    remaining.some((e) => e.from === from && e.to === to && (!kind || e.kind === kind));

  for (const edge of removed) {
    const child = doc.nodes.find((n) => n.key === edge.to);
    if (!child) {
      continue;
    }
    if (child.type === "class" && child.control === edge.from && !hasRemaining(edge.from, child.key)) {
      markClear(child.key, "control");
    } else if (child.type === "subclass" && child.subclass === edge.from && !hasRemaining(edge.from, child.key)) {
      markClear(child.key, "subclass");
    } else if (child.type === "mark" && child.object === edge.from && !hasRemaining(edge.from, child.key)) {
      markClear(child.key, "object");
    } else if (child.type === "object") {
      if (child.class === edge.from && !hasRemaining(edge.from, child.key)) {
        markClear(child.key, "class");
      }
      if (child.subclass === edge.from && !hasRemaining(edge.from, child.key)) {
        markClear(child.key, "subclass");
      }
    } else if (
      child.type === "event" &&
      edge.kind === "on" &&
      child.target === edge.from &&
      !hasRemaining(edge.from, child.key, "on")
    ) {
      markClear(child.key, "target");
    }
  }

  const nodes =
    patches.size === 0
      ? doc.nodes
      : doc.nodes.map((node) => {
          const fields = patches.get(node.key);
          if (!fields) {
            return node;
          }
          const copy = { ...(node as unknown as Record<string, unknown>) };
          for (const field of fields) {
            delete copy[field];
          }
          return copy as unknown as BlueprintNode;
        });

  return {
    doc: { ...doc, nodes, edges: remaining },
    removed,
    unlinked: [...unlinkedSet],
  };
}

/**
 * 一次划线（右键直线刀痕）删除**多处**：边按**整文档下标**、节点按 key，**原子应用一次**。
 *
 * 为什么必须是一次：画布早前对每个命中项各调一次 `removeEdgeAt` / `removeNode`，而两者都基于
 * **同一份调用前的 `doc`** 算出新文档 → 后一次把前一次覆盖掉，实际只删掉最后一项——用户看到的是
 * "划线只能删一个节点/一条连线"。这里改为：边一次过滤并清引用、节点在**演进后的文档**上逐个软删除。
 */
export function softRemoveMany(
  doc: BlueprintGraph,
  nodeKeys: string[],
  edgeIndexes: number[],
): BladeRemoveResult {
  let next = doc;
  const unlinked: string[] = [];
  if (edgeIndexes.length > 0) {
    const edgeOutcome = removeEdges(next, edgeIndexes);
    next = edgeOutcome.doc;
    unlinked.push(...edgeOutcome.unlinked);
  }
  // 节点：逐个软删除，保证"引用清理"与"关联边剔除"在后续节点上相互可见。
  const removed: string[] = [];
  const seen = new Set<string>();
  for (const key of nodeKeys) {
    if (seen.has(key)) {
      continue; // 划痕可能重复命中同一节点
    }
    seen.add(key);
    const r = softRemove(next, key);
    if (r.removed.length === 0) {
      continue; // 已被前面的删除连带移除
    }
    next = r.doc;
    removed.push(...r.removed);
    unlinked.push(...r.unlinked);
  }
  // 被清空引用的节点若随后也被删掉，就不该再报"未接通"。
  const removedSet = new Set(removed);
  return {
    doc: next,
    removed,
    unlinked: [...new Set(unlinked)].filter((k) => !removedSet.has(k)),
  };
}

export interface RemoveLayerResult {
  doc: BlueprintGraph;
  /** 实际删除的层 key（最后一层被拒绝时为空）。 */
  removed: string[];
  /** 拒绝原因（成功时 `null`）。 */
  rejected: "last-layer" | "missing-layer" | null;
}

/**
 * 删除层（D55）：**直接删除该层**（连同层内节点与相关边），不是软删除。
 *
 * - 禁止删除最后一层（至少保留一层）；
 * - 指向被删层内节点的字段引用**就地清空**（与软删除同口径，避免脏 key）；
 * - 指向被删层界面的 `navigate` 由引用清空降级为"未接通"（软告警，不阻塞保存）。
 */
export function removeLayer(doc: BlueprintGraph, layerKey: string): RemoveLayerResult {
  const layers = effectiveLayers(doc);
  if (!layers.some((l) => l.key === layerKey)) {
    return { doc, removed: [], rejected: "missing-layer" };
  }
  if (layers.length <= 1) {
    return { doc, removed: [], rejected: "last-layer" };
  }
  const doomed = new Set(
    doc.nodes.filter((n) => nodeLayerKey(doc, n) === layerKey).map((n) => n.key),
  );
  if (doomed.size === 0) {
    // 层内没有节点：只移除层声明本身。
    return {
      doc: { ...doc, layers: layers.filter((l) => l.key !== layerKey) },
      removed: [layerKey],
      rejected: null,
    };
  }

  const nodes: BlueprintNode[] = [];
  for (const node of doc.nodes) {
    if (doomed.has(node.key)) {
      continue;
    }
    const { node: next } = clearRefsTo(node, doomed);
    nodes.push(next);
  }

  return {
    doc: {
      ...doc,
      layers: layers.filter((l) => l.key !== layerKey),
      nodes,
      edges: doc.edges.filter((e) => !doomed.has(e.from) && !doomed.has(e.to)),
    },
    removed: [layerKey],
    rejected: null,
  };
}
