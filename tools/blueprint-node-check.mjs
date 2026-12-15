/**
 * 蓝图新增节点"不跨链路挂钩"自检（开发期验证，不参与打包）。
 *
 * 针对两个真实故障：
 * ① "有时添加节点会自动被连上线"——根因是工厂在没有上级时会**默默复用**图里已有的对象/操作，
 *    于是新规则被接到一条既有规则上；
 * ② "点一个类型却连带冒出好几个节点"——根因是工厂为了给新节点补"最小合法链路"，顺手新建了
 *    面板/类目/对象/操作/状态（新增"状态"一次冒出 4 个辅助节点）。
 *
 * 现规则：新增节点**只追加自身**，且**绝不产生任何边**（2026-10-10 用户口径，D107——
 * 早前"选中上级即顺手连一条边"只覆盖部分类型：操作/条件/状态补 `on`/`fires`、容器类型补
 * `contains`，类目/对象却只写引用字段，同一次点击表现不一致）。只有**引用字段**仍从
 * 显式指定的上级（或同层内既有父节点）推导；缺引用就**留空**（画布灰显「未接通」），
 * 既不新建节点补链，也不挂到别的既有节点上。连线一律由使用者从端口拖出来。
 * 本脚本验证这些行为，并用 hp-core 真实校验器复核产出的文档（夹具见
 * crates/hp-repo/tests/blueprint_factory/）。
 *
 * 用法：pnpm check:blueprint-nodes
 */


import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  ROOT,
  factory,
  config,
  portsMod,
  rustErrorCount,
  rustErrorLines,
  rustWarnings,
  results,
  eqList,
  check,
  resetFixtureDir,
  written,
  writeFixture,
  defaults,
  hasEdge,
} from "./lib/blueprint-node-harness.mjs";
import { runRustBlueprintNodeChecks } from "./lib/blueprint-node-rust-checks.mjs";

resetFixtureDir();
// ---- 1. 在已有规则图上新增"状态"：只加这一个节点，不连带任何节点/边 ----
{
  const doc0 = defaults();
  const before = new Set(doc0.edges.map((e) => `${e.from}->${e.to}`));
  const { doc, node } = factory.appendNode(doc0, "action", { x: 0, y: 0 }, null);
  const added = doc.nodes.filter((n) => !doc0.nodes.some((d) => d.key === n.key));
  check(
    "新增状态：只追加自身（不连带新建 面板/类目/对象/操作；旧行为一次冒出 4 个节点）",
    added.length === 1 && added[0].key === node.key && node.type === "action",
    `新增节点=${added.map((n) => `${n.type}:${n.key}`).join(", ") || "无"}`,
  );
  check(
    "新增状态：不产生任何新边（没有上级就留空 = 未接通，不猜）",
    doc.edges.length === doc0.edges.length &&
      doc.edges.every((e) => before.has(`${e.from}->${e.to}`)),
    `新增边=${doc.edges
      .filter((e) => !before.has(`${e.from}->${e.to}`))
      .map((e) => `${e.from}->${e.to}`)
      .join(", ") || "无"}`,
  );
  check(
    "新增状态：target 不再自动指向某个面板（只由属性面板指定）",
    node.target === undefined,
    `target=${node.target ?? "(未设置)"}`,
  );
  writeFixture("append_action_not_attached", doc);
}

// ---- 2. 在已有规则图上新增"操作"：只加这一个节点，不连带状态 ----
{
  const doc0 = defaults();
  const { doc, node } = factory.appendNode(doc0, "event", { x: 0, y: 0 }, null);
  const added = doc.nodes.filter((n) => !doc0.nodes.some((d) => d.key === n.key));
  const onEdges = doc.edges.filter((e) => e.to === node.key && e.kind === "on");
  check(
    "新增操作：只追加自身（不连带新建 面板/类目/对象/状态；旧行为一次冒出 5 个节点）",
    added.length === 1 && added[0].key === node.key,
    `新增节点=${added.map((n) => `${n.type}:${n.key}`).join(", ") || "无"}`,
  );
  check(
    "新增操作：未选中对象时不产生 on 边（留空 = 未接通，不挂到既有对象上）",
    onEdges.length === 0,
    `on 入边=${onEdges.length}`,
  );
  writeFixture("append_event_not_attached", doc);
}

// ---- 3. 显式选中上级：**只借它命名与缺省取值**，引用字段仍然留空（D109）----
{
  const doc0 = defaults();
  const hint = factory.parentHintFor("class", "c_media", doc0);
  const { doc, node } = factory.appendNode(doc0, "class", { x: 0, y: 0 }, hint);
  check(
    "选中 c_media 后新增类目：key 按选中上级命名（c_media_image），但 control **留空**（未接通灰显）",
    // key 按选中上级命名；内置默认图里可能已有同名节点（D155 的 v8 里就有 `c_media_image`），
    // 去重后缀（`_2`）是既定行为，故只断言前缀。
    node.control === undefined && node.key.startsWith("c_media_image"),
    `key=${node.key} control=${node.control ?? "(留空)"}`,
  );
  // 缺省字段仍按**选中的面板**取（图书预览下默认 text，而不是 image）
  const bookPanel = doc0.nodes.find((n) => n.panel_id === "media");
  const mediaHint = factory.parentHintFor("class", bookPanel.key, doc0);
  const mediaClass = factory.appendNode(doc0, "class", { x: 0, y: 0 }, mediaHint).node;
  check(
    "选中 media 面板后新增类目：`media_type` 缺省仍按该面板取（image），与引用是否落定无关",
    mediaClass.media_type === "image",
    `media_type=${mediaClass.media_type}`,
  );
  writeFixture("append_class_unattached", doc);
}

// ---- 4. 未选中时新增"类目"：**不再同层兜底挂父级**（D109）----
// 早前"未选中就挂到第一个能承载的面板下"会让新节点悄悄挂上一条**画布上看不见**的绑定
// （字段有值 → 不灰显），与"没接线就该是灰色"的画布语言矛盾。现在一律留空。
{
  const doc0 = defaults();
  const hint = factory.parentHintFor("class", null, doc0);
  const { node } = factory.appendNode(doc0, "class", { x: 0, y: 0 }, hint);
  check(
    "未选中时新增类目：`parentHintFor` 返回 null、`control` 留空（不兜底挂到既有面板）",
    hint === null && node.control === undefined,
    `hint=${hint === null ? "null" : JSON.stringify(hint)} control=${node.control ?? "(留空)"}`,
  );
}

// ---- 5. 空图新增各类型仍合法（不依赖既有节点）----
// 首个新增的是**界面节点**（层的根 / 页面，D47）：`appendNode` 对 interface 走默认分支
// （只追加自身、不连线），因此后续布局块不会因缺界面上级而产生非法边。
{
  let doc = config.makeEmptyBlueprint();
  const keys = [];
  // 全部内置类型逐个新增（**12 种**——D102 加入 `subclass` / `mark` 之后，"每个类型只追加自身"
  // 这条口径要对**所有**类型成立，而不只是当时那 10 种）。
  const types = [
    "interface", "layout_block", "overlay", "control", "class", "subclass", "mark", "object", "group", "event", "condition", "action",
  ];
  for (const type of types) {
    const r = factory.appendNode(doc, type, { x: 40 + doc.nodes.length * 260, y: 40 }, null);
    doc = r.doc;
    keys.push(r.node.key);
  }
  writeFixture("empty_graph_added", doc);
  check(
    "空图逐个新增：key 唯一",
    new Set(doc.nodes.map((n) => n.key)).size === doc.nodes.length,
    keys.join(", "),
  );
  // 只追加自身：12 次新增 = 12 个节点（旧行为在 event/condition/action 上会各补一串辅助链）。
  check(
    "空图逐个新增：每个类型只追加一个节点（12 类 → 12 个节点）",
    doc.nodes.length === types.length,
    `节点数=${doc.nodes.length}：${doc.nodes.map((n) => `${n.type}:${n.key}`).join(", ")}`,
  );
  check(
    "空图新增界面节点 → key 为 ui_1（独立节点用类型前缀）",
    doc.nodes.some((n) => n.type === "interface" && n.key === "ui_1"),
    doc.nodes.map((n) => `${n.type}:${n.key}`).join(", "),
  );
  // D51：新增节点一律带层归属（空图按单层兜底推导 l_main）。
  check(
    "工厂新增节点都带 layer 归属（D51）",
    doc.nodes.every((n) => n.layer === "l_main"),
    doc.nodes.map((n) => `${n.key}:${n.layer ?? "(none)"}`).join(", "),
  );
  // D50：浮层节点默认 height=1（默认单层叠放），且**不再有浮动控件绑定**。
  const ov = doc.nodes.find((n) => n.type === "overlay");
  check(
    "浮层节点默认 height=1，且无已取消的 control_id 字段",
    ov?.height === 1 && ov?.control_id === undefined,
    `height=${ov?.height} control_id=${ov?.control_id ?? "(无，已取消)"}`,
  );
}

// ---- 5b. 分层（D51/D55/D60）：新增层自带界面根节点、层名唯一、禁止删最后一层 ----
{
  const layersMod = await import(
    pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/blueprintLayers.ts")).href
  );
  const deleteMod = await import(
    pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/blueprintDelete.ts")).href
  );
  let doc = defaults();
  // 基线层数**不写死**：内置默认图随演示布局增层（D155 起两层），断言只关心"多了一层"。
  const baseLayers = doc.layers.length;
  const added = layersMod.addLayer(doc);
  doc = added.doc;
  check(
    "新增层：自动带出该层界面根节点（每层至多一个界面，D51）",
    doc.layers.length === baseLayers + 1 &&
      doc.nodes.filter(
        (n) => n.type === "interface" && n.layer === added.layer.key,
      ).length === 1,
    `layers=${doc.layers.map((l) => l.key).join("|")} 新层界面=${layersMod.layerInterfaceKey(doc, added.layer.key) ?? "(none)"}`,
  );

  doc = layersMod.renameLayer(doc, added.layer.key, "主界面"); // 与已有层名重复 → 自动去重（D60）
  check(
    "层名蓝图内唯一：重名自动追加序号（D60）",
    new Set(doc.layers.map((l) => l.name)).size === doc.layers.length,
    doc.layers.map((l) => l.name).join(" | "),
  );

  const removed = deleteMod.removeLayer(doc, added.layer.key);
  check(
    "删除层：层与层内节点一并删除（D55，非软删除）",
    removed.rejected === null &&
      removed.doc.layers.length === baseLayers &&
      !removed.doc.nodes.some((n) => n.layer === added.layer.key),
    `layers=${removed.doc.layers.length} nodes=${removed.doc.nodes.length}`,
  );
  // 基线层数不写死（D155 起内置默认两层）：先逐层删到只剩一层，再断言拒绝。
  let lastDoc = removed.doc;
  while (lastDoc.layers.length > 1 && lastDoc.layers[1]) {
    lastDoc = deleteMod.removeLayer(lastDoc, lastDoc.layers[1].key).doc;
  }
  const rejected = deleteMod.removeLayer(lastDoc, lastDoc.layers[0].key);
  check(
    "删除层：禁止删除最后一层（D55）",
    rejected.rejected === "last-layer" && rejected.doc === lastDoc,
    `rejected=${rejected.rejected}`,
  );
}

// ---- 5c. 浮层容器（D50 修订 / D107）：新增只落节点本身，**不自动连线**（含容器归属） ----
//
// 用户口径（2026-10-10）：「修复部分节点添加时会自动连线」。早前"选中容器新增面板/标签组/
// 浮层"会顺手补一条 `contains` 边（"落进该容器"），而"选中对象新增操作"也会补 `on` 边——
// 同一次点击在不同类型上表现不一致，且新节点落在**视口中心**、那条自动边横穿画布指向
// 远处的节点。现在**一律不连线**：新增只写引用字段（画布上不可见的那层绑定），
// 连线一律由使用者从端口拖出来。
{
  let doc = defaults(); // 内置默认：单层 l_main + 界面节点 ui
  const ui = doc.nodes.find((n) => n.type === "interface");
  const edges0 = doc.edges.length;

  // 选中界面 → 新增浮层：只追加浮层节点，**不连** `界面 contains 浮层`
  const ov = factory.appendNode(doc, "overlay", { x: 40, y: -130 }, { key: ui.key, explicit: true }, "l_main");
  doc = ov.doc;
  check(
    "浮层：选中界面新增 → 只追加自身（**不自动连 contains**），且带层归属",
    doc.edges.length === edges0 &&
      ov.node.type === "overlay" &&
      ov.node.layer === "l_main",
    `新增边=${doc.edges.length - edges0} 节点=${ov.node.key} layer=${ov.node.layer}`,
  );

  // 选中浮层 → 新增面板控件：同样只追加自身（容器归属由使用者拖线）
  const edges1 = doc.edges.length;
  const ctl = factory.appendNode(doc, "control", { x: 40, y: 0 }, { key: ov.node.key, explicit: true }, "l_main");
  doc = ctl.doc;
  check(
    "浮层是容器（选中浮层新增面板控件）：只追加自身、不自动连线，层归属不变",
    doc.edges.length === edges1 &&
      ctl.node.layer === "l_main" &&
      doc.nodes.find((n) => n.key === ctl.node.key).type === "control",
    `新增边=${doc.edges.length - edges1} 节点=${ctl.node.key}`,
  );

  // 选中浮层 → 新增标签组：同样只追加自身，且默认互斥组
  const edges2 = doc.edges.length;
  const grp = factory.appendNode(doc, "group", { x: 300, y: 0 }, { key: ov.node.key, explicit: true }, "l_main");
  doc = grp.doc;
  check(
    "浮层是容器（选中浮层新增标签组）：只追加自身、不自动连线，且默认互斥组",
    doc.edges.length === edges2 &&
      doc.nodes.find((n) => n.key === grp.node.key).mode === "exclusive",
    `新增边=${doc.edges.length - edges2} 节点=${grp.node.key} mode=${doc.nodes.find((n) => n.key === grp.node.key).mode}`,
  );

  // 外观档位 + 相对定位：写进浮层节点（D50 修订 / D44 token 档位）；已取消浮动控件绑定。
  doc = {
    ...doc,
    nodes: doc.nodes.map((n) =>
      n.key === ov.node.key
        ? {
            ...n,
            visible: true,
            shadow: "lg",
            radius: "md",
            hide_label: true,
            anchor: "bottom_right",
            offset_x: -0.25,
            offset_y: 24,
          }
        : n,
    ),
  };
  writeFixture("overlay_container", doc);
  const saved = doc.nodes.find((n) => n.key === ov.node.key);
  check(
    "浮层外观与定位：档位取 token、锚点取九宫格、偏移为数值（无浮动控件绑定）",
    saved.shadow === "lg" &&
      saved.radius === "md" &&
      saved.hide_label === true &&
      saved.anchor === "bottom_right" &&
      saved.offset_x === -0.25 &&
      saved.offset_y === 24 &&
      saved.control_id === undefined,
    `shadow=${saved.shadow} radius=${saved.radius} hide_label=${saved.hide_label} anchor=${saved.anchor} offset=(${saved.offset_x}, ${saved.offset_y})`,
  );
}

// ---- 5d. 端口/连线规则一致性（回归：界面连不上布局块/浮层）----
// 真实缺陷：`portIdFor` 漏了 layout_block/overlay 的输入口 → 画布落点校验比对失败，
// 表现为"界面节点连不上布局块/浮层"。这里用**同一份**纯模块断言三者一致：
// `CONTAINMENT`（允许的父子关系）应能被 `kindForEdge` 推导为 contains，
// 并且父节点确有对应输出口、子节点确有对应输入口（落点校验用的 portIdFor）。
{
  const ports = await import(
    pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/blueprintPorts.ts")).href
  );
  const problems = [];
  for (const { parent, children } of ports.CONTAINMENT) {
    for (const child of children) {
      const kind = ports.kindForEdge(parent, "contains", child);
      if (kind !== "contains") {
        problems.push(`${parent} --contains--> ${child}：kindForEdge 返回 ${kind}`);
        continue;
      }
      const outPort = ports.portIdFor(parent, "out", "contains");
      const inPort = ports.portIdFor(child, "in", "contains");
      if (!outPort || !ports.nodeHasPort(parent, "out", outPort)) {
        problems.push(`${parent} 缺输出口（portIdFor=${outPort || "空"}）`);
      }
      if (!inPort || !ports.nodeHasPort(child, "in", inPort)) {
        problems.push(`${child} 缺输入口（portIdFor=${inPort || "空"}）—— 无法被 ${parent} 连入`);
      }
    }
  }
  check(
    "端口一致性：每种允许的 contains 关系都能在画布上连出来（含 界面→布局块/浮层、浮层→控件/标签组）",
    problems.length === 0,
    problems.join("；") || `${ports.CONTAINMENT.length} 组父子关系全部可连`,
  );

  // 反向：界面不得直接连面板控件/标签组（层级规则）
  check(
    "端口一致性：界面 → 面板控件/标签组 仍被判为非法边",
    ports.kindForEdge("interface", "contains", "control") === null &&
      ports.kindForEdge("interface", "contains", "group") === null,
    `control=${ports.kindForEdge("interface", "contains", "control")} group=${ports.kindForEdge("interface", "contains", "group")}`,
  );

  /*
   * **父子声明的双向对称性**（真实缺陷回归：面板连不上标记）。
   *
   * 根因：`mark` 声明了 `parents: ["control"]`，但 `control` 的 `children` 只有
   * `["class"]`——**漏了 `mark`**。而画布连线（`containmentAllows`）与 Rust 校验
   * （`can_contain`）都只读**父节点的 `children`**，不读子节点的 `parents`，
   * 于是「面板 → 标记」被判为非法边，线上根本连不出来。
   *
   * 上一条断言查不出它：那条遍历的是 `CONTAINMENT`（由父节点的 `children` 派生），
   * 而 `mark` 压根不在 `control.children` 里 → 这一对父子**从未被遍历到**，断言自然全绿。
   * 因此必须**独立**地拿两侧声明互相比对，而不是只看一侧派生出的表。
   */
  const asymmetric = [];
  for (const child of config.BLUEPRINT_NODE_TYPES) {
    const spec = config.nodeSpecOrNull(child);
    if (!spec) continue;
    for (const parent of spec.parents) {
      const parentSpec = config.nodeSpecOrNull(parent);
      if (!parentSpec) {
        asymmetric.push(`${child}.parents 含未注册类型 ${parent}`);
        continue;
      }
      if (!parentSpec.children.includes(child)) {
        asymmetric.push(
          `${child}.parents 含 ${parent}，但 ${parent}.children 不含 ${child}（该边连不出来）`,
        );
      }
    }
  }
  // 反向：父节点声明的每个子类型，也必须反过来声明该父（否则「能连」与「结构合法」不一致）。
  for (const parent of config.BLUEPRINT_NODE_TYPES) {
    const spec = config.nodeSpecOrNull(parent);
    if (!spec) continue;
    for (const child of spec.children) {
      const childSpec = config.nodeSpecOrNull(child);
      if (!childSpec) {
        asymmetric.push(`${parent}.children 含未注册类型 ${child}`);
        continue;
      }
      if (!childSpec.parents.includes(parent)) {
        asymmetric.push(
          `${parent}.children 含 ${child}，但 ${child}.parents 不含 ${parent}（引用方向不一致）`,
        );
      }
    }
  }
  check(
    "父子声明双向对称：children 与 parents 逐项互指（漏一侧会让该边静默连不出来）",
    asymmetric.length === 0,
    asymmetric.slice(0, 4).join("；") || "两侧声明逐项互指",
  );

  // 正向：**v3（task-4 §1 / task-5）起 `标记` 挂在对象下**（`class ⊃ object ⊃ mark`）——
  // 标记是对**单个对象**的细分，不再是类目下与子类并列的那条轴（D136 口径）。
  // 因此这里既要有"合法的三条"（面板→类目、类目→子类、**对象→标记**），也要有**反向断言**：
  // 两代旧边「面板 → 标记」（D136 之前）与「类目 → 标记」（D136 那一版）都必须**非法**
  // （`kindForEdge` 返回 `null`）——只断言合法的那三条，漏掉旧边就会被"两边都合法"
  // 悄悄放过，用户仍能把标记拖回旧的挂点上。
  check(
    "标记挂在对象下（v3）：control → class / class → subclass / object → mark 均合法，且 class → mark 已非法",
    ports.kindForEdge("control", "contains", "class") === "contains" &&
      ports.kindForEdge("class", "contains", "subclass") === "contains" &&
      ports.kindForEdge("object", "contains", "mark") === "contains" &&
      ports.kindForEdge("class", "contains", "mark") === null &&
      ports.kindForEdge("control", "contains", "mark") === null &&
      // 反向的旧方向也一并点名：D136 时代标记是对象的**父**（`mark ⊃ object`），v3 反过来。
      ports.kindForEdge("mark", "contains", "object") === null,
    `control→class=${ports.kindForEdge("control", "contains", "class")} class→subclass=${ports.kindForEdge("class", "contains", "subclass")} object→mark=${ports.kindForEdge("object", "contains", "mark")} class→mark=${ports.kindForEdge("class", "contains", "mark")} control→mark=${ports.kindForEdge("control", "contains", "mark")} mark→object=${ports.kindForEdge("mark", "contains", "object")}`,
  );

  /*
   * 端口推导一致性（真实缺陷回归）：画布渲染连线时按
   * `portMap.get(`${key}::${side}::${portIdFor(type, side, kind)}`)` 找端口坐标，
   * 而 DOM 标记用 `PORT_DEFS` 里的 id。因此 `portIdFor` 返回的 id **必须**是该类型声明过的端口；
   * 返回一个未声明的 id 会让查表落空、连线被静默丢弃（历史上输入侧被边类型名覆盖，
   * 导致"操作 → 状态"永远画不出线、也拖不上）。
   */
  const portDrift = [];
  for (const type of config.BLUEPRINT_NODE_TYPES) {
    for (const side of ["in", "out"]) {
      for (const kind of config.BLUEPRINT_EDGE_KINDS) {
        const id = ports.portIdFor(type, side, kind);
        if (id === "") continue; // 空串 = 该节点没有这个端口，调用方据此丢弃/拒绝
        if (!ports.nodeHasPort(type, side, id)) {
          portDrift.push(`${type}.${side}.${kind} → "${id}" 未在 PORT_DEFS 声明`);
        }
      }
    }
  }
  check(
    "端口推导一致性：portIdFor 只返回 PORT_DEFS 声明过的端口（否则连线被静默丢弃）",
    portDrift.length === 0,
    portDrift.slice(0, 4).join("；") || "全部匹配",
  );

  // 正向：每种允许的**规则边**两端都能推出口端口 id（否则画布上也连不出来）。
  const ruleEdgeProblems = [];
  for (const kind of ["memberOf", "on", "fires", "guards"]) {
    for (const fromType of config.BLUEPRINT_NODE_TYPES) {
      for (const toType of config.BLUEPRINT_NODE_TYPES) {
        const derived = ports.kindForEdge(fromType, kind === "on" ? "on" : kind, toType);
        if (derived !== kind) continue;
        const outId = ports.portIdFor(fromType, "out", kind);
        const inId = ports.portIdFor(toType, "in", kind);
        if (!outId || !ports.nodeHasPort(fromType, "out", outId)) {
          ruleEdgeProblems.push(`${kind}: ${fromType} 缺输出口（${outId || "空"}）`);
        }
        if (!inId || !ports.nodeHasPort(toType, "in", inId)) {
          ruleEdgeProblems.push(`${kind}: ${toType} 缺输入口（${inId || "空"}）`);
        }
      }
    }
  }
  check(
    "端口推导一致性：每种规则边两端都能在画布上连出来（on/fires/guards/memberOf）",
    ruleEdgeProblems.length === 0,
    [...new Set(ruleEdgeProblems)].slice(0, 4).join("；") || "全部可连",
  );
}

// ---- 5e. 浮层相对定位：九宫格锚点 + 双模式偏移（0–1 比例 / >1 像素）----
{
  const { resolveOverlayPosition, overlayOffsetToPx, overlayOffsetLabel, anchorAxis } = config;

  check(
    "偏移双模式：|v| ≤ 1 视为比例、|v| > 1 视为像素（可为负）",
    overlayOffsetToPx(0.25, 1000) === 250 &&
      overlayOffsetToPx(24, 1000) === 24 &&
      overlayOffsetToPx(-16, 1000) === -16 &&
      overlayOffsetToPx(-0.5, 800) === -400,
    `0.25→${overlayOffsetToPx(0.25, 1000)} 24→${overlayOffsetToPx(24, 1000)} -16→${overlayOffsetToPx(-16, 1000)} -0.5→${overlayOffsetToPx(-0.5, 800)}`,
  );
  check(
    "偏移展示：比例显示百分比、像素显示 px",
    overlayOffsetLabel(0.25) === "25%" &&
      overlayOffsetLabel(24) === "24px" &&
      overlayOffsetLabel(0) === "0" &&
      overlayOffsetLabel(undefined) === "0",
    `${overlayOffsetLabel(0.25)} / ${overlayOffsetLabel(24)} / ${overlayOffsetLabel(0)}`,
  );

  const area = { width: 1000, height: 800 };
  const size = { width: 200, height: 100 };
  const at = (anchor, offsetX = 0, offsetY = 0) =>
    resolveOverlayPosition({ anchor, offsetX, offsetY, area, size });

  check(
    "九宫格：左上/居中/右下的基准位置正确",
    JSON.stringify(at("top_left")) === JSON.stringify({ x: 0, y: 0 }) &&
      JSON.stringify(at("center")) === JSON.stringify({ x: 400, y: 350 }) &&
      JSON.stringify(at("bottom_right")) === JSON.stringify({ x: 800, y: 700 }),
    `左上=${JSON.stringify(at("top_left"))} 居中=${JSON.stringify(at("center"))} 右下=${JSON.stringify(at("bottom_right"))}`,
  );
  check(
    "九宫格：上中/左中/下中/右中 的边界对齐正确",
    JSON.stringify(at("top_center")) === JSON.stringify({ x: 400, y: 0 }) &&
      JSON.stringify(at("middle_left")) === JSON.stringify({ x: 0, y: 350 }) &&
      JSON.stringify(at("bottom_center")) === JSON.stringify({ x: 400, y: 700 }) &&
      JSON.stringify(at("middle_right")) === JSON.stringify({ x: 800, y: 350 }),
    `上中=${JSON.stringify(at("top_center"))} 左中=${JSON.stringify(at("middle_left"))} 下中=${JSON.stringify(at("bottom_center"))} 右中=${JSON.stringify(at("middle_right"))}`,
  );
  check(
    "偏移叠加：右下 + 像素(-24) + 比例(-0.25) → x=776, y=500",
    JSON.stringify(at("bottom_right", -24, -0.25)) === JSON.stringify({ x: 776, y: 500 }),
    JSON.stringify(at("bottom_right", -24, -0.25)),
  );
  check(
    "越界贴边收拢：比例越界后仍落在界面内容区内",
    JSON.stringify(at("top_left", -0.5, -0.5)) === JSON.stringify({ x: 0, y: 0 }) &&
      JSON.stringify(at("bottom_right", 0.5, 0.5)) === JSON.stringify({ x: 800, y: 700 }),
    `左上越界=${JSON.stringify(at("top_left", -0.5, -0.5))} 右下越界=${JSON.stringify(at("bottom_right", 0.5, 0.5))}`,
  );
  check(
    "缺省锚点 = 居中（未写 anchor 时按 center 处理）",
    config.DEFAULT_OVERLAY_ANCHOR === "center" &&
      JSON.stringify(
        resolveOverlayPosition({ area, size }),
      ) === JSON.stringify({ x: 400, y: 350 }) &&
      anchorAxis("center").horizontal === "middle" &&
      anchorAxis("bottom_right").vertical === "end",
    `默认=${config.DEFAULT_OVERLAY_ANCHOR}`,
  );

  // 尺寸：不写 = 默认最小尺寸；小于最小值按最小值夹紧；展示为 宽×高
  const min = config.OVERLAY_MIN_SIZE;
  check(
    "浮层尺寸：不写取默认最小尺寸、小于最小值夹紧、展示为 宽×高",
    JSON.stringify(config.resolveOverlaySize(undefined)) ===
      JSON.stringify({ width: min.width, height: min.height }) &&
      JSON.stringify(config.resolveOverlaySize({ width: 80, height: 40 })) ===
        JSON.stringify({ width: min.width, height: min.height }) &&
      JSON.stringify(config.resolveOverlaySize({ width: 420, height: 300 })) ===
        JSON.stringify({ width: 420, height: 300 }) &&
      config.overlaySizeLabel(undefined) === `${min.width}×${min.height}` &&
      config.overlaySizeLabel({ width: 420, height: 300 }) === "420×300",
    `默认最小=${min.width}×${min.height} 80×40→${JSON.stringify(config.resolveOverlaySize({ width: 80, height: 40 }))} 展示=${config.overlaySizeLabel({ width: 420, height: 300 })}`,
  );

  // 容器外观档位（D50）：声明即透传、未声明取缺省、未知值回落缺省。
  // 缺省刻意取 md（与宿主既有浮动窗口观感一致）→「未声明」与「声明成缺省」视觉等价。
  const appDeclared = config.resolveOverlayAppearance({
    shadow: "lg",
    radius: "sm",
    hide_label: true,
    height: 4,
  });
  const appDefault = config.resolveOverlayAppearance(undefined);
  const appBogus = config.resolveOverlayAppearance({
    shadow: "xl",
    radius: 7,
    hide_label: "yes",
    height: Number.NaN,
  });
  check(
    "浮层外观档位：声明即透传、未声明取缺省（md/md/不隐藏/1）、未知值回落缺省",
    JSON.stringify(appDeclared) ===
      JSON.stringify({ shadow: "lg", radius: "sm", hideLabel: true, height: 4 }) &&
      JSON.stringify(appDefault) ===
        JSON.stringify({
          shadow: config.DEFAULT_OVERLAY_SHADOW,
          radius: config.DEFAULT_OVERLAY_RADIUS,
          hideLabel: false,
          height: config.DEFAULT_OVERLAY_HEIGHT,
        }) &&
      appDefault.shadow === "md" &&
      appDefault.radius === "md" &&
      appDefault.height === 1 &&
      appBogus.shadow === "md" &&
      appBogus.radius === "md" &&
      appBogus.hideLabel === false &&
      appBogus.height === config.DEFAULT_OVERLAY_HEIGHT,
    `声明=${JSON.stringify(appDeclared)} 缺省=${JSON.stringify(appDefault)} 非法=${JSON.stringify(appBogus)}`,
  );
}

// ---- 6. 空图只加一个"状态"（最苛刻：无任何上级可复用）----
{
  const r = factory.appendNode(config.makeEmptyBlueprint(), "action", { x: 40, y: 40 }, null);
  writeFixture("empty_graph_action_only", r.doc);
}

// ---- 7. 默认蓝图上批量新增（回归：仍能保存）----
// 默认蓝图已含界面节点 `ui` 与显式层 l_main，新增布局块按"不跨链路挂钩"规则不会自动
// 连线（需要时由使用者在画布上拖线），且**每个类型只追加一个节点**（不再补最小链），
// 因此文档结构仍合法。
// **不含 `interface`**：一个层至多一个界面节点，新增界面走"新增层"（编辑器即如此）。
{
  const types = ["class", "object", "action", "condition", "event", "group", "control", "layout_block", "overlay"];
  let doc = defaults();
  const before = new Set(doc.nodes.map((n) => n.key));
  for (const type of types) {
    doc = factory.appendNode(doc, type, { x: 40 + doc.nodes.length * 260, y: 40 }, null).doc;
  }
  const fresh = doc.nodes.filter((n) => !before.has(n.key));
  check(
    "默认蓝图批量新增：每个类型只追加一个节点（9 类 → 9 个新节点，不连带链路）",
    fresh.length === types.length,
    `新增 ${fresh.length} 个：${fresh.map((n) => `${n.type}:${n.key}`).join(", ")}`,
  );
  check(
    "默认蓝图批量新增：新节点归属当前层 l_main（D51）",
    fresh.every((n) => n.layer === "l_main"),
    fresh.map((n) => `${n.key}:${n.layer ?? "(none)"}`).join(", "),
  );
  writeFixture("default_plus_new", doc);
}

// ---- 7b. **新增绝不自动连线**（2026-10-10 用户口径，D107）----
//
// 最强断言：12 种类型 × 默认蓝图里**每一个**已选中节点（含界面/布局块/浮层/标签组/
// 面板/类目/对象/操作/条件/状态…）逐个新增，**边集必须逐项不变**（既不能多、也不能少）。
// 这条覆盖了早前三种"自动连线"路径：`event` 补 `on`、`condition`/`action` 补 `fires`、
// 容器类型补 `contains`——回退任一条即红。
{
  const doc0 = defaults();
  const fingerprint = (d) => d.edges.map((e) => `${e.from}->${e.to}:${e.kind}`).join("|");
  const before = fingerprint(doc0);
  const offenders = [];
  for (const type of config.BLUEPRINT_BUILTIN_NODE_TYPES) {
    for (const selected of doc0.nodes.map((n) => n.key)) {
      const hint = factory.parentHintFor(type, selected, doc0, "l_main");
      const r = factory.appendNode(doc0, type, { x: 0, y: 0 }, hint, "l_main");
      if (fingerprint(r.doc) !== before) {
        offenders.push(`${type}（选中 ${selected}）`);
      }
    }
  }
  check(
    `新增绝不自动连线：${config.BLUEPRINT_BUILTIN_NODE_TYPES.length} 种类型 × ${doc0.nodes.length} 个已选中节点，边集全部逐项不变`,
    offenders.length === 0,
    offenders.slice(0, 3).join("；") ||
      `${config.BLUEPRINT_BUILTIN_NODE_TYPES.length} × ${doc0.nodes.length} 次新增未产生/删除任何边`,
  );

  // 显式指名两种"以前会连"的路径，读起来更直观（回退时一眼看出是哪条回来的）。
  const blk = doc0.nodes.find((n) => n.type === "layout_block");
  const ctl = factory.appendNode(doc0, "control", { x: 0, y: 0 }, { key: blk.key, explicit: true }, "l_main");
  check(
    "新增绝不自动连线（容器路径）：选中布局块新增面板 → 不产生 `布局块 contains 面板` 边",
    !hasEdge(ctl.doc, blk.key, ctl.node.key, "contains"),
    `${blk.key} --contains--> ${ctl.node.key} 未建立`,
  );
  const obj = doc0.nodes.find((n) => n.type === "object");
  const evt = factory.appendNode(doc0, "event", { x: 0, y: 0 }, { key: obj.key, explicit: true }, "l_main");
  check(
    "新增绝不自动连线（规则路径）：选中对象新增操作 → 不产生 `对象 --on--> 操作` 边",
    !hasEdge(evt.doc, obj.key, evt.node.key, "on"),
    `${obj.key} --on--> ${evt.node.key} 未建立`,
  );
}

console.log(`\n已写出 ${written.length} 个工厂夹具：${written.join(", ")}`);

// ---- 8. 新建蓝图的结构骨架（布局块 = 区域/栏）----
{
  const structure = await import(
    pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/blueprintStructure.ts"))
      .href
  );
  // 与默认「媒体-测试」布局同形的快照：左栏 3 个独立面板、中栏 1 个三标签组、
  // 右栏 2 个组（color 独立 + tags/metadata 同组）——共 **3 个布局块**（左/中/右）。
  const snapshot = {
    at: Date.now(),
    regions: [
      { panels: ["repo"], left: 0, right: 215, top: 0 },
      { panels: ["sources"], left: 0, right: 215, top: 215 },
      { panels: ["albums"], left: 0, right: 215, top: 430 },
      { panels: ["media", "viewer", "player"], left: 215, right: 1048, top: 0 },
      { panels: ["color"], left: 1048, right: 1280, top: 0 },
      { panels: ["tags", "metadata"], left: 1048, right: 1280, top: 165 },
    ],
  };
  const doc = structure.structureBlueprint(snapshot);
  writeFixture("structure_from_layout", doc);

  const blocks = doc.nodes.filter((n) => n.type === "layout_block").length;
  const groups = doc.nodes.filter((n) => n.type === "group").length;
  const controls = doc.nodes.filter((n) => n.type === "control").length;
  const typeOf = (key) => doc.nodes.find((n) => n.key === key)?.type;
  const blockToGroup = doc.edges.filter(
    (e) => typeOf(e.from) === "layout_block" && typeOf(e.to) === "group",
  ).length;
  const blockToControl = doc.edges.filter(
    (e) => typeOf(e.from) === "layout_block" && typeOf(e.to) === "control",
  ).length;
  const groupToControl = doc.edges.filter(
    (e) => typeOf(e.from) === "group" && typeOf(e.to) === "control",
  ).length;

  check(
    "结构骨架：默认布局聚成 **3 个布局块**（左/中/右），2 个标签组 + 9 个控件",
    blocks === 3 &&
      groups === 2 &&
      controls === 9 &&
      blockToGroup === 2 &&
      blockToControl === 4 &&
      groupToControl === 5,
    `blocks=${blocks} groups=${groups} controls=${controls} blk→grp=${blockToGroup} blk→ctl=${blockToControl} grp→ctl=${groupToControl}`,
  );
  check(
    "结构骨架：控件带 panel_id 与本地化标题键",
    doc.nodes
      .filter((n) => n.type === "control")
      .every((n) => Boolean(n.panel_id) && Boolean(n.title_key)),
  );
  // 左栏 3 个单面板组都应挂在同一个布局块下
  const leftBlock = doc.nodes.find((n) => n.key === "blk_1");
  const leftChildren = doc.edges.filter((e) => e.from === leftBlock?.key).length;
  check(
    "结构骨架：左栏 3 个独立面板同属一个布局块",
    leftChildren === 3,
    `blk_1 子节点数=${leftChildren}`,
  );

  // 无几何信息（旧宿主）时退化为每组一块，仍能生成
  const fallback = structure.structureBlueprint({
    at: Date.now(),
    regions: [{ panels: ["a"] }, { panels: ["b", "c"] }],
  });
  check(
    "结构骨架：无几何信息时退化为每组一块（不崩溃）",
    fallback.nodes.filter((n) => n.type === "layout_block").length === 2,
  );
  // D51：骨架自带**一个层**（层名即界面显示名），且每个节点都带 layer 归属。
  check(
    "结构骨架：自带单层「主界面」且节点全部带 layer（D51）",
    doc.layers?.length === 1 &&
      doc.layers[0].key === "l_main" &&
      doc.layers[0].name === "主界面" &&
      doc.nodes.every((n) => n.layer === "l_main"),
    `layers=${JSON.stringify(doc.layers)} 缺层节点=${doc.nodes.filter((n) => !n.layer).length}`,
  );
  check(
    "结构骨架：空快照 / null → 空图",
    structure.structureBlueprint({ at: Date.now(), regions: [] }).nodes.length === 0 &&
      structure.structureBlueprint(null).nodes.length === 0,
  );
}

// ---- 9. 布局结构快照（主窗口发布 → 任何窗口可读）----
{
  // 用内存 localStorage 替身验证"发布-读取"往返与订阅。
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  globalThis.CustomEvent = class {
    constructor(type, init) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  const listeners = new Map();
  globalThis.document = {
    addEventListener: (t, fn) => listeners.set(t, fn),
    removeEventListener: (t) => listeners.delete(t),
    dispatchEvent: (e) => {
      listeners.get(e.type)?.(e);
      return true;
    },
  };
  const structure = await import(
    pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/blueprintStructure.ts"))
      .href
  );

  const snap = {
    at: 123,
    regions: [
      { panels: ["media", "viewer"], left: 0, right: 100, top: 0 },
      { panels: ["repo"], left: 200, right: 300, top: 0 },
    ],
  };
  structure.publishStructure(snap);
  const read = structure.readStructure();
  check(
    "结构快照：发布后可被其它窗口读取",
    read?.regions?.length === 2 && read.regions[0].panels.join(",") === "media,viewer",
    JSON.stringify(read?.regions?.map((r) => r.panels) ?? null),
  );

  let seen = null;
  const unsubscribe = structure.subscribeStructure((s) => {
    seen = s;
  });
  structure.publishStructure({ at: 456, regions: [{ panels: ["tasks"] }] });
  unsubscribe();
  check(
    "结构快照：订阅能收到更新且可取消",
    seen?.regions?.[0]?.panels?.[0] === "tasks",
    JSON.stringify(seen?.regions?.map((r) => r.panels) ?? null),
  );
}

// ---- 10. 「一键整理」：起始节点位置不变、上下间距足够、节点不重叠 ----
//
// 用户反馈三条：①整理后**选中的节点位置会回到原点**（旧实现把根固定落在 ORIGIN）；
// ②整理后节点**拥挤、重叠**（旧行距 84 < 卡片高 110）；③间距只应在整理时放大。
{
  const arrange = await import(
    pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/blueprintArrange.ts")).href
  );
  const gaps = arrange.ARRANGE_GAPS;

  // 造一棵深 3 层、同层多节点的树，起始节点故意放在远离原点处。
  const rootPos = { x: 3000, y: 2200 };
  const doc = {
    // 夹具口径与 v3 文档一致（本块只验几何整理，版本号不参与断言，但写出的夹具必须是当前版本）。
    schema_version: 3,
    layers: [{ key: "l_main", name: "主界面" }],
    nodes: [
      { key: "n_root", type: "interface", layer: "l_main", position: rootPos },
      { key: "n_a", type: "layout_block", layer: "l_main", name: "A", position: { x: 0, y: 0 } },
      { key: "n_b", type: "layout_block", layer: "l_main", name: "B", position: { x: 0, y: 0 } },
      { key: "n_c", type: "layout_block", layer: "l_main", name: "C", position: { x: 0, y: 0 } },
      { key: "n_a1", type: "control", layer: "l_main", panel_id: "media", position: { x: 0, y: 0 } },
      { key: "n_a2", type: "control", layer: "l_main", panel_id: "viewer", position: { x: 0, y: 0 } },
      // 孤立节点：不参与整理，必须**保持原位**，且整理后的节点要避让它
      { key: "n_iso", type: "control", layer: "l_main", panel_id: "tags", position: { x: 3300, y: 2200 } },
    ],
    edges: [
      { from: "n_root", to: "n_a", kind: "contains", order: 1 },
      { from: "n_root", to: "n_b", kind: "contains", order: 2 },
      { from: "n_root", to: "n_c", kind: "contains", order: 3 },
      { from: "n_a", to: "n_a1", kind: "contains", order: 4 },
      { from: "n_a", to: "n_a2", kind: "contains", order: 5 },
    ],
  };
  const after = arrange.arrangeTree(doc, "n_root");
  const at = (d, key) => d.nodes.find((n) => n.key === key).position;

  check(
    "整理：起始节点位置不变（不再回到世界原点）",
    at(after, "n_root").x === rootPos.x && at(after, "n_root").y === rootPos.y,
    `root=${JSON.stringify(at(after, "n_root"))} 期望=${JSON.stringify(rootPos)}`,
  );

  // 同层相邻节点的 y 间距必须 ≥ 卡片高 + 余量（不拥挤）
  const sameLayer = ["n_a", "n_b", "n_c"].map((k) => at(after, k)).sort((p, q) => p.y - q.y);
  const minDy = Math.min(
    ...sameLayer.slice(1).map((p, i) => p.y - sameLayer[i].y),
  );
  check(
    "整理：同层节点上下间距 ≥ 卡片高 + 余量（不拥挤）",
    minDy >= gaps.card.h + gaps.margin,
    `最小间距=${minDy} 需要≥${gaps.card.h + gaps.margin}（V_GAP=${gaps.vertical}）`,
  );

  // 全图任意两节点不得重叠（按卡片尺寸判定）
  const all = after.nodes.map((n) => ({ key: n.key, ...n.position }));
  const overlaps = [];
  for (let i = 0; i < all.length; i += 1) {
    for (let j = i + 1; j < all.length; j += 1) {
      const a = all[i];
      const b = all[j];
      if (
        Math.abs(a.x - b.x) < gaps.card.w + gaps.margin &&
        Math.abs(a.y - b.y) < gaps.card.h + gaps.margin
      ) {
        overlaps.push(`${a.key}~${b.key}`);
      }
    }
  }
  check(
    "整理：全图节点互不重叠（含避让不参与整理的孤立节点）",
    overlaps.length === 0,
    overlaps.length ? `重叠=[${overlaps.join(", ")}]` : `${all.length} 个节点无重叠`,
  );

  check(
    "整理：不参与整理的孤立节点保持原位",
    at(after, "n_iso").x === 3300 && at(after, "n_iso").y === 2200,
    JSON.stringify(at(after, "n_iso")),
  );
  writeFixture("arranged_tree", after);
}

// ---- 11. 所有节点都可随意创建；**引用一律留空**（连线是唯一的接线动作，D109）----
//
// 用户口径（2026-10-10，**更正**）：「子类节点可以随意创建，所有节点都可以随意创建，
// 只规定连接方式和层级」。
//
// 因此：
// - **创建一律放行**——任何类型、任何时机都能落下来，**永不拒绝**；
// - **落下来就是未接通**：引用字段**全部留空**（画布灰显「未接通」），
//   由使用者在画布上拖一条线接上（`blueprintConnect.applyConnect` 落边 + 字段）；
// - **层级约束**体现在 `containmentAllows`（非法父连不上）与后端 `can_contain` 上，
//   **不是**创建许可。
//
// ⚠️ 本节此前断言过两代旧口径：①"无父即拒绝新增"（`rejected: "mount-required"`——
// 把"层级约束"误当成"创建许可"）；②"有可用父级就顺手挂上（只写引用字段）"——
// 后者会让新节点**画布上没线却不灰显**（用户 2026-10-10 反馈：
// "类目、子类、标记、对象没有灰显"），现已统一为**留空**（D109）。
{
  // ① 子类：本层有 text 类目 → **也留空**（不再自动挂）
  {
    const doc0 = defaults();
    const kText = factory.appendNode(
      doc0,
      "class",
      { x: 0, y: 0 },
      { key: "c_media", explicit: true },
      "l_main",
    );
    let doc = {
      ...kText.doc,
      nodes: kText.doc.nodes.map((n) =>
        n.key === kText.node.key ? { ...n, media_type: "text" } : n,
      ),
    };
    const r = factory.appendNode(doc, "subclass", { x: 100, y: 100 }, null, "l_main");
    check(
      "随意创建：子类即使有可用类目也**留空引用**（未接通灰显，等使用者拖线）",
      r.node.type === "subclass" &&
        r.node.subclass === undefined &&
        r.node.format === undefined,
      `subclass=${r.node.subclass ?? "(留空)"} format=${r.node.format ?? "(留空)"}`,
    );
    writeFixture("subclass_unattached", r.doc);
  }

  // ② 子类：本层**没有**类目 → **照常创建**，引用留空（未接通灰显）
  {
    const doc0 = config.makeEmptyBlueprint();
    const r = factory.appendNode(doc0, "subclass", { x: 0, y: 0 }, null, "l_main");
    check(
      "随意创建：层内无类目 → 子类**照常创建**（引用留空 = 未接通，不拒绝、不代建父级）",
      r.node.type === "subclass" &&
        r.node.subclass === undefined &&
        r.doc.nodes.length === doc0.nodes.length + 1 &&
        r.doc.edges.length === doc0.edges.length,
      `节点数 ${doc0.nodes.length} → ${r.doc.nodes.length}；subclass=${r.node.subclass ?? "(留空)"}；新增边=${r.doc.edges.length - doc0.edges.length}`,
    );
    writeFixture("subclass_without_class", r.doc);
  }

  // ③ 子类：只有 image 类目（无子类取值域）→ 照常创建，`format` 留空
  {
    const doc0 = defaults();
    const kImg = factory.appendNode(
      doc0,
      "class",
      { x: 0, y: 0 },
      { key: "c_media", explicit: true },
      "l_main",
    );
    const r = factory.appendNode(kImg.doc, "subclass", { x: 0, y: 0 }, null, "l_main");
    check(
      "随意创建：image 类目下也能建子类（format 留空 = 未接通软告警，不阻塞保存）",
      r.node.type === "subclass" && r.node.format === undefined,
      `format=${r.node.format ?? "(留空)"} media_type=${kImg.node.media_type}`,
    );
  }

  // ④ 标记：本层有面板 → **也留空**（不再自动挂）
  {
    const doc0 = defaults();
    const r = factory.appendNode(doc0, "mark", { x: 100, y: 100 }, null, "l_main");
    check(
      "随意创建：标记即使有可用面板也**留空引用**（未接通灰显），默认 `mark` 取清单首项",
      r.node.type === "mark" &&
        r.node.control === undefined &&
        r.node.mark === config.BLUEPRINT_BUILTIN_MARKS[0],
      `control=${r.node.control ?? "(留空)"} mark=${r.node.mark}`,
    );
    writeFixture("mark_unattached", r.doc);
  }

  // ⑤ 标记：层内没有面板 → 照常创建，引用留空
  {
    const doc0 = config.makeEmptyBlueprint();
    const r = factory.appendNode(doc0, "mark", { x: 0, y: 0 }, null, "l_main");
    check(
      "随意创建：层内无面板 → 标记**照常创建**（引用留空 = 未接通）",
      r.node.type === "mark" &&
        r.node.control === undefined &&
        r.doc.nodes.length === doc0.nodes.length + 1,
      `control=${r.node.control ?? "(留空)"} 节点数=${r.doc.nodes.length}`,
    );
    writeFixture("mark_without_control", r.doc);
  }

  // ⑥ **所有 12 种类型**在**空图**上都能创建（"随意创建"的最强断言：一个不落）
  {
    const types = config.BLUEPRINT_BUILTIN_NODE_TYPES;
    const failed = [];
    for (const type of types) {
      // 每种类型都从空图起步（最苛刻：没有任何可复用的父级）
      const r = factory.appendNode(config.makeEmptyBlueprint(), type, { x: 0, y: 0 }, null, "l_main");
      if (!r.node || r.node.type !== type) failed.push(type);
    }
    check(
      `随意创建：空图上 ${types.length} 种类型**全部**可创建（无任何前置条件）`,
      failed.length === 0,
      failed.length ? `失败类型=[${failed.join(", ")}]` : `${types.length} 种全部可创建`,
    );
  }

  // ⑦ 层级约束**仍然生效**（只是体现在连线上，不在创建上）
  {
    const containment = await import(
      pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/blueprintPorts.ts")).href
    );
    check(
      "随意创建≠随意连线：子类挂在类目下、标记挂在**对象**下（层级约束仍在）",
      containment.kindForEdge("class", "contains", "subclass") === "contains" &&
        // v3：标记从"类目下"再下移到"**对象**下"（`class ⊃ object ⊃ mark`），
        // 合法挂点是 `object → mark`；`class → mark`（D136 那一版）已作废。
        containment.kindForEdge("object", "contains", "mark") === "contains" &&
        containment.kindForEdge("class", "contains", "mark") === null &&
        containment.kindForEdge("control", "contains", "subclass") === null &&
        // 反向：更早的 `control → mark` 必须已经**不再**合法（漏掉这条，旧层级会静默保留）。
        containment.kindForEdge("control", "contains", "mark") === null &&
        // 反向的旧方向：D136 时代对象挂在标记下，v3 反转。
        containment.kindForEdge("mark", "contains", "object") === null,
      `class→subclass=${containment.kindForEdge("class", "contains", "subclass")} object→mark=${containment.kindForEdge("object", "contains", "mark")} class→mark=${containment.kindForEdge("class", "contains", "mark")} control→subclass=${containment.kindForEdge("control", "contains", "subclass")} control→mark=${containment.kindForEdge("control", "contains", "mark")} mark→object=${containment.kindForEdge("mark", "contains", "object")}`,
    );
  }
}

// ---- 11b. 引用型四类：**新增即未接通（灰显）、连线即恢复**（D109，用户反馈的修复点）----
//
// 用户原话（2026-10-10）："类目、子类、标记、对象没有灰显，修复"。
// 根因：这四类靠**引用字段**表达从属，而工厂在"新增"时就把字段写好了（画布上却没有线），
// 于是"未接通"判据不成立 → 不灰显。修法：字段改由**连线**落定（`blueprintConnect`），
// 新增一律留空。这样"画布上没线 ⇔ 字段为空 ⇔ 运行期真的不生效 ⇔ 灰显"四者等价。
{
  const lint = await import(
    pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/shared/blueprintLint.ts")).href
  );
  const connect = await import(
    pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/blueprintConnect.ts")).href
  );

  let doc = defaults();
  const controlKey = "c_media";
  const k = factory.appendNode(
    doc,
    "class",
    { x: 0, y: 0 },
    factory.parentHintFor("class", controlKey, doc, "l_main"),
    "l_main",
  );
  doc = k.doc;
  // 把它改成 text 类目，好让"子类"这一路也走到"有可用类目"的情形（最苛刻：能被挂却不挂）
  doc = {
    ...doc,
    nodes: doc.nodes.map((n) => (n.key === k.node.key ? { ...n, media_type: "text" } : n)),
  };
  const s = factory.appendNode(
    doc,
    "subclass",
    { x: 0, y: 0 },
    factory.parentHintFor("subclass", k.node.key, doc, "l_main"),
    "l_main",
  );
  doc = s.doc;
  // v3：标记的合法上级是**对象**，所以先建对象（挂在类目下），再建标记并把对象 key 当 parentHint。
  const o = factory.appendNode(
    doc,
    "object",
    { x: 0, y: 0 },
    factory.parentHintFor("object", k.node.key, doc, "l_main"),
    "l_main",
  );
  doc = o.doc;
  const m = factory.appendNode(
    doc,
    "mark",
    { x: 0, y: 0 },
    // v3（task-4 §1）：标记的合法上级是**对象**，故 parentHint 传 object key。
    factory.parentHintFor("mark", o.node.key, doc, "l_main"),
    "l_main",
  );
  doc = m.doc;

  const added = [k.node, s.node, m.node, o.node];
  const unlinked = lint.analyzeUnlinked(doc);
  check(
    "四类新增即未接通：类目/子类/标记/对象 **全部灰显**（用户反馈的修复点）",
    added.every((n) => Boolean(unlinked[n.key])),
    added.map((n) => `${n.type}:${n.key}=${unlinked[n.key] ?? "（不灰显）"}`).join(", "),
  );
  check(
    "四类新增即未接通：原因码正确（类目 缺 control；子类/标记/对象 缺结构父字段）",
    unlinked[k.node.key] === "missing-control" &&
      // 子类缺 `subclass`、对象缺 class/subclass、**标记缺 `object`**（v3）——
      // 三者都复用同一个原因码 `missing-class`（结构父这一侧没接好，语义同一条）。
      unlinked[m.node.key] === "missing-class" &&
      unlinked[s.node.key] === "missing-class" &&
      unlinked[o.node.key] === "missing-class",
    `class=${unlinked[k.node.key]} subclass=${unlinked[s.node.key]} mark=${unlinked[m.node.key]} object=${unlinked[o.node.key]}`,
  );
  writeFixture("unattached_reference_types", doc);

  // 四条线接上：面板→类目、类目→子类、类目→对象、**对象→标记**
  // （v3：标记挂在**对象**下，既不再由面板直连，也不再与子类并列挂在类目下。）
  const wiring = [
    { from: controlKey, to: k.node.key, kind: "contains" },
    { from: k.node.key, to: s.node.key, kind: "contains" },
    { from: k.node.key, to: o.node.key, kind: "contains" },
    { from: o.node.key, to: m.node.key, kind: "contains" },
  ];
  let wired = doc;
  for (const edge of wiring) {
    wired = connect.applyConnect(wired, edge).doc;
  }
  const after = lint.analyzeUnlinked(wired);
  check(
    "连线即恢复：四条线接上后，这四类**都不再灰显**（字段由连线落定）",
    added.every((n) => !after[n.key]),
    `仍灰显=[${added.filter((n) => after[n.key]).map((n) => n.key).join(", ") || "无"}]`,
  );
  const byKey = new Map(wired.nodes.map((n) => [n.key, n]));
  check(
    "连线落字段：类目.control / 子类.subclass / 对象.class / 标记.object 都被写对（与父节点类型对齐）",
    byKey.get(k.node.key).control === controlKey &&
      byKey.get(s.node.key).subclass === k.node.key &&
      byKey.get(o.node.key).class === k.node.key &&
      // v3：标记的引用字段是 `object`（指向所属**对象**）；D136 那一版的 `class` 已作废。
      byKey.get(m.node.key).object === o.node.key,
    `class.control=${byKey.get(k.node.key).control} subclass.subclass=${byKey.get(s.node.key).subclass} object.class=${byKey.get(o.node.key).class} mark.object=${byKey.get(m.node.key).object}`,
  );
  // 旧的**反向**连线方向已作废：D136 时代是「对象挂到标记下、写 `mark_ref`」，
  // v3 方向反过来（`对象 → 标记` 写 `object`，上面刚落定）。这里对**未接线的原文档**
  // 走一次旧方向，断言它**不再**写任何字段——否则旧方向会静默留下一份 mark_ref，
  // 让"残留字段按未接通处理"的迁移口径被绕过。
  const objUnderMark = connect.applyConnect(doc, {
    from: m.node.key,
    to: o.node.key,
    kind: "contains",
  });
  check(
    "反向旧方向已作废：`标记 --contains--> 对象` 不再写 `mark_ref`（v3 改为 `对象 --contains--> 标记` 写 `object`）",
    Object.keys(objUnderMark.patch).length === 0 &&
      objUnderMark.doc.nodes.find((n) => n.key === o.node.key).mark_ref === undefined,
    `patch=${JSON.stringify(objUnderMark.patch)}`,
  );
  // 去重：同一条线再连一次不改文档（与画布"亮绿圈"的判据同源）
  const again = connect.applyConnect(wired, wiring[0]);
  check(
    "重复连线被去重（返回 edge=null 且文档对象未变）——与画布可连清单同判据",
    again.edge === null && again.doc === wired,
    `edge=${again.edge === null ? "null" : "重复"} docSame=${again.doc === wired}`,
  );
  // 两侧同口径：这四类在后端同样是"缺少必要引用"软告警（逐 key 对上）
  const rust = rustWarnings(doc);
  const mine = new Set(added.map((n) => n.key));
  // 基线（内置默认图本身）可能已有软告警——例如 v8 里那个孤立的浮层 `ov_1`。
  // 这里只要求**本次新增的**告警都指向这四类之一，否则断言会被基线噪声淹没。
  const baseWarnings = new Set(rustWarnings(defaults()) ?? []);
  const fresh = (rust ?? []).filter((w) => !baseWarnings.has(w));
  check(
    "四类未接通在后端同口径：每条（新增）软告警都指向这四个 key 之一，且四个 key 都被报到",
    rust !== null &&
      added.every((n) => rust.some((w) => w.includes(n.key))) &&
      fresh.every((w) => [...mine].some((key) => w.includes(key))),
    rust === null
      ? "Rust 输出解析失败"
      : `后端 ${rust.length} 条（基线 ${baseWarnings.size} 条）：${fresh.map((w) => w.slice(0, 24)).join(" / ")}`,
  );
}

// ---- 状态冲突规则的 TS/Rust 一致性（D66）----
//
// 前端 `findStateConflicts` 与后端 `blueprint_validate::find_state_conflicts` 必须同口径：
// 这里用同一份夹具分别判定，断言两者都报（冲突图）或都不报（干净图）。
{
  const withActions = (extraNodes, edges) =>
    JSON.parse(
      `{"schema_version":2,
        "layers":[{"key":"l_a","name":"主界面"}],
        "nodes":[
          {"key":"ui","type":"interface","layer":"l_a"},
          {"key":"blk","type":"layout_block","layer":"l_a","name":"栏"},
          {"key":"c_media","type":"control","panel_id":"media","layer":"l_a"},
          {"key":"c_viewer","type":"control","panel_id":"viewer","layer":"l_a"},
          {"key":"c_player","type":"control","panel_id":"player","layer":"l_a"},
          {"key":"g_v","type":"group","mode":"exclusive","layer":"l_a"},
          {"key":"k","type":"class","control":"c_media","media_type":"image","layer":"l_a"},
          {"key":"o","type":"object","class":"k","scope":"double_clicked","layer":"l_a"},
          {"key":"e1","type":"event","trigger":"double_click","layer":"l_a"},
          {"key":"e2","type":"event","trigger":"double_click","layer":"l_a"}
          ${extraNodes}
        ],
        "edges":[
          {"from":"ui","to":"blk","kind":"contains","order":1},
          {"from":"blk","to":"c_media","kind":"contains","order":2},
          {"from":"blk","to":"c_viewer","kind":"contains","order":3},
          {"from":"blk","to":"c_player","kind":"contains","order":4},
          {"from":"blk","to":"g_v","kind":"contains","order":5},
          {"from":"g_v","to":"c_viewer","kind":"contains","order":6},
          {"from":"g_v","to":"c_player","kind":"contains","order":7},
          {"from":"c_media","to":"k","kind":"contains","order":8},
          {"from":"k","to":"o","kind":"contains","order":9},
          {"from":"o","to":"e1","kind":"on","order":10},
          {"from":"o","to":"e2","kind":"on","order":11}
          ${edges}
        ]}`,
    );

  const conflictDoc = withActions(
    `,
          {"key":"a_show","type":"action","op":"show","target":"c_viewer","layer":"l_a"},
          {"key":"a_hide","type":"action","op":"hide","target":"c_viewer","layer":"l_a"}`,
    `,
          {"from":"e1","to":"a_show","kind":"fires","order":12},
          {"from":"e2","to":"a_hide","kind":"fires","order":13}`,
  );
  const cleanDoc = withActions(
    `,
          {"key":"a_show","type":"action","op":"show","target":"c_viewer","layer":"l_a"}`,
    `,
          {"from":"e1","to":"a_show","kind":"fires","order":12}`,
  );

  /** 用 Rust 校验器判定（stdin 喂 JSON，从输出里数硬错误条数）。
   *  注意：check-blueprint 在"有硬错误"时以退出码 1 结束，所以必须捕获异常后再解析输出。 */
  const rustErrorCountLocal = rustErrorCount;
  void rustErrorCountLocal;

  const tsConflict = config.findStateConflicts(conflictDoc).length > 0;
  check("TS：同对象同触发的 show/hide 被判为状态冲突", tsConflict);
  const tsClean = config.findStateConflicts(cleanDoc).length === 0;
  check("TS：单一动作不报状态冲突", tsClean);

  try {
    const rustConflict = rustErrorCount(conflictDoc) > 0;
    const rustClean = rustErrorCount(cleanDoc) === 0;
    check(
      "TS 与 Rust 的冲突判定一致（同夹具同结论）",
      tsConflict === rustConflict && tsClean === rustClean,
      `TS=${tsConflict}/${tsClean} Rust=${rustConflict}/${rustClean}`,
    );
  } catch (e) {
    check("TS 与 Rust 的冲突判定一致（同夹具同结论）", false, `cargo 执行失败：${e?.message ?? e}`);
  }
}

await runRustBlueprintNodeChecks();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
process.exit(failed.length === 0 ? 0 : 1);
