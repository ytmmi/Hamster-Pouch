/**
 * 「布局与蓝图同源」比对（D155）。
 *
 * 两侧的数据形状不同：
 *   - 布局：dockview 的 `layers_json`（每层一棵 split 树，叶片 `data.views` 列出面板 id）；
 *   - 蓝图：`BlueprintGraph`（每层一组节点，面板控件用 `panel_id` 指回面板 id）。
 *
 * 两者必须**逐层一一对应**：层集合相等；每层面板集合相等。任何一侧单改都会让全新安装
 * 出现「布局有面板、画布无节点」或反之——这正是 v7 时代 `DEFAULT_BLUEPRINT` 停在单层
 * 而演示布局已两层造成的缺陷。
 *
 * 纯函数，无 IO：调用方（package-build 一体校验、`check:blueprint-pair` 门禁）自己取数。
 */

/** 从 dockview split 树收集面板 id（叶片 `data.views`）。 */
export function collectViews(node, acc = []) {
  if (!node) return acc;
  if (node.type === "leaf") acc.push(...(node.data?.views ?? []));
  else for (const child of node.data ?? []) collectViews(child, acc);
  return acc;
}

/**
 * 比对布局 `layers_json` 与蓝图图文档，返回问题清单（空数组 = 同源）。
 *
 * @param {object} graph `BlueprintGraph`（`layers` + `nodes`）
 * @param {Record<string, { grid?: { root?: unknown } }>} preset `layers_json`（层 key → 层；`""` 为层无关快照）
 * @returns {string[]}
 */
export function compareBlueprintWithLayout(graph, preset) {
  const problems = [];
  const bpLayers = new Set((graph.layers ?? []).map((l) => l.key));
  const presetLayers = new Set(Object.keys(preset ?? {}).filter((k) => k !== ""));
  for (const key of bpLayers) {
    if (!presetLayers.has(key)) problems.push(`蓝图有层 ${key}，布局没有`);
  }
  for (const key of presetLayers) {
    if (!bpLayers.has(key)) problems.push(`布局有层 ${key}，内置默认蓝图没有`);
  }
  for (const layer of graph.layers ?? []) {
    const fromLayout = new Set(collectViews(preset?.[layer.key]?.grid?.root));
    const fromBlueprint = new Set(
      (graph.nodes ?? [])
        .filter((n) => n.layer === layer.key && n.type === "control" && n.panel_id)
        .map((n) => n.panel_id),
    );
    for (const panel of fromLayout) {
      if (!fromBlueprint.has(panel)) problems.push(`层 ${layer.key}：布局有面板 ${panel}，蓝图无节点`);
    }
    for (const panel of fromBlueprint) {
      if (!fromLayout.has(panel)) problems.push(`层 ${layer.key}：蓝图有面板 ${panel}，布局未挂载`);
    }
  }
  return problems;
}

/**
 * 布局 JSON 的**内部**自洽（D272 补，拦住的是 2026-12-10 真实发生的一处缺陷）。
 *
 * 比对的是「grid 里的 `views`」与「顶层 `panels` 登记」是否**互为全集**：
 *
 * - `views` 里出现、但 `panels` 没登记的面板 → dockview 拿到一个没有渲染参数的
 *   视图，表现为**该面板在界面上不出现**，而不会有任何报错；
 * - `panels` 里登记、但没有任何 `views` 引用 → 一个永不显示的幽灵条目；
 * - 同一个面板出现在两个叶片 → 两处同时渲染同一份内容。
 *
 * ## 为什么需要它
 *
 * 这三种形态**没有任何既有门禁会红**：
 * - `check:blueprint-pair` 比对的是"布局 vs 蓝图"的**面板集合**，只要集合相等就过——
 *   而 `views` 引用了未登记的面板时，集合仍然与蓝图一致；
 * - `check:layouts` 查的是**库里**的 `layout_presets`，不是代码常量 `layoutDefault.ts`；
 * - `tsc` 会报 `TS1117`（对象字面量重复键），但那只是"重复"这一种形态，而且
 *   **pre-commit 的 65 条 `check:*` 里没有 typecheck**。
 *
 * 真实成因：`layoutDefault.ts` 是一段**手写的 JSON 字面量**，加面板要同时动两处
 * （`views` 数组与 `panels` 登记），漏一处或改两遍都不会有任何门禁提示。
 *
 * 纯函数、无 IO：与 `compareBlueprintWithLayout` 同一条理由（调用方自己取数）。
 *
 * @param {Record<string, { grid?: { root?: unknown }, panels?: Record<string, unknown> }>} preset
 * @returns {string[]} 问题清单（空数组 = 自洽）
 */
export function validateLayoutSelfConsistency(preset) {
  const problems = [];
  for (const [layerKey, layer] of Object.entries(preset ?? {})) {
    const label = layerKey === "" ? "层 (层无关)" : `层 ${layerKey}`;
    const views = collectViews(layer?.grid?.root);
    const panels = Object.keys(layer?.panels ?? {});

    const seen = new Set();
    for (const view of views) {
      // ⚠️ 不能写 `!seen.add(view)`：`Set.prototype.add` 返回的是 **Set 本身**（恒为
      // 真值），不是"这次是否新增"的布尔——那样写这个判据永远不成立（变异实测抓到过：
      // 故意把一个视图复制两份，断言照样 green）。
      if (seen.has(view)) {
        problems.push(`${label}：面板 ${view} 出现在多个视图里（同一面板被渲染两次）`);
      }
      seen.add(view);
    }
    for (const view of seen) {
      if (!panels.includes(view)) {
        problems.push(`${label}：视图引用了未登记的面板 ${view}（panels 里没有它的渲染参数）`);
      }
    }
    for (const panel of panels) {
      if (!seen.has(panel)) {
        problems.push(`${label}：面板 ${panel} 已登记但没有任何视图引用（幽灵条目）`);
      }
    }
  }
  return problems;
}
