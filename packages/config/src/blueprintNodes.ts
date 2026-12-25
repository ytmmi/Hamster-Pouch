/**
 * 蓝图节点定义表（`docs/spec/blueprint-node-standard.md` 第 2–4 节）。
 *
 * **单一事实来源**（前端侧）：每种节点类型的显示名来源、结构父/子、专属字段、
 * 引用字段目标、端口与可声明事件都在这里声明一次；`blueprintPorts.ts`（画布连接规则）、
 * `parseBlueprintDocument`（解析层校验）与属性面板都从它派生，避免各处手写一遍。
 *
 * 与 Rust `crates/hp-core/src/blueprint_validate.rs`（硬错误）、
 * `blueprint_warnings.rs`（未接通软告警）、`blueprint_types.rs`（取值域）对齐；
 * 一致性由 `pnpm check:blueprint-nodes` 断言。
 *
 * 纯数据 + 纯函数：不含 React/JSX，可被自检脚本直接导入。
 */

import {
  BLUEPRINT_ACTION_OPS,
  BLUEPRINT_BUILTIN_MARKS,
  BLUEPRINT_BUILTIN_NODE_TYPES,
  BLUEPRINT_EDGE_KINDS,
  BLUEPRINT_GROUP_MODES,
  BLUEPRINT_MEDIA_TYPES,
  BLUEPRINT_SUBCLASS_FORMATS,
  BLUEPRINT_TRIGGERS,
  OVERLAY_HEIGHT_MAX,
  OVERLAY_HEIGHT_MIN,
  isNodeTypeRegistered,
  mediaTypeHasSubclass,
  subclassFormatsFor,
  type BlueprintActionOp,
  type BlueprintEdgeKind,
  type BlueprintGroupMode,
  type BlueprintMediaType,
  type BlueprintNodeType,
  type BlueprintTrigger,
} from "./blueprintValues";
import {
  OVERLAY_ANCHORS,
  TOKEN_LEVELS,
  type OverlayAnchor,
  type TokenLevel,
} from "./blueprintOverlay";

/** 结构角色：`root`（层根）/ `structural`（结构中间层）/ `logic`（规则三节点）/ `container`（浮层）。 */
export type BlueprintNodeRole = "root" | "container" | "structural" | "logic";

/**
 * 子类 `format` 的**扁平取值并集**（各分域的并集，供定义表的 `values` 与解析层查表）。
 *
 * 定义表的 `values` 是**单层清单**，而子类的取值域是**按类目分域**的
 * （`text` → epub/txt/md）；这里给解析层一个"至少得是这些之一"的粗筛，
 * **精确的分域判定**（"这个 format 属于它那个类目吗"）由 Rust 侧与编辑器按
 * `subclassFormatsFor(mediaType)` 做——两处用的是同一张分域表。
 */
export const SUBCLASS_FORMAT_VALUES: readonly string[] = [
  ...new Set(Object.values(BLUEPRINT_SUBCLASS_FORMATS).flat()),
];

/** 引擎语义（`evaluation_role`）：是否进结构树、是否为规则节点、是否可做动作目标。 */
export type BlueprintEvaluationRole = "structural" | "trigger" | "condition" | "action";

/** 校验策略档位：硬错误 / 软告警（未接通）。 */
export type BlueprintSeverityLevel = "hard" | "soft";

/** 一个类型的校验策略（`severity`；缺省沿用节点标准第 6 节既有口径）。 */
export interface BlueprintNodeSeverity {
  /** 该类型的**字段问题**算硬错误还是软告警。 */
  fieldIssue: BlueprintSeverityLevel;
  /** 该类型的**引用缺失**算硬错误还是软告警。 */
  missingRef: BlueprintSeverityLevel;
}

/** `severity` 缺省：字段问题 = 硬错误、引用缺失 = 软告警（与内置 12 种现状一致）。 */
export const DEFAULT_NODE_SEVERITY: BlueprintNodeSeverity = {
  fieldIssue: "hard",
  missingRef: "soft",
};

/** 端口声明（`{ id, side, edge }`）：显式声明与「由定义表推导」并存。 */
export interface BlueprintPortSpec {
  id: string;
  side: "in" | "out";
  edge: BlueprintEdgeKind;
}

/** 来源与启用状态（宿主填充，插件不得自称）。 */
export interface BlueprintNodeOrigin {
  kind: "system" | "plugin";
  /** `kind = "plugin"` 时为 manifest `id`。 */
  plugin_id?: string;
}

/** 引用字段的目标类型（空数组 = 不限制）。 */
export type BlueprintRefTargets = readonly BlueprintNodeType[];

/** 一个专属字段的规格。 */
export interface BlueprintFieldSpec {
  /** JSON 字段名（snake_case）。 */
  name: string;
  /** 取值类型。 */
  type: "string" | "number" | "boolean" | "enum" | "ref" | "refArray" | "position" | "size";
  /** 是否必需（缺省视情况：引用型缺失一般是「未接通」软告警，见 `softWhenMissing`）。 */
  required?: boolean;
  /** 缺失时是否只算**未接通软告警**（不阻塞保存）。 */
  softWhenMissing?: boolean;
  /** `enum` 的允许取值；`ref`/`refArray` 的目标类型。 */
  values?: readonly string[];
  /** 中文说明（生成文档/属性面板提示用）。 */
  note?: string;
}

/** 一种节点类型的定义（宿主内置 12 种与插件注册项**同形**，只有 `origin` 不同）。 */
export interface BlueprintNodeSpec {
  type: BlueprintNodeType;
  /** 中文名（内置类型；插件项的显示名走 `label_key`）。 */
  label: string;
  role: BlueprintNodeRole;
  /** 显示名是否取自**层名**（界面节点），而不是自身 `name` 字段。 */
  nameFromLayer?: boolean;
  /** 是否可带 `name`（自定义显示名）。 */
  providesName: boolean;
  /** 专属字段清单。 */
  fields: readonly BlueprintFieldSpec[];
  /** 可作为 `contains` 父（可空 = 不参与结构边）。 */
  parents: BlueprintRefTargets;
  /** 可作为 `contains` 子。 */
  children: BlueprintRefTargets;
  /** 可声明的事件（仅事件节点）。 */
  events: readonly BlueprintTrigger[];
  /**
   * 端口与允许的边类型（RFC 0010 决策 5）。
   * **未声明**时按 `role` + `parents`/`children` **推导**（`resolveNodePorts`），
   * 保证内置 12 种行为完全不变。
   */
  ports?: readonly BlueprintPortSpec[];
  /** 校验策略；缺省 `DEFAULT_NODE_SEVERITY`。 */
  severity?: BlueprintNodeSeverity;
  /** 引擎语义；缺省由 `role` 推导。 */
  evaluationRole?: BlueprintEvaluationRole;
  /** 来源与启用状态。 */
  origin: BlueprintNodeOrigin;
  /** 插件项的 i18n 键（显示名由插件自己的语言资源提供）。 */
  labelKey?: string;
}

const STRUCT_ANY: readonly BlueprintNodeType[] = ["layout_block", "overlay", "group", "control", "class", "object"];

/** 宿主来源（宿主填充；manifest 自称无效，RFC 0004 决策 17 / RFC 0009）。 */
const SYSTEM_ORIGIN: BlueprintNodeOrigin = { kind: "system" };

/** 内置定义的原始清单（`origin` 由下面的映射统一补上，避免逐条重复）。 */
const BUILTIN_SPECS: readonly Omit<BlueprintNodeSpec, "origin">[] = [
  {
    type: "interface",
    label: "界面",
    role: "root",
    nameFromLayer: true,
    providesName: false,
    fields: [
      { name: "position", type: "position", note: "画布坐标" },
    ],
    parents: [],
    children: ["layout_block", "overlay"],
    events: [],
  },
  {
    type: "layout_block",
    label: "布局块",
    role: "structural",
    providesName: true,
    fields: [
      { name: "name", type: "string", required: true, note: "区域名（如「中栏」）" },
      { name: "position", type: "position" },
    ],
    parents: ["interface"],
    children: ["group", "control"],
    events: [],
  },
  {
    type: "overlay",
    label: "浮层",
    role: "container",
    providesName: true,
    fields: [
      { name: "name", type: "string" },
      { name: "position", type: "position" },
      { name: "visible", type: "boolean", note: "初始显隐（缺省不显示）" },
      { name: "height", type: "number", values: [String(OVERLAY_HEIGHT_MIN), String(OVERLAY_HEIGHT_MAX)] },
      { name: "size", type: "size", note: "框体宽×高 px（默认最小 240×160）" },
      { name: "anchor", type: "enum", values: OVERLAY_ANCHORS },
      { name: "offset_x", type: "number", note: "|v|≤1 为界面宽比例，|v|>1 为像素" },
      { name: "offset_y", type: "number" },
      { name: "shadow", type: "enum", values: TOKEN_LEVELS },
      { name: "radius", type: "enum", values: TOKEN_LEVELS },
      { name: "hide_label", type: "boolean" },
    ],
    parents: ["interface"],
    children: ["group", "control"],
    events: [],
  },
  {
    type: "group",
    label: "标签组",
    role: "structural",
    providesName: true,
    fields: [
      { name: "name", type: "string" },
      { name: "mode", type: "enum", required: true, values: BLUEPRINT_GROUP_MODES },
      { name: "default_visible", type: "refArray", values: ["control"], note: "互斥组至多一个成员" },
      { name: "hide_direction", type: "enum", values: ["left", "right", "up", "down"], note: "另支持 toward:<groupKey>" },
      { name: "position", type: "position" },
    ],
    parents: ["layout_block", "overlay"],
    children: ["control"],
    events: [],
  },
  {
    type: "control",
    label: "面板",
    role: "structural",
    providesName: true,
    fields: [
      { name: "name", type: "string" },
      { name: "panel_id", type: "string", softWhenMissing: true, note: "面板注册表 id" },
      { name: "title_key", type: "string", note: "i18n 键" },
      { name: "position", type: "position", note: "画布坐标（所有节点通用）" },
    ],
    parents: ["layout_block", "group", "overlay"],
    // 面板之下**只有类目这一条结构轴**（D136 确立，v3 仍然成立）：子类与对象都挂在
    // 类目之下，标记则挂在**对象**之下，因此 `control.children` 里既没有 `mark`、
    // 也没有 `subclass` / `object`（它们经由类目间接落在面板下）。
    // ⚠️ 这是一处**双向声明**：`class.parents` 必须同时写成 `["control"]`——两侧只改一侧
    // 会让该边静默连不出来（画布 `containmentAllows` 与 Rust `can_contain` 都只读
    // **父节点的 children**、不读子节点的 parents；D104 的教训）。
    // 面板的 `hasClass` 仍然**只约束类目**（D134 口径不变）；标记现在间接落在
    // 类目 → 对象之下，它的"能不能挂"由对象是否存在决定，不再单独看面板开关。
    children: ["class"],
    events: [],
  },
  {
    type: "class",
    label: "类目",
    role: "structural",
    providesName: true,
    fields: [
      { name: "name", type: "string" },
      { name: "control", type: "ref", required: true, softWhenMissing: true, values: ["control"] },
      // 类目按**类型**分类（字段名 `media_type` 是历史命名，D135 起 UI 显示为「类型」），
      // 仅此一个字段（2026-10-10 / D102：细分交给 `subclass`，
      // `book` 那类"可交叉"的维度交给 `mark`——**但 `mark` 是对象的细分（v3），
      // 不是类目的维度**，所以类目上不挂 `mark`、也不挂 `format`）。
      // 取值域是**全量 7 项**（合法取值的并集）；某个面板下能用哪几项由
      // `classMediaTypesForPanel(panelId)` 收窄（属性面板下拉与工厂缺省都按它）。
      { name: "media_type", type: "enum", required: true, values: BLUEPRINT_MEDIA_TYPES },
      { name: "position", type: "position" },
    ],
    parents: ["control"],
    // 类目之下**两条并列的从属轴**：子类（细分）与对象（具体执行对象）。
    // **标记不在其中**（v3）：标记改挂到对象之下（`class ⊃ object ⊃ mark`），
    // 它不再由类目直接包含——D136 的 `class.children` 含 `mark` 已撤销。
    // ⚠️ 必须与 `subclass.parents = ["class"]`、`object.parents` 含 `class` 双向互指：
    // 漏写会让该边被判成非法边（`can_contain` 只读父节点的 children），连线静默连不出来。
    children: ["subclass", "object"],
    events: [],
  },
  {
    // 子类（2026-10-10 / D102）：类目**之下**的细分（text → epub / txt / md）。
    // 它可以挂自己的对象与规则，因此"每个子类各自的行为"能表达出来。
    type: "subclass",
    label: "子类",
    role: "structural",
    providesName: true,
    fields: [
      { name: "name", type: "string" },
      // **同名不同义**：在 `subclass` 节点上 `subclass` 指"所属的**类目**"
      // （子类指向类目），在 `object` 节点上指"所属的**子类**"。按节点类型分流。
      { name: "subclass", type: "ref", required: true, softWhenMissing: true, values: ["class"], note: "所属类目 key" },
      {
        // 取值域**按所属类目的媒体类型分域**（`subclassFormatsFor`）：text → epub/txt/md。
        name: "format",
        type: "enum",
        required: true,
        softWhenMissing: true,
        values: SUBCLASS_FORMAT_VALUES,
        note: "按所属类目的 media_type 分域（text → epub/txt/md）",
      },
      { name: "position", type: "position" },
    ],
    parents: ["class"],
    children: ["object"],
    events: [],
  },
  {
    // 标记（D102 / D136 / **v3 改挂载位置**）：语义上仍是"给一个具体条目打一个可交叉的
    // 标记"（同一个 `manga` 标记可以出现在多个类目下的不同对象上），但**结构上从属对象**
    // （`class ⊃ object ⊃ mark`，链的末梢）。
    //
    // 为什么这样改（用户原话 2026-11-02）：「标记要接在对象后面，标记是对单个对象的分类」
    // ——媒体预览里 图像/视频/音频 是**类目**（大类）、具体条目是**对象**（执行对象），
    // 标记则是对这个对象的细分；相册里 相册 是类目、里面创建的真实相册是对象。
    //
    // 旧口径（D136：`class ⊃ mark ⊃ object`，标记与子类并列挂类目下）由
    // `migrate_document` 的 **v2→v3** 迁移改形，语义保持不变（迁移把操作连线一并
    // 从对象改挂到标记，见 `blueprint_migrate.rs`）。
    type: "mark",
    label: "标记",
    role: "structural",
    providesName: true,
    fields: [
      { name: "name", type: "string" },
      // **`object` 字段在 `mark` 节点上 = "所属对象"**（v3）。与 `class` / `subclass`
      // 引用字段同一套命名口径：**字段名 = 被引用节点的类型**。
      // （`class` 节点上的 `control` 是唯一例外：它指"所属面板"，有独立字段名。）
      // 旧文档里残留的 `class`（D136 的"所属类目"）按**未接通软告警**处理，不阻塞保存。
      { name: "object", type: "ref", required: true, softWhenMissing: true, values: ["object"], note: "所属对象 key" },
      {
        // 取值域**自动跟随**标记清单（D134 起 10 项）：这里不重抄一遍 id，
        // 否则清单扩项时下拉会静默少项（`check:panels` 断言 TS ↔ Rust 逐项相等）。
        name: "mark",
        type: "enum",
        required: true,
        softWhenMissing: true,
        values: BLUEPRINT_BUILTIN_MARKS,
        note: "标记清单 id（可注册；未注册按未接通）",
      },
      { name: "position", type: "position" },
    ],
    // 标记挂在**对象**下（v3）：对象是"具体执行对象"，标记是对它的细分。
    // 必须与 `object.children` 双向互指（漏一侧 = 该类连线静默连不出来，D104 教训）。
    parents: ["object"],
    children: [],
    events: [],
  },
  {
    type: "object",
    label: "对象",
    role: "structural",
    providesName: true,
    fields: [
      { name: "name", type: "string" },
      // 结构父有**两种**（两条语义轴，任选其一）：类目、子类。
      // （v3 起"标记"不再是对象的父——方向反了：标记现在挂在对象**之下**。）
      // `class` 字段 = 所属类目，与 `subclass` 节点上的 `subclass` 字段同义、
      // 与 `class` 节点上的 `control`（所属面板）不同义，见 `mark` 条的说明。
      { name: "class", type: "ref", softWhenMissing: true, values: ["class"], note: "所属类目 key" },
      { name: "subclass", type: "ref", softWhenMissing: true, values: ["subclass"], note: "所属子类 key" },
      { name: "scope", type: "string", required: true, note: "selected / clicked / double_clicked / file_id" },
      { name: "position", type: "position" },
    ],
    // 两条轴二选一。v3 起对象**可以带标记子节点**（`children` 含 `mark`），
    // 但标记不是对象的"父"，因此不在 `parents` 里；旧文档残留的 `mark_ref`
    // 按未接通软告警处理（由 v2→v3 迁移清掉）。
    parents: ["class", "subclass"],
    children: ["mark"],
    events: [],
  },
  {
    type: "event",
    label: "操作",
    role: "logic",
    evaluationRole: "trigger",
    providesName: true,
    fields: [
      { name: "name", type: "string" },
      { name: "trigger", type: "enum", required: true, values: BLUEPRINT_TRIGGERS },
      { name: "target", type: "ref", softWhenMissing: true, values: ["class", "object", "mark"], note: "兼容旧图；正常来源是 on 入边" },
      { name: "position", type: "position" },
    ],
    parents: [],
    children: [],
    events: BLUEPRINT_TRIGGERS,
  },
  {
    type: "condition",
    label: "条件",
    role: "logic",
    evaluationRole: "condition",
    providesName: true,
    fields: [
      { name: "name", type: "string" },
      { name: "expr", type: "string", required: true, note: "固定最小集（见节点标准第 5 节）" },
      { name: "position", type: "position" },
    ],
    parents: [],
    children: [],
    events: [],
  },
  {
    type: "action",
    label: "状态",
    role: "logic",
    evaluationRole: "action",
    providesName: true,
    fields: [
      { name: "name", type: "string" },
      { name: "op", type: "enum", required: true, values: BLUEPRINT_ACTION_OPS },
      {
        name: "target",
        type: "ref",
        required: true,
        softWhenMissing: true,
        values: ["control", "group", "overlay", "interface"],
        note: "与 op 配对：show/hide→面板/浮层，collapse/expand→标签组，toggle→三者，navigate→界面",
      },
      { name: "position", type: "position" },
    ],
    parents: [],
    children: [],
    events: [],
  },
];

/**
 * 宿主内置 12 种节点类型的定义表（**单一事实来源**，节点标准第 2 节）。
 *
 * 顺序与 `BLUEPRINT_BUILTIN_NODE_TYPES` 一致；`origin` 恒为宿主。
 * 插件注册项**不在**这里（它们随插件包存在，见 `registerBlueprintNodeSpecs`）。
 */
export const BLUEPRINT_NODE_REGISTRY: readonly BlueprintNodeSpec[] = BUILTIN_SPECS.map(
  (spec) => ({ ...spec, origin: SYSTEM_ORIGIN }),
);

// ============================== 注册表（内置 + 插件注册项） ==============================

/** 插件注册的节点类型定义（宿主按 manifest 贡献点登记）。 */
let pluginNodeSpecs: BlueprintNodeSpec[] = [];

/**
 * 登记插件注册的节点类型。
 *
 * **拒绝**非插件命名空间、或不属于该插件的项（宿主是最终裁决者）；重复 `type` 后者替换
 * 前者。宿主内置类型**不可被覆盖**：它们的 id 是裸 id，形式上也进不了这个表。
 */
export function registerBlueprintNodeSpecs(specs: readonly BlueprintNodeSpec[]): void {
  if (specs.length === 0) return;
  const next = [...pluginNodeSpecs];
  for (const spec of specs) {
    if (spec.origin.kind !== "plugin" || !spec.origin.plugin_id) continue;
    if (!spec.type.startsWith(`plugin.${spec.origin.plugin_id}.`)) continue;
    const at = next.findIndex((s) => s.type === spec.type);
    if (at >= 0) next[at] = spec;
    else next.push(spec);
  }
  pluginNodeSpecs = next;
}

/** 注销某插件的节点类型（卸载/禁用）；不传 `pluginId` 则清空全部插件注册项。 */
export function unregisterBlueprintNodeSpecs(pluginId?: string): void {
  pluginNodeSpecs = pluginId
    ? pluginNodeSpecs.filter((s) => s.origin.plugin_id !== pluginId)
    : [];
}

/** 当前已登记的插件节点类型定义。 */
export function registeredPluginNodeSpecs(): readonly BlueprintNodeSpec[] {
  return pluginNodeSpecs;
}

/** 全部节点类型定义（宿主内置 12 种 + 插件注册项）。 */
export function allNodeSpecs(): readonly BlueprintNodeSpec[] {
  return pluginNodeSpecs.length === 0
    ? BLUEPRINT_NODE_REGISTRY
    : [...BLUEPRINT_NODE_REGISTRY, ...pluginNodeSpecs];
}

/** 取某类型的定义；**未注册**返回 `undefined`（插件缺失时的「未接通」入口）。 */
export function nodeSpecOrNull(type: BlueprintNodeType): BlueprintNodeSpec | undefined {
  return (
    BLUEPRINT_NODE_REGISTRY.find((s) => s.type === type) ??
    pluginNodeSpecs.find((s) => s.type === type)
  );
}

/** 取某类型的定义；未注册即抛（仅用于"注册是前置不变量"的上下文）。 */
export function blueprintNodeSpec(type: BlueprintNodeType): BlueprintNodeSpec {
  const spec = nodeSpecOrNull(type);
  if (!spec) throw new Error(`蓝图节点类型未注册: ${type}`);
  return spec;
}

/** 该类型当前是否有注册项（内置或插件）。 */
export function hasNodeSpec(type: BlueprintNodeType): boolean {
  return nodeSpecOrNull(type) !== undefined;
}

/** 解析类型的校验策略（缺省 `DEFAULT_NODE_SEVERITY`）。 */
export function resolveNodeSeverity(spec: BlueprintNodeSpec): BlueprintNodeSeverity {
  return spec.severity ?? DEFAULT_NODE_SEVERITY;
}

/** 解析类型的引擎语义（缺省由 `role` 推导：`logic` → `condition`，其余 → `structural`）。 */
export function resolveEvaluationRole(spec: BlueprintNodeSpec): BlueprintEvaluationRole {
  if (spec.evaluationRole) return spec.evaluationRole;
  return spec.role === "logic" ? "condition" : "structural";
}

/**
 * 解析类型的端口（`ports` 未声明时**由定义表推导**）。
 *
 * 推导与 Rust `blueprint_registry::derive_ports` **逐项一致**，因此内置 12 种的行为
 * 与 RFC 0010 之前完全相同（由 `pnpm check:blueprint-nodes` 断言）。
 */
export function resolveNodePorts(spec: BlueprintNodeSpec): BlueprintPortSpec[] {
  if (spec.ports && spec.ports.length > 0) return [...spec.ports];
  const role = resolveEvaluationRole(spec);
  const out: BlueprintPortSpec[] = [];
  const push = (id: string, side: "in" | "out", edge: BlueprintEdgeKind) =>
    out.push({ id, side, edge });
  const children = [...spec.children];
  const hasParents = spec.parents.length > 0;
  // 判据一律用「**包含**某个子类型」而不是「恰好只有一个该子类型」：后者是
  // 早期只有 10 种节点时的写法（那时类目只有一个 `object` 子级），一旦给类目加上
  // `subclass` 子级就会**静默丢掉 `on` 端口**（画布上"类目 → 操作"再也连不出来）。
  // 现在两条轴并存（`class ⊃ {subclass, object}`），必须按"包含"判定。
  const isPanelLike = children.includes("class");
  const isObjectParent = children.includes("object");
  const isObjectLike = hasParents && children.length === 0;
  // 「可作规则源」（`on` 出边）的结构类型 = 面板 / 类目 / 子类 / 标记 / 对象，
  // 与 `apps/desktop/src/app_ui/panels/blueprintPorts.ts` 的 `RULE_EDGE_SOURCES.on` 同集合。
  //
  // ⚠️ v3（`class ⊃ object ⊃ mark`）回归修正：`object` 有了 `mark` 子级之后**不再是叶子**，
  // 若仍然只按"叶子"判定，`object` 会**静默丢掉 `on` 输出口**——画布上「对象 → 操作」
  // 连不出来、默认蓝图的 `object --on--> event` 也无法重放（与 :510-513 记的旧回归同源：
  // 判据必须按语义集合，不能按"当下恰好长什么样"）。故显式把 `mark` 子级并入判据。
  const isRuleSource =
    isPanelLike || isObjectParent || isObjectLike || children.includes("mark");

  if (role === "structural") {
    if (hasParents) push(isPanelLike ? "in" : "contains", "in", "contains");
    if (children.length > 0) push("contains", "out", "contains");
    if (isPanelLike) push("memberOf", "out", "memberOf");
    if (isRuleSource) push("on", "out", "on");
  } else if (role === "trigger") {
    push("on", "in", "on");
    push("fires", "out", "fires");
  } else if (role === "condition") {
    push("fires", "in", "fires");
    push("guards", "out", "guards");
  } else {
    // action：唯一输入口 `in`（状态节点由操作/条件连入）。
    push("in", "in", "fires");
  }
  return out;
}

/** 该类型是否是结构节点（参与 `contains` 层级）；未注册 = 不参与（未接通）。 */
export function isStructuralNode(type: BlueprintNodeType): boolean {
  const spec = nodeSpecOrNull(type);
  return spec !== undefined && spec.role !== "logic";
}

/** 该类型是否可带 `children`（结构父）。 */
export function nodeCanBeParent(type: BlueprintNodeType): boolean {
  return (nodeSpecOrNull(type)?.children.length ?? 0) > 0;
}

/** `parent --contains--> child` 是否合法。 */
export function containmentAllows(parent: BlueprintNodeType, child: BlueprintNodeType): boolean {
  return nodeSpecOrNull(parent)?.children.includes(child) ?? false;
}

/** 结构父候选（无结构父 = 逻辑节点）；未注册 = 无结构父。 */
export function structuralParentsOf(child: BlueprintNodeType): readonly BlueprintNodeType[] {
  return nodeSpecOrNull(child)?.parents ?? [];
}

/** 该类型的引用字段（如 `control` / `class` / `target`）规格。 */
export function refFieldOf(type: BlueprintNodeType): BlueprintFieldSpec | undefined {
  return nodeSpecOrNull(type)?.fields.find((f) => f.type === "ref" || f.type === "refArray");
}

/** 引用字段的目标类型白名单（空数组 = 不限制）。 */
export function refTargetsOf(type: BlueprintNodeType, field: string): BlueprintRefTargets {
  const spec = nodeSpecOrNull(type)?.fields.find((f) => f.name === field);
  return (spec?.values as BlueprintRefTargets | undefined) ?? [];
}

/** 该类型是否允许某 `trigger`（仅事件节点有事件）。 */
export function nodeAllowsTrigger(type: BlueprintNodeType, trigger: BlueprintTrigger): boolean {
  return nodeSpecOrNull(type)?.events.includes(trigger) ?? false;
}

/**
 * 同一「对象 + 触发」下**互斥**的操作对（节点标准第 6 节的「多状态冲突」规则）。
 *
 * 与 `blueprintConflicts.ts` 的判定、Rust `blueprint_validate::mutually_exclusive` 三者同源；
 * 文档、编辑器提示与后端报错都引用这一份清单，避免口径漂移。
 */
export const MUTUALLY_EXCLUSIVE_OPS: readonly (readonly [BlueprintActionOp, BlueprintActionOp])[] = [
  ["show", "hide"],
  ["show", "toggle"],
  ["collapse", "expand"],
  ["navigate", "navigate"],
] as const;

/** 表示"让目标可见"的操作（互斥组多成员同时显示的判定用）。 */
export const VISIBLE_OPS: readonly BlueprintActionOp[] = ["show", "toggle"] as const;

/** 该类型的必备字段名（`required` 且不是"缺失即软告警"的引用型）。 */
export function hardRequiredFields(type: BlueprintNodeType): readonly string[] {
  return (nodeSpecOrNull(type)?.fields ?? [])
    .filter((f) => f.required && !f.softWhenMissing)
    .map((f) => f.name);
}

/** 该类型所有字段名（属性面板与 JSON 视图共用）。 */
export function nodeFieldNames(type: BlueprintNodeType): readonly string[] {
  return (nodeSpecOrNull(type)?.fields ?? []).map((f) => f.name);
}

/** 宿主内置节点类型清单（顺序与 `BLUEPRINT_BUILTIN_NODE_TYPES` 一致，供自检脚本比对）。 */
export const BLUEPRINT_NODE_TYPE_NAMES: readonly string[] = BLUEPRINT_NODE_REGISTRY.map(
  (s) => s.type,
);

/** 全部节点类型清单（内置 + 插件注册项，供自检脚本比对）。 */
export function allNodeTypeNames(): readonly string[] {
  return allNodeSpecs().map((s) => s.type);
}

/** 枚举取值表的完整清单（供自检脚本与文档比对）。 */
export interface BlueprintValueDomains {
  nodeTypes: readonly BlueprintNodeType[];
  triggers: readonly BlueprintTrigger[];
  actions: readonly BlueprintActionOp[];
  groupModes: readonly BlueprintGroupMode[];
  mediaTypes: readonly BlueprintMediaType[];
  tokenLevels: readonly TokenLevel[];
  anchors: readonly OverlayAnchor[];
}

/** 取值域汇总（文档第 2 节字段表 + 第 5 节条件表达式之外的枚举）。 */
export const BLUEPRINT_VALUE_DOMAINS: BlueprintValueDomains = {
  nodeTypes: BLUEPRINT_BUILTIN_NODE_TYPES,
  triggers: BLUEPRINT_TRIGGERS,
  actions: BLUEPRINT_ACTION_OPS,
  groupModes: BLUEPRINT_GROUP_MODES,
  mediaTypes: BLUEPRINT_MEDIA_TYPES,
  tokenLevels: TOKEN_LEVELS,
  anchors: OVERLAY_ANCHORS,
};

/** 结构父候选全集（文档第 2 节「可作为 contains 的父」一列的去重并集）。 */
export const BLUEPRINT_STRUCTURAL_CHILD_TYPES: readonly BlueprintNodeType[] = STRUCT_ANY.filter(
  (type) => structuralParentsOf(type).length > 0,
) as readonly BlueprintNodeType[];

/**
 * **有类目**的面板各自的类目类型域（面板标准第 5.1 节；2026-10-10 加入图书预览，
 * 2026-11-01 / D135 加入相册与源）。
 *
 * 这张表只服务于**编辑器**：属性面板的「类型」下拉候选按面板收窄
 * （[`classMediaTypesForPanel`]），工厂的缺省值取该分域的**首项**
 * （[`defaultClassFieldsForPanel`]）。没有它就是"任何面板下新建的类目都默认 `image`"——
 * 在图书预览（文本面板）下会直接建出一个**图像**类目，用户得手动改两个下拉框；
 * 在相册 / 源面板下更是**建出一个对方根本不认识的类型**（用户口径：*"所有选项面板都是
 * 反向读取的，源的面板的类目就不能出现媒体预览面板的类目的图像、视频、音频"*）。
 *
 * 它与面板注册表的 `hasClass` **不是一回事**：`hasClass` 说"能不能挂类目"，
 * 本表说"挂上去能用哪些类型、缺省是哪个"。两处的面板集合必须一致
 * （都由 `pnpm check:panels` 断言）。
 *
 * 取值域**必须穷举该面板支持的类目类型**（属性面板的候选就是这份；漏一项 = 下拉里少一项）：
 * - `media` → 图像 / 视频 / 音频：媒体预览只列这三类条目（不用 `text` / `pdf`，
 *   那是图书预览的领域）；
 * - `bookpreview` → 文本 / PDF（这两类是它唯一的取数口径）；
 * - `albums` → 相册：面板条目就是相册；
 * - `sources` → 源：面板条目就是源目录。
 *
 * **`unlimited`（首项）/ `empty`（末项）在每个分域里都在（D136）**：它们不是"某种媒体类型"，
 * 而是**两端的语义档位**（匹配一切 / 排除全部），因此对任何面板都成立——放在首尾是为了让
 * 下拉一眼看出"最粗 → 具体 → 最窄"的梯度。
 *
 * ⚠️ **候选顺序 ≠ 缺省值**：这张表的首项是 `unlimited`，而新建类目的缺省值是
 * [`PANEL_CLASS_MEDIA_TYPE_DEFAULTS`]（`image` / `text` / `album` / `source`）。
 * 两者**刻意分成两张表**：若让缺省 = 分域首项，D136 一加 `unlimited` 就会把所有面板的
 * 新建类目缺省悄悄变成"无限制"——那是"扩大候选"顺带改了行为，属静默回归。
 */
export const PANEL_CLASS_MEDIA_TYPE_DOMAINS: Readonly<
  Record<string, readonly BlueprintMediaType[]>
> = {
  media: ["unlimited", "image", "video", "audio", "empty"],
  bookpreview: ["unlimited", "text", "pdf", "empty"],
  albums: ["unlimited", "album", "empty"],
  sources: ["unlimited", "source", "empty"],
  // 程序预览：类目可选「无限制 / 程序 / 空」（默认仍为 `unlimited`）。
  // 与 Rust `class_media_types_for_panel("programpreview")` 的
  // `PANEL_CLASS_TYPES_PROGRAMPREVIEW` **逐项一致（含顺序）**。
  programpreview: ["unlimited", "program", "empty"],
  mangapreview: ["unlimited", "folder", "archive", "pdf", "empty"],
  mangaprofile: ["unlimited", "button", "image", "tag", "empty"],
  bookprofile: ["unlimited", "button", "image", "tag", "empty"],
  musicpreview: ["unlimited", "audio", "empty"],
};

/**
 * 各面板**新建类目时的缺省类型**（D136：与候选顺序**分开**维护）。
 *
 * 语义是"用户没动过下拉时落到哪个值"，因此它回答的是**惯例**（哪个类型最常见），
 * 不是"候选里第一个是什么"。两者合并会出事：D136 给候选首项加了 `unlimited`，
 * 若缺省还取首项，四个面板的新建类目会全部变成"无限制"——用户不会察觉，
 * 直到某天发现新建的类目把什么文件都收进来。
 *
 * - `media` → `image`；`bookpreview` → `text`；`albums` → `album`；`sources` → `source`；
 * - **`programpreview` → `unlimited`**（D262）：它的分域只有 `unlimited` / `empty`
 *   两端档位，没有"具体类型"可选。取 `unlimited` 而不是 `empty`：新建一个类目的
 *   缺省应当是"什么程序都收"（类目在程序预览里就是**一组程序**），
 *   而 `empty` 会让新建出来的类目**什么都不收**——那是"看起来建成了、实际是空的"。
 * - 未注册 / 无参 → `image`（既有行为，零回归）。
 */
export const PANEL_CLASS_MEDIA_TYPE_DEFAULTS: Readonly<Record<string, BlueprintMediaType>> = {
  media: "image",
  bookpreview: "text",
  albums: "album",
  sources: "source",
  programpreview: "unlimited",
  mangapreview: "unlimited",
  mangaprofile: "button",
  bookprofile: "button",
  musicpreview: "audio",
};

/**
 * 某面板下可用的**类目类型**清单（属性面板下拉候选的来源）。
 *
 * 判定顺序（与 Rust `class_media_types_for_panel` **逐项一致**，新的跨语言镜像点）：
 * 1. 该面板在 [`PANEL_CLASS_MEDIA_TYPE_DOMAINS`] 里 → 返回它的分域（**按定义顺序**）；
 * 2. 未登记（插件面板 / 无参 / 面板无注册项）→ 返回**全量 9 项**。
 *    插件面板的类型域由插件自己声明，宿主**不设限**——收窄错了会把插件面板能用的类型
 *    判成非法；另有"面板当前无注册项"（插件未安装）时也无从判定，按未接通处理。
 *
 * **`control` 缺失/指向已删节点时不要拿它来判死数据**：调用方拿不到 `panel_id` 时传
 * `undefined` → 全量候选，已选值原样保留（D135：「缺失不得绑架用户数据」）。
 */
export function classMediaTypesForPanel(
  panelId: string | undefined,
): readonly BlueprintMediaType[] {
  const domain = panelId ? PANEL_CLASS_MEDIA_TYPE_DOMAINS[panelId] : undefined;
  return domain ?? BLUEPRINT_MEDIA_TYPES;
}

/**
 * 某面板下新增类目时的**缺省 `media_type`**（D136：取 [`PANEL_CLASS_MEDIA_TYPE_DEFAULTS`]，
 * **不是**分域首项——见那张表里"候选顺序 ≠ 缺省值"的说明）。
 *
 * 类目**只**有 `media_type`（细分是 `subclass` 节点的事，见 `defaultSubclassFormatFor`）。
 */
export function defaultClassFieldsForPanel(panelId: string | undefined): {
  media_type: BlueprintMediaType;
} {
  return { media_type: PANEL_CLASS_MEDIA_TYPE_DEFAULTS[panelId ?? ""] ?? "image" };
}

/**
 * 各面板**缺省**类目类型的扁平快照（D136 起指向 [`PANEL_CLASS_MEDIA_TYPE_DEFAULTS`]）。
 *
 * 保留这个旧导出是为了让既有引用（面板 ↔ 缺省一致性断言、文档对照）继续按
 * "面板 → 一个缺省值"看待；**权威是 [`PANEL_CLASS_MEDIA_TYPE_DEFAULTS`]**，
 * 本表与它同源，不再由分域首项派生（D135 期间曾由分域首项派生——
 * 那在 D136 加入 `unlimited` 首项后会让缺省全部漂成 `unlimited`）。
 */
export const PANEL_CLASS_MEDIA_TYPES: Readonly<Record<string, BlueprintMediaType>> =
  PANEL_CLASS_MEDIA_TYPE_DEFAULTS;

/**
 * 某**类目**下新增子类时的缺省 `format`：取该类目媒体类型分域里的第一个取值。
 *
 * 该类目没有子类取值域（如 `image`）时返回空串——调用方据此**拒绝建子类**
 * （而不是建出一个必然被校验拒绝的节点）。
 */
export function defaultSubclassFormatFor(mediaType: string | undefined): string {
  return subclassFormatsFor(mediaType ?? "")[0] ?? "";
}
