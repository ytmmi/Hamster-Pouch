import { readFileSync } from "node:fs";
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
  eqList,
  check,
  written,
  writeFixture,
  defaults,
  hasEdge,
  execFileSync,
  spawnSync,
} from "./blueprint-node-harness.mjs";

export async function runRustBlueprintNodeChecks() {
  // ---- 用 hp-core 真实校验器复核全部夹具 ----
  //
  // 注意：受限沙箱下 `execFileSync` 的管道式 stdio 会被拒绝（EPERM），但
  // `stdio: "inherit"` 可以正常创建子进程。因此这里先用捕获模式（能拿到输出），
  // 仅当遇到 EPERM 时**原地重试一次继承模式**，用退出码判定，避免把沙箱限制误报成校验失败。
  const CARGO_ARGS = [
    "test",
    "-p",
    "hp-repo",
    "--test",
    "m6_blueprint",
    "factory_built_docs_validate",
    "--",
    "--nocapture",
  ];
  function runCargoInherited() {
    const result = spawnSync("cargo", CARGO_ARGS, { cwd: ROOT, stdio: "inherit" });
    return { status: result.status, signal: result.signal, error: result.error };
  }
  try {
    let out = "";
    let inherited = null;
    try {
      out = execFileSync("cargo", CARGO_ARGS, {
        cwd: ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      if ((e?.code ?? null) === "EPERM" || (e?.status ?? null) === null) {
        inherited = runCargoInherited();
      } else {
        throw e;
      }
    }
    if (out) process.stdout.write(out);
    check(
      "工厂产出的文档全部通过 hp-core 真实校验",
      inherited ? inherited.status === 0 : true,
      inherited && inherited.status !== 0
        ? `cargo 退出码 ${inherited.status}`
        : "",
    );
  } catch (e) {
    // 关键：把真实原因打出来（退出码 / 信号 / 解析错误），否则只看到"见上方 cargo 输出"而无从排查。
    const status = e?.status ?? null;
    const signal = e?.signal ?? null;
    const code = e?.code ?? null;
    process.stderr.write(
      `[cargo] spawn/exec 失败: status=${status} signal=${signal} code=${code} message=${e?.message ?? e}\n`,
    );
    if (e.stdout) process.stdout.write(String(e.stdout));
    if (e.stderr) process.stderr.write(String(e.stderr));
    check(
      "工厂产出的文档全部通过 hp-core 真实校验",
      false,
      `cargo 未成功执行（status=${status} signal=${signal} code=${code}）`,
    );
  }
  
  // ---- RFC 0010：节点类型注册表（声明参数 / 命名空间 / 未知 type 分流）----
  //
  // 决策 5/6 的落地断言：注册表声明参数完整性、`ports`/`severity`/`evaluation_role` 的
  // **缺省推导与内置 12 种现有行为逐项相同**、命名空间规则、以及"未知 `type`"的两种分流
  // （不合命名规则 = 硬错误；命名合法但无注册项 = 未接通软告警且**允许保存**）。
  {
    const ports = config.BLUEPRINT_BUILTIN_NODE_TYPES.map((type) => ({
      type,
      derived: config.resolveNodePorts(config.blueprintNodeSpec(type)),
    }));
  
    // 1. 每个内置类型都能取出定义，且声明参数完整（type/label/role/providesName/fields/
    //    parents/children/events 必需；origin 由宿主填充）。
    const incomplete = [];
    for (const type of config.BLUEPRINT_BUILTIN_NODE_TYPES) {
      const spec = config.nodeSpecOrNull(type);
      if (
        !spec ||
        typeof spec.label !== "string" ||
        typeof spec.role !== "string" ||
        typeof spec.providesName !== "boolean" ||
        !Array.isArray(spec.fields) ||
        !Array.isArray(spec.parents) ||
        !Array.isArray(spec.children) ||
        !Array.isArray(spec.events) ||
        spec.origin?.kind !== "system"
      ) {
        incomplete.push(type);
      }
    }
    check(
      "RFC 0010：内置 12 种节点类型的声明参数完整（且 origin = system）",
      incomplete.length === 0,
      incomplete.join(", ") || `${config.BLUEPRINT_BUILTIN_NODE_TYPES.length} 种齐全`,
    );
  
    // 2. `ports` 未声明时**推导**的结果必须与画布端口表（PORT_DEFS）逐项相同 → 内置 12 种
    //    的行为与 RFC 0010 之前完全一致（零回归）；D102 追加的 `subclass` / `mark` 也走同一条推导。
    const deriveDrift = [];
    for (const { type, derived } of ports) {
      const declared = portsMod.PORT_DEFS[type] ?? [];
      const a = derived.map((p) => `${p.side}:${p.id}:${p.edge}`).join(",");
      const b = declared.map((p) => `${p.side}:${p.id}`).join(",");
      const aSlim = derived.map((p) => `${p.side}:${p.id}`).join(",");
      if (aSlim !== b) deriveDrift.push(`${type}: derive=[${aSlim}] portDefs=[${b}]`);
      // 声明的 `edge` 必须是既有 5 种边类型之一。
      for (const port of derived) {
        if (!config.BLUEPRINT_EDGE_KINDS.includes(port.edge)) {
          deriveDrift.push(`${type}.${port.id} 的 edge=${port.edge} 不在边类型取值域内`);
        }
      }
      void a;
    }
    check(
      "RFC 0010：`ports` 缺省推导结果与画布端口表逐项相同（内置 12 种零回归）",
      deriveDrift.length === 0,
      deriveDrift.slice(0, 4).join(" | ") || `${ports.length} 种类型的端口推导一致`,
    );
  
    // 2b. **数据驱动端口护栏**（v3 口径，判据形态见 `docs/spec/blueprint-node-standard.md` 第 443 行）：
    //     `on` 规则边的**每一个源**都必须真的带 `out:on` 口；而 `children === ["control"]` 的容器
    //     （`group` / `layout_block` / `overlay`）**不得**有 `out:on`。
    //     为什么要钉在端口表上：`packages/config` 的 `isRuleSource` 仍保留 `isObjectLike`（「无子级」）
    //     这条**间接**兜底判据，目前只是靠 `children.includes("mark")` 才没复发。将来 `object` 再加一个
    //     子级（或容器被误判成规则源）时，`on` 口会**静默消失**——这条断言让那一刻直接变红，
    //     而不是靠人记得回去读推导函数。
    const ruleOnSources = portsMod.RULE_EDGE_SOURCES.on;
    const missingOnPort = ruleOnSources.filter((type) => {
      const spec = config.nodeSpecOrNull(type);
      return !spec || !config.resolveNodePorts(spec).some((p) => p.side === "out" && p.id === "on");
    });
    // 反向：**每一个非规则源都必须没有** `out:on`（同样数据驱动，随定义表变化自动适配）。
    // 容器（`group` / `layout_block` / `overlay`）必须落在这组里：它们只表达结构，不该
    // 直接触发规则；`event` / `condition` / `action` 的触发口是 `fires` / `guards` / 无。
    const nonRuleSources = config.BLUEPRINT_BUILTIN_NODE_TYPES.filter(
      (type) => !ruleOnSources.includes(type),
    );
    const unexpectedOnPort = nonRuleSources.filter((type) => {
      const spec = config.nodeSpecOrNull(type);
      return !!spec && config.resolveNodePorts(spec).some((p) => p.side === "out" && p.id === "on");
    });
    check(
      `数据驱动：on 规则边的 ${ruleOnSources.length} 个源（${ruleOnSources.join("/")}）逐个都有 out:on 口`,
      ruleOnSources.join("/") === "control/class/subclass/mark/object" && missingOnPort.length === 0,
      missingOnPort.length
        ? `缺 on 口的源：${missingOnPort.join(",")}`
        : `${ruleOnSources.length} 个源齐全：${ruleOnSources.join("/")}`,
    );
    check(
      `反例：非规则源（${nonRuleSources.length} 种，含容器 group/layout_block/overlay）一律不得有 out:on 口`,
      nonRuleSources.length === 7 &&
        ["group", "layout_block", "overlay"].every((t) => nonRuleSources.includes(t)) &&
        unexpectedOnPort.length === 0,
      unexpectedOnPort.length
        ? `意外带 out:on 的非规则源：${unexpectedOnPort.join(",")}`
        : `非规则源均无 out:on（${nonRuleSources.join("/")}）`,
    );
  
    // 3. `severity` / `evaluation_role` 的缺省推导：字段问题 = hard、引用缺失 = soft（沿用
    //    节点标准第 6 节既有口径）；结构节点进结构树、规则三节点不进。
    const severityDrift = [];
    for (const type of config.BLUEPRINT_BUILTIN_NODE_TYPES) {
      const spec = config.blueprintNodeSpec(type);
      const severity = config.resolveNodeSeverity(spec);
      if (severity.fieldIssue !== "hard" || severity.missingRef !== "soft") {
        severityDrift.push(`${type}: ${JSON.stringify(severity)}`);
      }
      const role = config.resolveEvaluationRole(spec);
      const expected =
        type === "event"
          ? "trigger"
          : type === "condition"
            ? "condition"
            : type === "action"
              ? "action"
              : "structural";
      if (role !== expected) severityDrift.push(`${type}: evaluationRole=${role} 期望 ${expected}`);
    }
    check(
      "RFC 0010：`severity` / `evaluation_role` 缺省推导与现状逐项相同",
      severityDrift.length === 0,
      severityDrift.join(" | ") || `${config.BLUEPRINT_BUILTIN_NODE_TYPES.length} 种类型全部一致`,
    );
  
    // 4. 命名空间规则：插件注册项必须 `plugin.<plugin_id>.<local_id>`；
    //    宿主裸 type 与插件项**不可能**互相覆盖（形式保证，不做运行时消歧）。
    check(
      "RFC 0010：命名空间规则（插件项必须 plugin.<plugin_id>.<local_id>，裸 type 不可被覆盖）",
      config.isValidNodeTypeName("control") &&
        config.isValidNodeTypeName("plugin.dev.hamsterpouch.music.waveform") &&
        !config.isValidNodeTypeName("Magic Type") &&
        !config.isValidNodeTypeName("plugin.palette") &&
        !config.isPluginNodeType("control") &&
        config.isPluginNodeType("plugin.dev.hamsterpouch.music.waveform"),
    );
  
    // 5. 注册 → 可查 → 注销：插件节点类型走**动态注册路径**（注册表可扩展，且不可覆盖内置项）。
    const pluginType = "plugin.dev.hamsterpouch.music.waveform";
    config.registerBlueprintNodeTypes([{ type: pluginType, plugin_id: "dev.hamsterpouch.music" }]);
    config.registerBlueprintNodeSpecs([
      {
        type: pluginType,
        label: "music.waveform",
        labelKey: "music.waveform",
        role: "logic",
        evaluationRole: "condition",
        providesName: true,
        fields: [{ name: "name", type: "string" }],
        parents: [],
        children: [],
        events: [],
        origin: { kind: "plugin", plugin_id: "dev.hamsterpouch.music" },
      },
    ]);
    const registeredSpec = config.nodeSpecOrNull(pluginType);
    const registeredPorts = registeredSpec ? config.resolveNodePorts(registeredSpec) : [];
    check(
      "RFC 0010：插件节点类型登记后可按查表取到定义与推导端口（规则类位置）",
      config.isNodeTypeRegistered(pluginType) &&
        registeredSpec !== undefined &&
        registeredPorts.some((p) => p.side === "in" && p.id === "fires") &&
        registeredPorts.some((p) => p.side === "out" && p.id === "guards"),
      `ports=${JSON.stringify(registeredPorts)}`,
    );
    check(
      "RFC 0010：插件节点类型**不参与结构边**（开放点：未开放前只能落在规则类位置）",
      !config.isStructuralNode(pluginType) ||
        config.nodeSpecOrNull(pluginType).role !== "structural",
      "声明 role=logic；注册时声明非空 parents/children 会被宿主拒绝（见 hp-core 测试）",
    );
    config.unregisterBlueprintNodeTypes("dev.hamsterpouch.music");
    config.unregisterBlueprintNodeSpecs("dev.hamsterpouch.music");
    check(
      "RFC 0010：插件卸载后注册项消失（未接通），内置 12 种不受影响",
      !config.isNodeTypeRegistered(pluginType) &&
        config.BLUEPRINT_BUILTIN_NODE_TYPES.every((t) => config.isNodeTypeRegistered(t)),
    );
  
    // 6. **未知 `type` 分流**：不合命名规则 = 硬错误；命名合法但无注册项 = 未接通软告警 +
    //    **允许保存** + 节点与边**原样保留**。
    const illegalDoc = JSON.stringify({
      schema_version: 2,
      nodes: [{ key: "x", type: "Magic Type" }],
      edges: [],
    });
    check(
      "RFC 0010：`type` 不合命名规则 → 解析层拒绝（硬错误口径）",
      config.parseBlueprintDocument(illegalDoc) === null,
    );
    const unknownDoc = JSON.stringify({
      schema_version: 2,
      layers: [{ key: "l_a", name: "主界面" }],
      nodes: [
        { key: "ui", type: "interface", layer: "l_a" },
        { key: "blk", type: "layout_block", layer: "l_a", name: "栏" },
        { key: "c", type: "control", panel_id: "media", layer: "l_a" },
        { key: "k", type: "class", control: "c", media_type: "image", layer: "l_a" },
        { key: "x", type: "plugin.dev.gone.waveform", layer: "l_a" },
      ],
      edges: [
        { from: "ui", to: "blk", kind: "contains", order: 1 },
        { from: "blk", to: "c", kind: "contains", order: 2 },
        { from: "c", to: "k", kind: "contains", order: 3 },
        { from: "k", to: "x", kind: "on", order: 4 },
      ],
    });
    const unknownDocParsed = config.parseBlueprintDocument(unknownDoc);
    check(
      "RFC 0010：命名合法但无注册项 → 解析层接受、节点与边原样保留（允许保存）",
      unknownDocParsed !== null &&
        unknownDocParsed.nodes.length === 5 &&
        unknownDocParsed.edges.length === 4 &&
        unknownDocParsed.nodes.find((n) => n.key === "x").type === "plugin.dev.gone.waveform",
    );
    // Rust 侧同口径：同一份夹具必须能读进内存（未接通），且 hp-core 不报硬错误。
    const unknownParsed = config.parseBlueprintDocument(unknownDoc);
    const unknownRustErrors = rustErrorCount(unknownParsed ?? { schema_version: 2, nodes: [], edges: [] });
    check(
      "RFC 0010：同一份「缺失注册项」夹具在 hp-core 里也是 0 条硬错误（TS ↔ Rust 同口径）",
      unknownRustErrors === 0,
      `hp-core 硬错误 ${unknownRustErrors} 条`,
    );
  
    // 7. **`control.panel_id` ↔ 面板注册表 `blueprint_node` 双向一致**（面板标准第 5.2 节）。
    const panelCarrierDrift = [];
    for (const type of config.BLUEPRINT_BUILTIN_NODE_TYPES) {
      const spec = config.blueprintNodeSpec(type);
      const allowsPanelId = spec.fields.some((f) => f.name === "panel_id");
      const panelsOnThisType = config.BUILTIN_PANEL_SPECS.filter((p) => p.blueprintNode === type);
      if (panelsOnThisType.length > 0 && !allowsPanelId) {
        panelCarrierDrift.push(`${type} 承载 ${panelsOnThisType.length} 个面板但未声明 panel_id 字段`);
      }
      if (allowsPanelId && panelsOnThisType.length === 0) {
        panelCarrierDrift.push(`${type} 声明了 panel_id 但没有任何面板指向它`);
      }
    }
    check(
      "RFC 0010：control.panel_id ↔ 面板注册表 blueprint_node 双向一致",
      panelCarrierDrift.length === 0,
      panelCarrierDrift.join(" | ") ||
        `${config.BUILTIN_PANEL_SPECS.length} 个面板 → control；control 允许 panel_id`,
    );
  
    // 8. `has_class = false` 的面板下 `control → class` 被拒（硬错误，宿主内置面板）。
    //    这里用 hp-core 真实校验器复核同一份夹具（编辑器侧另有候选过滤）。
    const hasClassDoc = {
      schema_version: 2,
      layers: [{ key: "l_a", name: "主界面" }],
      nodes: [
        { key: "ui", type: "interface", layer: "l_a" },
        { key: "blk", type: "layout_block", layer: "l_a", name: "栏" },
        { key: "c", type: "control", panel_id: "viewer", layer: "l_a" },
        { key: "k", type: "class", control: "c", media_type: "image", layer: "l_a" },
      ],
      edges: [
        { from: "ui", to: "blk", kind: "contains", order: 1 },
        { from: "blk", to: "c", kind: "contains", order: 2 },
        { from: "c", to: "k", kind: "contains", order: 3 },
      ],
    };
    const hasClassErrors = rustErrorCount(hasClassDoc);
    check(
      "RFC 0010：内置面板 has_class=false 却挂类目 → hp-core 报硬错误",
      hasClassErrors > 0,
      `硬错误 ${hasClassErrors} 条`,
    );
  }
  
  // ---- 类目「类型」取值域与按面板分域（D135，2026-11-01）：TS ↔ Rust 逐项对账 ----
  //
  // 本轮扩的是**一份清单**（5 → 7）并新增**一个跨语言镜像点**（按面板收窄候选），因此要钉
  // 的是两件事，都是"两侧各写一份、漏/错一处就静默漂移"的那种：
  //
  // ① `BLUEPRINT_MEDIA_TYPES`（`packages/config/src/blueprintValues.ts`，7 项）↔ Rust
  //    `CLASS_MEDIA_TYPES`（`crates/hp-core/src/blueprint_types.rs`，`[&str; 7]`）**逐项相等
  //    且顺序一致**。数量对不上会被 `[&str; N]` 的 N 当场发现（编译期），但**顺序**对不上
  //    只会让两边的下拉顺序悄悄错开、谁都不报错——所以必须逐项比。
  //
  // ② TS `classMediaTypesForPanel` ↔ Rust `class_media_types_for_panel` **逐面板逐项相等**
  //    （media / bookpreview / albums / sources + 未注册）。这是 D135 新增的镜像点：前端拿它
  //    出属性面板候选，后端拿它判"类目类型是否越出该面板分域"（越域 = 硬错误）。两侧一旦
  //    漂移，用户会看到"下拉里只有 3 项"却被后端报越域，或者反过来"下拉里给了一个一保存就被拒的值"。
  {
    const typesSrc = readFileSync(join(ROOT, "crates/hp-core/src/blueprint_types.rs"), "utf8");
  
    /**
     * 从 Rust 源码按**顺序**取 `const NAME: [&str; N] = [ ... ];`（大写标识符按同名 `const` 解析成值）。
     *
     * 与 `tools/check-panels.mjs` 的同名函数**同一套套路**（各门禁自持一份，避免为一个小工具引入
     * 共享模块——同 `stripComments` 的既有约定）。先剥注释：数组里若写行内注释，注释里的英文
     * 单词会被当成标识符，解析出根本不存在的项。
     */
    const rustStrArrayOrdered = (src, name) => {
      const code = src
        .replace(/\/\*[\s\S]*?\*\//g, " ")
        .split("\n")
        .map((line) => line.replace(/\/\/.*$/, " "))
        .join("\n");
      const m = new RegExp(`const ${name}\\s*:[^=]*=\\s*\\[([\\s\\S]*?)\\]\\s*;`).exec(code);
      if (!m) return null;
      const tokens = [...m[1].matchAll(/"[a-z0-9]+"|[A-Z][A-Z0-9_]*/g)].map((x) => x[0]);
      const out = [];
      for (const token of tokens) {
        if (token.startsWith('"')) {
          out.push(token.slice(1, -1));
          continue;
        }
        // 清单里放的是**常量名**（`IMAGE_TYPE` …），值在同文件的 `const` 上。
        const resolved = new RegExp(`const ${token}\\s*:\\s*&str\\s*=\\s*"([a-z0-9]+)"`).exec(code);
        if (!resolved) return null;
        out.push(resolved[1]);
      }
      return out;
    };
  
    const rustMediaTypes = rustStrArrayOrdered(typesSrc, "CLASS_MEDIA_TYPES");
    const tsMediaTypes = [...config.BLUEPRINT_MEDIA_TYPES];
    check(
      "D136：类目类型取值域 TS `BLUEPRINT_MEDIA_TYPES` ↔ Rust `CLASS_MEDIA_TYPES` 逐项相等（14 项，含顺序）",
      rustMediaTypes !== null &&
        rustMediaTypes.length === 14 &&
        tsMediaTypes.length === 14 &&
        tsMediaTypes.every((v, i) => v === rustMediaTypes[i]),
      rustMediaTypes === null
        ? "Rust CLASS_MEDIA_TYPES 解析失败（常量名解析不出值）"
        : `TS=${tsMediaTypes.join(",")} Rust=${rustMediaTypes.join(",")}`,
    );
    // 取值域本身：**14 项、顺序固定**。D135 追加 `album`/`source`；D136 追加 `unlimited`（**顶端**，
    // 匹配一切、最粗一档）与 `empty`（**底端**，排除全部）；程序预览追加 `program`；
    // 漫画预览与作品档案追加 `folder` / `archive` / `button` / `tag`。
    check(
      "D136：类目类型取值域是 14 项且顺序固定（unlimited 在顶端、empty 在底端）",
      eqList(tsMediaTypes, [
        "unlimited",
        "image",
        "video",
        "audio",
        "text",
        "pdf",
        "album",
        "source",
        "program",
        "folder",
        "archive",
        "button",
        "tag",
        "empty",
      ]) && tsMediaTypes[0] === "unlimited" && tsMediaTypes.at(-1) === "empty",
      `实际 ${tsMediaTypes.join(",")}`,
    );
    // `unlimited` / `empty` **没有子类分域**：它们是"匹配一切 / 排除全部"两个极端的类目类型，
    // 说不上"收哪些格式"。其下建子类 = 硬错误（与 `image` 类目同口径）。
    check(
      "D136：`unlimited` / `empty` 都没有子类分域（其下建子类是硬错误，与 image 类目同口径）",
      config.subclassFormatsFor("unlimited").length === 0 &&
        config.subclassFormatsFor("empty").length === 0 &&
        config.subclassFormatsFor("text").length > 0 &&
        config.mediaTypeHasSubclass("unlimited") === false &&
        config.mediaTypeHasSubclass("empty") === false,
      `unlimited=${JSON.stringify(config.subclassFormatsFor("unlimited"))} empty=${JSON.stringify(config.subclassFormatsFor("empty"))} text=${JSON.stringify(config.subclassFormatsFor("text"))}`,
    );
  
    /**
     * 从 Rust 取 `fn class_media_types_for_panel(...) -> &'static [&'static str]` 的**每个面板分域**。
     *
     * 只按**源码形状**解析（match 臂 `"<panel>" => <数组或常量>`；`_ =>` 为兜底），不执行 Rust。
     * 解析不出任何一条即判失败并回报——"解析失败却静默算过"是最糟的一种绿。
     */
    const rustClassDomainForPanel = (src) => {
      const code = src
        .replace(/\/\*[\s\S]*?\*\//g, " ")
        .split("\n")
        .map((line) => line.replace(/\/\/.*$/, " "))
        .join("\n");
      const start = code.indexOf("fn class_media_types_for_panel");
      if (start < 0) return null;
      // 用花括号配平取函数体（函数里可能有 if/else 或 match 的嵌套块）。
      const open = code.indexOf("{", start);
      if (open < 0) return null;
      let depth = 0;
      let end = -1;
      for (let i = open; i < code.length; i += 1) {
        if (code[i] === "{") depth += 1;
        else if (code[i] === "}") {
          depth -= 1;
          if (depth === 0) {
            end = i;
            break;
          }
        }
      }
      if (end < 0) return null;
      const body = code.slice(open + 1, end);
      /** 把 `&["a", "b"]` 或常量名解析成取值数组。 */
      const resolveValues = (expr) => {
        const arr = /\[\s*((?:"[a-z0-9]+"\s*,?\s*)+)\]/.exec(expr);
        if (arr) return [...arr[1].matchAll(/"([a-z0-9]+)"/g)].map((m) => m[1]);
        const ident = /^(?:&)?\s*([A-Z][A-Z0-9_]*)\s*$/.exec(expr.trim());
        if (ident) {
          const constArr = rustStrArrayOrdered(code, ident[1]);
          if (constArr) return constArr;
          const single = new RegExp(`const ${ident[1]}\\s*:\\s*&\\[&'static str\\]\\s*=\\s*&\\[[^\\]]*\\]`)
            .exec(code);
          if (single) return [...single[0].matchAll(/"([a-z0-9]+)"/g)].map((m) => m[1]);
        }
        return null;
      };
      const domains = new Map();
      // 只扫 `"panel" => ...` 与 `_ => ...`（含 `x | y => ...` 的并集写法）。
      const armRe = /(\"[a-z0-9]+\"(?:\s*\|\s*\"[a-z0-9]+\")*|_)\s*=>\s*([^,;\n]*?(?:\[[^\]]*\]|[A-Z][A-Z0-9_]*))\s*(?:,|;|\n)/g;
      for (const m of body.matchAll(armRe)) {
        const values = resolveValues(m[2]);
        if (!values) continue;
        const patterns = m[1] === "_" ? ["_"] : [...m[1].matchAll(/"([a-z0-9]+)"/g)].map((x) => x[1]);
        for (const p of patterns) domains.set(p, values);
      }
      return domains.size === 0 ? null : domains;
    };
  
    const rustDomains = rustClassDomainForPanel(typesSrc);
    // D136：每个面板的候选 = **`unlimited` 顶端 + 原有项 + `empty` 底端**（所有面板都可选这两个极端）。
    const EXPECTED_DOMAINS = {
      media: ["unlimited", "image", "video", "audio", "empty"],
      bookpreview: ["unlimited", "text", "pdf", "empty"],
      albums: ["unlimited", "album", "empty"],
      sources: ["unlimited", "source", "empty"],
      programpreview: ["unlimited", "program", "empty"],
    };
    check(
      "D136：TS `classMediaTypesForPanel` ↔ Rust `class_media_types_for_panel` 逐面板逐项相等（含 unlimited/empty 首尾）",
      (() => {
        if (!rustDomains) {
          console.log("  Rust class_media_types_for_panel 解析失败（函数或 match 臂形状未预期）");
          return false;
        }
        const drift = [];
        for (const [panelId, expected] of Object.entries(EXPECTED_DOMAINS)) {
          const tsValues = [...config.classMediaTypesForPanel(panelId)];
          const rustValues = rustDomains.get(panelId);
          if (!rustValues) drift.push(`${panelId}: Rust 无该面板的 match 臂`);
          else if (!eqList(tsValues, rustValues)) {
            drift.push(`${panelId}: TS=[${tsValues.join(",")}] Rust=[${rustValues.join(",")}]`);
          }
          if (!eqList(tsValues, expected)) {
            drift.push(`${panelId}: TS 本身与约定不符 [${tsValues.join(",")}] ≠ [${expected.join(",")}]`);
          }
        }
        // 未注册 / 无参：两侧都必须给**全量 9 项**（插件面板宿主不设限）。
        const rustUnknown = rustDomains.get("_");
        const tsUnknown = [...config.classMediaTypesForPanel(undefined)];
        if (!rustUnknown) drift.push("Rust 缺 `_` 兜底臂（未注册面板会拿不到全量候选）");
        else if (!eqList(rustUnknown, tsMediaTypes)) {
          drift.push(`未注册: Rust=[${rustUnknown.join(",")}] ≠ 全量=[${tsMediaTypes.join(",")}]`);
        }
        if (!eqList(tsUnknown, tsMediaTypes)) {
          drift.push(`未注册: TS=[${tsUnknown.join(",")}] ≠ 全量=[${tsMediaTypes.join(",")}]`);
        }
        return drift.length === 0;
      })(),
      `Rust 分域: ${rustDomains ? [...rustDomains.entries()].map(([k, v]) => `${k}=[${v.join(",")}]`).join(" ") : "（解析失败）"}`,
    );
    // 越域是**硬错误**（类目有 `control` 且指向存在的面板时）：用真实校验器复核一份越域夹具。
    // `albums` 面板下挂一个 `image` 类目——`albums` 的分域是 `unlimited/album/empty`，
    // `image` **不在**其中，必须被拒绝保存。
    // 反向对照（同分域的合法取值）必须 0 条硬错误，否则这条断言就只是"凡类目都拒绝"。
    // D136 追加的两条对照：`unlimited` / `empty` **在任何有分域的面板下都合法**（它们首尾两端
    // 对每个面板都开放）——若这两条报错，说明分域表漏了首尾项。
    const crossDomainDoc = (mediaType) => ({
      schema_version: 2,
      layers: [{ key: "l_a", name: "主界面" }],
      nodes: [
        { key: "ui", type: "interface", layer: "l_a" },
        { key: "blk", type: "layout_block", layer: "l_a", name: "栏" },
        { key: "c", type: "control", panel_id: "albums", layer: "l_a" },
        { key: "k", type: "class", control: "c", media_type: mediaType, layer: "l_a" },
      ],
      edges: [
        { from: "ui", to: "blk", kind: "contains", order: 1 },
        { from: "blk", to: "c", kind: "contains", order: 2 },
        { from: "c", to: "k", kind: "contains", order: 3 },
      ],
    });
    const crossDomainErrors = rustErrorCount(crossDomainDoc("image"));
    const inDomainErrors = rustErrorCount(crossDomainDoc("album"));
    const unlimitedErrors = rustErrorCount(crossDomainDoc("unlimited"));
    const emptyErrors = rustErrorCount(crossDomainDoc("empty"));
    check(
      "D136：类目类型**越出面板分域** → hp-core 报硬错误（albums 下 image 类目被拒；album/unlimited/empty 放行）",
      crossDomainErrors > 0 && inDomainErrors === 0 && unlimitedErrors === 0 && emptyErrors === 0,
      `越域(image) ${crossDomainErrors} 条硬错误 / 同域(album) ${inDomainErrors} / unlimited ${unlimitedErrors} / empty ${emptyErrors}`,
    );
    // `control` 缺失（未接通）**不判分域**：取值仍在 9 项全量表内即可，不得因"还没接线"拒保存
    // （缺失是软告警，不是错误——D109 的既有口径）。这里用 `source` 类型的类目试 `albums` 的分域外
    // 取值，但故意不接 `control`。
    const unattachedCrossDomain = {
      schema_version: 2,
      layers: [{ key: "l_a", name: "主界面" }],
      nodes: [
        { key: "ui", type: "interface", layer: "l_a" },
        { key: "blk", type: "layout_block", layer: "l_a", name: "栏" },
        { key: "k", type: "class", media_type: "source", layer: "l_a" },
      ],
      edges: [
        { from: "ui", to: "blk", kind: "contains", order: 1 },
      ],
    };
    check(
      "D136：类目 `control` 缺失（未接通）**不做分域判定**——取值只须在 9 项全量表内（缺失不得绑架数据）",
      rustErrorCount(unattachedCrossDomain) === 0,
      `硬错误 ${rustErrorCount(unattachedCrossDomain)} 条`,
    );
  
    /*
     * **候选顺序 ≠ 缺省值**（D136 本轮最容易踩的坑，单独钉住）。
     *
     * `unlimited` 被追加到**候选顶端**后，任何"取分域首项当缺省"的实现都会让新建类目默认变成
     * `unlimited` —— 那会悄悄改变用户的既有观感（媒体预览下新建类目本该是"图像"）。因此
     * 「候选表（DOMAINS）」与「缺省表（DEFAULTS）」**必须是两张表**，且缺省值**不随扩项漂移**。
     *
     * 断言两件：
     * ① **缺省值稳定**：media→image、bookpreview→text、albums→album、sources→source、未注册→image；
     * ② **缺省值与分域首项确实不同**（否则"分离"是假的：若两张表内容恰好一样，合并回去也不会红）。
     * 同时把 Rust 的 `class_media_type_default_for_panel` 拉进来逐面板比对——它是同一个概念的
     * 第二处落点，只改 TS 会让前端默认"图像"、后端默认"无限制"。
     */
    const tsDefaults = {};
    for (const panelId of ["media", "bookpreview", "albums", "sources"]) {
      tsDefaults[panelId] = config.defaultClassFieldsForPanel(panelId).media_type;
    }
    const rustDefaults = (() => {
      const code = typesSrc
        .replace(/\/\*[\s\S]*?\*\//g, " ")
        .split("\n")
        .map((line) => line.replace(/\/\/.*$/, " "))
        .join("\n");
      const start = code.indexOf("fn class_media_type_default_for_panel");
      if (start < 0) return null;
      const open = code.indexOf("{", start);
      if (open < 0) return null;
      let depth = 0;
      let end = -1;
      for (let i = open; i < code.length; i += 1) {
        if (code[i] === "{") depth += 1;
        else if (code[i] === "}") {
          depth -= 1;
          if (depth === 0) {
            end = i;
            break;
          }
        }
      }
      if (end < 0) return null;
      const body = code.slice(open + 1, end);
      const out = new Map();
      for (const m of body.matchAll(
        /("[a-z0-9]+"(?:\s*\|\s*"[a-z0-9]+")*)\s*=>\s*([A-Z][A-Z0-9_]*|"[a-z0-9]+")/g,
      )) {
        const panels = [...m[1].matchAll(/"([a-z0-9]+)"/g)].map((x) => x[1]);
        let value = null;
        if (m[2].startsWith('"')) value = m[2].slice(1, -1);
        else {
          const single = new RegExp(`const ${m[2]}\\s*:\\s*&str\\s*=\\s*"([a-z0-9]+)"`).exec(code);
          if (single) value = single[1];
        }
        if (value) for (const p of panels) out.set(p, value);
      }
      const underscore = /_\s*=>\s*([A-Z][A-Z0-9_]*|"[a-z0-9]+")/.exec(body);
      if (underscore) {
        const raw = underscore[1];
        const value = raw.startsWith('"')
          ? raw.slice(1, -1)
          : new RegExp(`const ${raw}\\s*:\\s*&str\\s*=\\s*"([a-z0-9]+)"`).exec(code)?.[1];
        if (value) out.set("_", value);
      }
      return out.size === 0 ? null : out;
    })();
    check(
      "D136：`defaultClassFieldsForPanel` 的缺省值**不随扩项漂移**（仍是 image/text/album/source，不是 unlimited）",
      JSON.stringify(tsDefaults) ===
        JSON.stringify({
          media: "image",
          bookpreview: "text",
          albums: "album",
          sources: "source",
        }) && config.defaultClassFieldsForPanel(undefined).media_type === "image",
      `TS=${JSON.stringify(tsDefaults)} 未注册=${config.defaultClassFieldsForPanel(undefined).media_type}`,
    );
    check(
      "D136：缺省值 **≠** 分域首项（证明「候选顺序」与「缺省值」真的是两张表，不是恰好同形）",
      // 四个面板的候选首项现在都是 `unlimited`，而缺省值分别是 image/text/album/source。
      Object.keys(tsDefaults).every(
        (panelId) => config.classMediaTypesForPanel(panelId)[0] === "unlimited",
      ) && Object.values(tsDefaults).every((v) => v !== "unlimited"),
      `分域首项=${["media", "bookpreview", "albums", "sources"].map((p) => config.classMediaTypesForPanel(p)[0]).join(",")} 缺省=${Object.values(tsDefaults).join(",")}`,
    );
    check(
      "D136：Rust `class_media_type_default_for_panel` ↔ TS 缺省值逐面板相等（含未注册回落 image）",
      (() => {
        if (!rustDefaults) {
          console.log("  Rust class_media_type_default_for_panel 解析失败（函数或 match 臂形状未预期）");
          return false;
        }
        const drift = [];
        for (const [panelId, tsValue] of Object.entries(tsDefaults)) {
          const rustValue = rustDefaults.get(panelId);
          if (!rustValue) drift.push(`${panelId}: Rust 无该面板的 match 臂`);
          else if (tsValue !== rustValue) drift.push(`${panelId}: TS=${tsValue} Rust=${rustValue}`);
        }
        const tsUnknown = config.defaultClassFieldsForPanel(undefined).media_type;
        const rustUnknown = rustDefaults.get("_");
        if (tsUnknown !== rustUnknown) drift.push(`未注册: TS=${tsUnknown} Rust=${rustUnknown}`);
        return drift.length === 0;
      })(),
      `Rust 缺省: ${rustDefaults ? [...rustDefaults.entries()].map(([k, v]) => `${k}=${v}`).join(" ") : "（解析失败）"}`,
    );
  }
  
  // ---- 帮助面板「包含关系」的层级 == 定义表真正接受的层级（D136）----
  //
  // 蓝图画布右下角的「?」帮助面板展示的是**包含关系**。它最容易出的一类缺陷是：
  // **手写一份层级常量**（"凭印象"写的），于是 UI 上写着"面板 ⊃ 标记"，而画布与后端
  // 早就不允许这条边了——用户照着帮助面板去连线，连不出来，以为编辑器坏了。
  //
  // 因此断言**不是**"帮助面板里提到了标记"，而是「**UI 说的层级 == 校验真正接受的层级**」：
  // ① 类目下恰好 {子类, 标记, 对象}；② 面板下恰好 {类目}（**不再**有标记）；
  // ③ 树里**不存在** 面板 ⊃ 标记（旧层级直接点名）；④ 每一对父子都满足 `containmentAllows()`
  // ——第 ④ 条是"根治"：即便将来定义表再变，帮助面板也会自动跟着变（它是派生的）。
  {
    const help = await import(
      pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/blueprintHelp.ts")).href
    );
    const ports = await import(
      pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/blueprintPorts.ts")).href
    );
  
    // 直接取 `children` 集合（不只比长度：长度对但成员错正是要抓的漂移形态）。
    const childSet = (type) => {
      const node = help.buildHierarchyTree().find((n) => n.type === type) ??
        (function find(nodes) {
          for (const n of nodes) {
            if (n.type === type) return n;
            const hit = find(n.children);
            if (hit) return hit;
          }
          return null;
        })(help.buildHierarchyTree());
      return node ? [...node.children.map((c) => c.type)].sort() : null;
    };
    const classChildren = childSet("class");
    const objectChildren = childSet("object");
    const controlChildren = childSet("control");
    check(
      "v3：帮助面板层级——**类目**下恰好 {子类, 对象}、**对象**下恰好 {标记}、**面板**下恰好 {类目}",
      eqList(classChildren ?? [], ["object", "subclass"]) &&
        eqList(objectChildren ?? [], ["mark"]) &&
        eqList(controlChildren ?? [], ["class"]),
      `类目=${JSON.stringify(classChildren)} 对象=${JSON.stringify(objectChildren)} 面板=${JSON.stringify(controlChildren)}`,
    );
    // 旧层级直接点名：树里**不得**出现「面板 ⊃ 标记」与「类目 ⊃ 标记」这两对
    // （前者是 D136 之前的位置，后者是 D136 那一版的位置——v3 两代都已作废）。
    const pairs = help.hierarchyPairs();
    const stalePairs = pairs
      .filter((p) => (p.parent === "control" || p.parent === "class") && p.child === "mark")
      .map((p) => `${p.parent} ⊃ ${p.child}`);
    check(
      "v3：帮助面板里**不存在**「面板 ⊃ 标记」与「类目 ⊃ 标记」（两代旧层级作废的直接证据）",
      stalePairs.length === 0 &&
        ports.kindForEdge("control", "contains", "mark") === null &&
        ports.kindForEdge("class", "contains", "mark") === null &&
        ports.kindForEdge("object", "contains", "mark") === "contains",
      stalePairs.join("；") || `树里无该两对（${pairs.length} 对父子）`,
    );
    // 根治：帮助面板画出的**每一对**都必须是画布/后端真的允许的边。
    // `containmentAllows` 是定义表的判据函数（`packages/config` 导出，`blueprintPorts.ts`
    // 的 `kindForEdge` 也 consume 它）——因此这一对断言的是"帮助面板 == 真判据"，不是自证。
    const illegalInHelp = pairs
      .filter((p) => !config.containmentAllows(p.parent, p.child))
      .map((p) => `${p.parent} ⊃ ${p.child}`);
    check(
      "D136：帮助面板的**每一对父子**都满足 `containmentAllows()`（UI 层级 == 校验真正接受的层级）",
      illegalInHelp.length === 0,
      illegalInHelp.slice(0, 4).join("；") || `${pairs.length} 对全部合法`,
    );
    // 包含关系表（`buildEdgeRules`）与层级树同源：两边不能各说各话。
    const rulePairs = help.buildEdgeRules().map((r) => `${r.parent} ⊃ ${r.child}`);
    const treePairs = pairs.map((p) => `${p.parent} ⊃ ${p.child}`);
    const onlyInRules = rulePairs.filter((p) => !treePairs.includes(p));
    check(
      "D136：帮助面板的「包含关系表」与「层级树」同源（表里出现的每一对都在树里出现，反之亦然）",
      onlyInRules.length === 0 &&
        treePairs.every((p) => rulePairs.includes(p)),
      `表多出=${onlyInRules.join("；") || "无"}（树 ${treePairs.length} 对 / 表 ${rulePairs.length} 对）`,
    );
  }
  
  // ---- 结构父缺失（D108）：前端 `blueprintLint` ↔ 后端 `blueprint_warnings` **同口径** ----
  //
  // 用户口径（2026-10-10，承接"新增节点不再自动连线"）：新摆下的**布局块/标签组/面板**
  // 不再有结构父，必须与"缺引用"一样**可见**（画布灰显「未接通」），而不是悄悄不生效。
  // 这条口径落在**两处**：前端 `analyzeUnlinked`（画布灰显与顶部提示）与后端
  // `blueprint_warnings::collect_issues`（保存时的软告警）。两处必须逐项同结论——
  // 因此这里用**同一批夹具**跑两侧（Rust 走真实校验器 `check-blueprint`），
  // 而不是各测各的。
  {
    const lint = await import(
      pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/shared/blueprintLint.ts")).href
    );
  
    /** 结构父缺失夹具：三种结构节点都没接线（界面是层根，不参与）。 */
    const orphan = {
      schema_version: 2,
      layers: [{ key: "l_a", name: "A" }],
      nodes: [
        { key: "ui", type: "interface", layer: "l_a" },
        { key: "blk", type: "layout_block", name: "栏", layer: "l_a" },
        { key: "g", type: "group", mode: "exclusive", layer: "l_a" },
        { key: "c", type: "control", panel_id: "tasks", layer: "l_a" },
      ],
      edges: [],
    };
    /** 全部接好：界面 → 布局块 → 标签组 → 面板。 */
    const wired = {
      ...orphan,
      edges: [
        { from: "ui", to: "blk", kind: "contains", order: 1 },
        { from: "blk", to: "g", kind: "contains", order: 2 },
        { from: "g", to: "c", kind: "contains", order: 3 },
      ],
    };
    /** 兼容旧图：面板不写 contains，而用 `面板 --memberOf--> 标签组`（D59 之前的写法）。 */
    const legacy = {
      ...orphan,
      edges: [
        { from: "ui", to: "blk", kind: "contains", order: 1 },
        { from: "blk", to: "g", kind: "contains", order: 2 },
        { from: "c", to: "g", kind: "memberOf", order: 3 },
      ],
    };
  
    const tsOrphan = lint.analyzeUnlinked(orphan);
    const tsWired = lint.analyzeUnlinked(wired);
    const tsLegacy = lint.analyzeUnlinked(legacy);
    check(
      "结构父缺失（前端）：未接父的 布局块/标签组/面板 标为未接通（原因 missing-parent），界面（层根）不标",
      Object.keys(tsOrphan).sort().join(",") === "blk,c,g" &&
        tsOrphan.blk === "missing-parent" &&
        tsOrphan.g === "missing-parent" &&
        tsOrphan.c === "missing-parent" &&
        tsOrphan.ui === undefined,
      `未接通=[${Object.keys(tsOrphan).map((k) => `${k}:${tsOrphan[k]}`).join(", ")}]`,
    );
    check(
      "结构父缺失（前端）：接好之后未接通消失（界面→布局块→标签组→面板）",
      Object.keys(tsWired).length === 0,
      `未接通=[${Object.keys(tsWired).join(", ") || "无"}]`,
    );
    check(
      "结构父缺失（前端）：`面板 --memberOf--> 标签组`（兼容旧图）也算接好",
      Object.keys(tsLegacy).length === 0,
      `未接通=[${Object.keys(tsLegacy).join(", ") || "无"}]`,
    );
  
    const rustOrphan = rustWarnings(orphan);
    const rustWired = rustWarnings(wired);
    const rustLegacy = rustWarnings(legacy);
    check(
      "结构父缺失（后端）：同一夹具报 3 条「没有结构父」软告警、接好后 0 条（memberOf 兼容同样 0 条）",
      rustOrphan !== null &&
        rustOrphan.filter((w) => w.includes("没有结构父")).length === 3 &&
        rustWired !== null &&
        rustWired.length === 0 &&
        rustLegacy !== null &&
        rustLegacy.length === 0,
      `未接父=${rustOrphan === null ? "解析失败" : rustOrphan.length} 接好=${rustWired === null ? "解析失败" : rustWired.length} memberOf=${rustLegacy === null ? "解析失败" : rustLegacy.length}`,
    );
    // **两侧同结论**（这条才是"同步"的判据）：前端标了几个，后端就报几条。
    const tsCount = (m) => Object.keys(m).length;
    check(
      "结构父缺失：前端与后端**逐项同结论**（3 个夹具：3 ≡ 3、0 ≡ 0、0 ≡ 0）",
      rustOrphan !== null &&
        rustWired !== null &&
        rustLegacy !== null &&
        tsCount(tsOrphan) === rustOrphan.length &&
        tsCount(tsWired) === rustWired.length &&
        tsCount(tsLegacy) === rustLegacy.length,
      `前端=${tsCount(tsOrphan)}/${tsCount(tsWired)}/${tsCount(tsLegacy)} 后端=${rustOrphan?.length ?? "-"}/${rustWired?.length ?? "-"}/${rustLegacy?.length ?? "-"}`,
    );
    // 悬空边（父节点不存在）两侧都不算"接好"。
    const dangling = {
      ...orphan,
      nodes: [{ key: "c", type: "control", panel_id: "tasks", layer: "l_a" }],
      edges: [{ from: "gone", to: "c", kind: "contains", order: 1 }],
    };
    const rustDangling = rustWarnings(dangling);
    check(
      "结构父缺失：悬空边（指向不存在的节点）**不算**结构父——两侧同判",
      lint.analyzeUnlinked(dangling).c === "missing-parent" &&
        rustDangling !== null &&
        rustDangling.some((w) => w.includes("没有结构父")),
      `前端=${lint.analyzeUnlinked(dangling).c ?? "（未标记）"} 后端=${rustDangling?.some((w) => w.includes("没有结构父")) ?? "解析失败"}`,
    );
  }
  
  // ---- scope ↔ trigger 错配（D138）：前端灰显 ↔ 后端软告警**同口径** ----
  //
  // 用户现象（2026-11-02）：蓝图画得完整、画布全彩色，点真实相册却毫无反应。
  // 根因不是引用缺失，而是 `trigger` 与对象 `scope` 错开（事件 click、对象 double_clicked）——
  // 图**合法**（所以校验不报、画布不灰），但运行时永远不命中，属于"静默不生效"。
  // 因此与"缺引用"同级：前端 `analyzeUnlinked` 标 `scope-trigger-mismatch`（画布灰显），
  // 后端 `blueprint_warnings::collect_issues` 报同名软告警（不阻塞保存）。
  // 这里用**同一批夹具**跑两侧，逐项同结论，禁止只改一侧。
  {
    const lint = await import(
      pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/shared/blueprintLint.ts")).href
    );
  
    /** 完整可用的链：界面 → 布局块 → 面板(media) → 类目(image) → 对象 → 标记 --on--> 操作。 */
    const chainDoc = (scope) => ({
      schema_version: 3,
      layers: [{ key: "l_a", name: "A" }],
      nodes: [
        { key: "ui", type: "interface", layer: "l_a" },
        { key: "blk", type: "layout_block", name: "栏", layer: "l_a" },
        { key: "c", type: "control", panel_id: "media", layer: "l_a" },
        { key: "k", type: "class", control: "c", media_type: "image", layer: "l_a" },
        { key: "o", type: "object", class: "k", scope, layer: "l_a" },
        { key: "m", type: "mark", object: "o", mark: "image", layer: "l_a" },
        { key: "e", type: "event", trigger: "click", layer: "l_a" },
      ],
      edges: [
        { from: "ui", to: "blk", kind: "contains", order: 1 },
        { from: "blk", to: "c", kind: "contains", order: 2 },
        { from: "c", to: "k", kind: "contains", order: 3 },
        { from: "k", to: "o", kind: "contains", order: 4 },
        { from: "o", to: "m", kind: "contains", order: 5 },
        { from: "m", to: "e", kind: "on", order: 6 },
      ],
    });
  
    const mismatched = chainDoc("double_clicked"); // click 事件配 double_clicked 对象
    const matched = chainDoc("clicked"); // 配对正确
    const fileIdScope = chainDoc("alb-1"); // 具体实例 id，不算错配
  
    const tsMismatched = lint.analyzeUnlinked(mismatched);
    const tsMatched = lint.analyzeUnlinked(matched);
    const tsFileId = lint.analyzeUnlinked(fileIdScope);
  
    check(
      "scope 错配（前端）：click 事件 + double_clicked 对象 ⇒ 操作节点标为未接通（原因 scope-trigger-mismatch）",
      tsMismatched.e === "scope-trigger-mismatch" && Object.keys(tsMismatched).length === 1,
      `未接通=[${Object.keys(tsMismatched).map((k2) => `${k2}:${tsMismatched[k2]}`).join(", ") || "无"}]`,
    );
    check(
      "scope 错配（前端）：配对正确（clicked ↔ click）⇒ 不标；scope 写成具体 file_id ⇒ 不标",
      Object.keys(tsMatched).length === 0 && Object.keys(tsFileId).length === 0,
      `配对=${Object.keys(tsMatched).join(", ") || "无"} file_id=${Object.keys(tsFileId).join(", ") || "无"}`,
    );
  
    const rustMismatched = rustWarnings(mismatched);
    const rustMatched = rustWarnings(matched);
    const rustFileId = rustWarnings(fileIdScope);
    check(
      "scope 错配（后端）：同一夹具报 1 条「不配对」软告警、配对正确与具体 file_id 各 0 条，且**不阻塞保存**",
      rustMismatched !== null &&
        rustMismatched.filter((w) => w.includes("不配对")).length === 1 &&
        rustMismatched.some((w) => w.includes("click↔clicked")) &&
        rustMatched !== null &&
        rustMatched.length === 0 &&
        rustFileId !== null &&
        rustFileId.length === 0 &&
        rustErrorCount(mismatched) === 0,
      `错配=${rustMismatched === null ? "解析失败" : rustMismatched.length} 配对=${rustMatched === null ? "解析失败" : rustMatched.length} file_id=${rustFileId === null ? "解析失败" : rustFileId.length} 硬错误=${rustErrorCount(mismatched)}`,
    );
    check(
      "scope 错配：前端与后端**逐项同结论**（3 个夹具：1 ≡ 1、0 ≡ 0、0 ≡ 0）",
      rustMismatched !== null &&
        rustMatched !== null &&
        rustFileId !== null &&
        Object.keys(tsMismatched).length === rustMismatched.length &&
        Object.keys(tsMatched).length === rustMatched.length &&
        Object.keys(tsFileId).length === rustFileId.length,
      `前端=${Object.keys(tsMismatched).length}/${Object.keys(tsMatched).length}/${Object.keys(tsFileId).length} 后端=${rustMismatched?.length ?? "-"}/${rustMatched?.length ?? "-"}/${rustFileId?.length ?? "-"}`,
    );
  }
  // ---- 旧文档残留字段（v3）：前端灰显 ↔ 后端软告警**同口径**，且**不产生硬错误** ----
  //
  // v3 把标记的父级从"类目"改到"对象"（`mark.object`），并废弃 `object.mark_ref`。
  // 旧文档里残留的 `mark.class`（D136 的"所属类目"）与 `object.mark_ref`（D136 的
  // "对象挂标记"）从此**不再被读取**——但绝不能因此变成"旧图一读进来就保存不了"：
  // 口径是**结构边保持 v3 合法形状、残留字段只按未接通软告警**（不阻塞保存）。
  // 硬错误这一侧只有真实校验器能证（TS 侧证不了）；前端侧证"是否正确灰显"。
  //
  // 两个残留轴各用一份**单轴**夹具：
  // - `legacyMarkClass`：只有 `mark.class` 残留 ⇒ 前端灰显该标记、后端点名 `class`，
  //   两侧**逐项同结论**（1 ≡ 1）可以严格比较；
  // - `legacyObjectMarkRef`：只有 `object.mark_ref` 残留 ⇒ 后端点名 `mark_ref`，
  //   且前端不得因此误判**正确接线**的标记。
  //
  // **已知缺口（已报 lead 的 task-7 编辑器侧）**：`object.mark_ref` 残留目前只有后端报
  // 软告警；前端 `analyzeUnlinked` 的对象分支（`blueprintLint.ts:194-200`）只查类目/子类
  // 两轴，与它自己文件头第 115-117 行"对象上残留的 `mark_ref` 也按未接通灰显"的承诺不一致。
  // 因此夹具 B 只钉"不误判正确接线"，**不**把"前端不报"写成断言——那会把缺口冻成期望值。
  {
    const lint = await import(
      pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/shared/blueprintLint.ts")).href
    );
  
    /**
     * v3 合法结构边（界面→布局块→面板→类目→对象→标记）+ 可选残留字段。
     *
     * 文字类目必须挂在允许 `text` 的面板下（`bookpreview`），否则夹具本身就报分域硬错误；
     * 根链（界面→布局块→面板）也要补齐，否则后端会多报"层无界面节点"这类**层级**告警，
     * 节点级的逐项对齐就被它污染。
     */
    const legacyDoc = ({ object = {}, mark = {} } = {}) => ({
      schema_version: 3,
      layers: [{ key: "l_a", name: "A" }],
      nodes: [
        { key: "ui1", type: "interface", layer: "l_a" },
        { key: "blk1", type: "layout_block", name: "主区", layer: "l_a" },
        { key: "c1", type: "control", panel_id: "bookpreview", layer: "l_a" },
        { key: "k1", type: "class", control: "c1", media_type: "text", layer: "l_a" },
        {
          key: "o1",
          type: "object",
          class: "k1",
          scope: "double_clicked",
          layer: "l_a",
          ...object,
        },
        { key: "m1", type: "mark", mark: "book", object: "o1", layer: "l_a", ...mark },
      ],
      edges: [
        { from: "ui1", to: "blk1", kind: "contains", order: 1 },
        { from: "blk1", to: "c1", kind: "contains", order: 2 },
        { from: "c1", to: "k1", kind: "contains", order: 3 },
        { from: "k1", to: "o1", kind: "contains", order: 4 },
        { from: "o1", to: "m1", kind: "contains", order: 5 },
      ],
    });
  
    const hardSummary = (count, lines) =>
      count === -1
        ? "解析失败（拿不到校验结论）"
        : `${count} 条${lines && lines.length ? `：${lines.join(" | ")}` : ""}`;
    const tsSummary = (map) =>
      `前端未接通=[${Object.keys(map).map((k) => `${k}:${map[k]}`).join(", ") || "无"}]`;
  
    // ---- 夹具 A：标记侧残留（`mark.class`）----
    const legacyMarkClass = legacyDoc({ mark: { class: "k1" } });
    const tsA = lint.analyzeUnlinked(legacyMarkClass);
    const hardA = rustErrorCount(legacyMarkClass);
    const softA = rustWarnings(legacyMarkClass);
    check(
      "旧文档残留字段（v3）· 标记侧：**不产生硬错误**（后端硬错误 0 条）——旧图可读、可保存",
      hardA === 0,
      hardSummary(hardA, rustErrorLines(legacyMarkClass)),
    );
    check(
      "旧文档残留字段（v3）· 标记侧：`mark.class` 残留按**未接通**处理（前端灰显该标记）",
      tsA.m1 === "missing-class",
      tsSummary(tsA),
    );
    check(
      "旧文档残留字段（v3）· 标记侧：前端与后端**逐项同结论**，且后端软告警点名 `class` 残留",
      softA !== null &&
        softA.length === Object.keys(tsA).length &&
        softA.some((w) => w.includes("旧字段 class")),
      `前端=${Object.keys(tsA).length} 条 后端=${softA === null ? "解析失败" : softA.length} 条${softA === null ? "" : `：${softA.join(" | ")}`}`,
    );
    writeFixture("legacy_residual_mark_fields", legacyMarkClass);
  
    // ---- 夹具 B：对象侧残留（`object.mark_ref`）----
    const legacyObjectMarkRef = legacyDoc({ object: { mark_ref: "m1" } });
    const tsB = lint.analyzeUnlinked(legacyObjectMarkRef);
    const hardB = rustErrorCount(legacyObjectMarkRef);
    const softB = rustWarnings(legacyObjectMarkRef);
    check(
      "旧文档残留字段（v3）· 对象侧：`object.mark_ref` 残留同样**不产生硬错误**（硬错误 0 条）",
      hardB === 0,
      hardSummary(hardB, rustErrorLines(legacyObjectMarkRef)),
    );
    check(
      "旧文档残留字段（v3）· 对象侧：后端软告警点名 `mark_ref` 残留且**只报一条**（不重复、不硬拒）",
      softB !== null && softB.length === 1 && softB[0].includes("旧字段 mark_ref"),
      softB === null ? "解析失败" : `${softB.length} 条${softB.length ? `：${softB.join(" | ")}` : ""}`,
    );
    check(
      "旧文档残留字段（v3）· 对象侧：前端不误判**正确接线**的标记（`m1.object` 指对象 ⇒ 不灰显）",
      tsB.m1 === undefined,
      tsSummary(tsB),
    );
    writeFixture("legacy_object_mark_ref_residue", legacyObjectMarkRef);
  }
  
}
