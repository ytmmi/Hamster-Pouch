/**
 * 布局 → 蓝图增量同步的纯数据结构辅助（无运行时依赖，供单测直接导入）。
 */

import type { BlueprintEdge, BlueprintGraph, BlueprintNode } from "@hamster-pouch/config";

/** 从 dockview 分组提取真实面板 ID（兼容数组与对象两种形态）。 */
export function panelIdsOfGroup(group: { panels?: unknown }): string[] {
  const panels = group.panels;
  if (Array.isArray(panels)) {
    return panels
      .map((panel) => {
        if (typeof panel === "string") return panel;
        if (panel && typeof panel === "object" && "id" in panel) {
          const id = (panel as { id?: unknown }).id;
          return typeof id === "string" ? id : "";
        }
        return "";
      })
      .filter((id) => id.length > 0);
  }
  if (panels && typeof panels === "object") {
    return Object.keys(panels);
  }
  return [];
}

export interface DiffLayoutOptions {
  layerKey?: string | null;
  titleKeyOf?: (panelId: string) => string | undefined;
}

/** 由 dockview 分组列表推导需要补进蓝图的控件/组节点与边。 */
export function diffGroupsIntoBlueprint(
  groups: ReadonlyArray<{ id: string | number; panels?: unknown }>,
  doc: BlueprintGraph,
  options: DiffLayoutOptions = {},
): BlueprintGraph {
  const existingKeys = new Set(doc.nodes.map((n) => n.key));
  const hasExplicitLayers = Array.isArray(doc.layers) && doc.layers.length > 0;
  // 文档已显式分层时，新节点必须带 layer（否则后端按硬错误拒绝）。
  const layer = hasExplicitLayers ? options.layerKey ?? doc.layers?.[0]?.key : undefined;
  const panelIdSet = new Set(
    doc.nodes
      .filter((n) => n.type === "control" && (layer === undefined || n.layer === layer))
      .map((n) => n.panel_id)
      .filter((v): v is string => !!v),
  );

  const nodes: BlueprintNode[] = [...doc.nodes];
  const edges: BlueprintEdge[] = [...doc.edges];

  /** 确保控件节点存在（同层 panel_id 维度去重）。 */
  const ensureControl = (panelId: string): string | null => {
    if (!panelId || panelIdSet.has(panelId)) {
      return null;
    }
    const base = `c_${panelId.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
    let key = base;
    let i = 1;
    while (existingKeys.has(key)) {
      i += 1;
      key = `${base}_${i}`;
    }
    const titleKey = options.titleKeyOf?.(panelId);
    const node: BlueprintNode = {
      key,
      type: "control",
      ...(layer ? { layer } : {}),
      panel_id: panelId,
      ...(titleKey ? { title_key: titleKey } : {}),
      position: { x: 60 + nodes.length * 20, y: 60 + nodes.length * 20 },
    };
    existingKeys.add(key);
    panelIdSet.add(panelId);
    nodes.push(node);
    return key;
  };

  for (const group of groups) {
    const panelIds = panelIdsOfGroup(group);
    if (panelIds.length === 0) {
      continue;
    }
    // 单面板组：只确保控件节点存在。
    if (panelIds.length === 1) {
      ensureControl(panelIds[0]);
      continue;
    }
    // 多面板组：确保标签组节点 + 成员 contains 边。
    const base = `g_layout_${String(group.id).replace(/[^a-zA-Z0-9_-]/g, "_")}`;
    let groupKey = base;
    let i = 1;
    while (existingKeys.has(groupKey)) {
      i += 1;
      groupKey = `${base}_${i}`;
    }
    const groupNode: BlueprintNode = {
      key: groupKey,
      type: "group",
      ...(layer ? { layer } : {}),
      mode: "independent",
      default_visible: [],
      position: { x: 60 + nodes.length * 20, y: 60 + nodes.length * 20 },
    };
    existingKeys.add(groupKey);
    nodes.push(groupNode);
    for (const panelId of panelIds) {
      const controlKey = ensureControl(panelId) ?? findControlKey(doc, panelId, layer);
      if (!controlKey) {
        continue;
      }
      // 结构：标签组包含面板控件（contains 组→控件，D59）。
      const exists = edges.some(
        (e) => e.from === groupKey && e.to === controlKey && e.kind === "contains",
      );
      if (!exists) {
        edges.push({
          from: groupKey,
          to: controlKey,
          kind: "contains",
          order: edges.length + 1,
        });
      }
    }
  }

  return { ...doc, nodes, edges };
}

/** 在图中按 panel_id 找控件节点 key（分层文档下限定到目标层）。 */
function findControlKey(doc: BlueprintGraph, panelId: string, layer?: string): string | null {
  const n = doc.nodes.find(
    (x) =>
      x.type === "control" &&
      x.panel_id === panelId &&
      (layer === undefined || x.layer === layer),
  );
  return n ? n.key : null;
}
