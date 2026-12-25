/**
 * 蓝图运行时引擎（RFC 0007 决策 3 / D29 / D48 / D50 / D51）。
 *
 * 职责：加载当前生效蓝图（仓库默认或内置默认），订阅 UI 事件（单击/双击/选中），
 * 按图求值（fires/guards DAG）→ 输出 dockview 操作序列（面板显隐 + 组收起/展开 +
 * 界面跳转 + 浮层显隐），由外部注入的 Executor 执行。
 *
 * 求值语义：
 * - **只求值"当前层"**（D51）：非当前层的事件不参与匹配（那些页面没在显示）；
 * - 事件节点按 trigger + target（类/对象）匹配 dispatch 上报的目标；
 * - 沿 fires/guards 边按 order 升序执行；条件为真才继续；
 * - 互斥组不自动隐藏成员：同 dockview 组的成员共享显示区域，标签激活天然保证
 *   同一时间仅一个激活；跨 dockview 组的成员不做自动隐藏/收缩（避免破坏用户布局），
 *   如需隐藏/收起请用显式 hide/collapse 动作；
 * - `navigate`（D48）= 切换到目标界面（层），幂等（已在该层无操作）；
 * - `show`/`hide`/`toggle` 指向**浮层**（D50，容器）时，驱动浮层内容（它 contains 的
 *   面板控件）以**浮动**方式显示/隐藏，并把「容器期望可见态 + 外观档位 + 内容面板」
 *   交给宿主渲染容器本身（圆角/阴影/标签隐藏/叠放）；
 * - 幂等：重复触发不产生额外副作用（show 已存在面板 = 激活）。
 *
 * 组收起/拉伸（collapse/expand）与隐藏方向（hide_direction）的 dockview 映射属于
 * 实现期开放点（RFC 0007）：本引擎把组收起翻译为对其成员面板的最小化/恢复操作，
 * 具体尺寸策略由 Executor 决定。
 */

import type {
  BlueprintActionOp,
  BlueprintEdge,
  BlueprintGraph,
  BlueprintNode,
  BlueprintTargetRef,
  BlueprintTrigger,
  HideDirectionAxis,
  OverlayAppearance,
} from "@hamster-pouch/config";
import {
  DEFAULT_OVERLAY_ANCHOR,
  nodeLayerKey,
  parseBlueprintDocument,
  resolveOverlayAppearance,
  resolveOverlaySize,
} from "@hamster-pouch/config";

/**
 * 浮层容器交给宿主渲染的**请求**（D50）。
 *
 * 引擎掌握"哪些面板属于这个浮层"与"外观档位"，宿主掌握 dockview 与设计 token；
 * 因此一次请求把两者都给宿主：`panelIds` 用来找到内容面板所在的浮动窗口，
 * `appearance` 是档位（宿主按 `packages/ui` 的 token 落成像素）。
 */
export interface OverlayHostRequest {
  /** 浮层节点 key（宿主用它登记/取回容器装饰）。 */
  key: string;
  /** 容器期望可见态（`visible` 字段只是初始值，这里是运行时结论）。 */
  visible: boolean;
  /** 该浮层 `contains` 的内容面板 id（含经标签组间接包含）。 */
  panelIds: string[];
  /** 容器外观档位（圆角/阴影/标签隐藏/叠放高度）。 */
  appearance: OverlayAppearance;
}

/** 引擎对外执行器（由应用装配层注入，与 dockview/媒体命令解耦）。 */
export interface BlueprintExecutor {
  /** 显示控件：已存在则激活，不存在则按浮动创建。 */
  showPanel: (panelId: string, floating: boolean) => void;
  /** 隐藏控件：**收起至最小尺寸**（正文 6px、标签条保留，RFC 0007 决策 3，不是关闭）。 */
  hidePanel: (panelId: string) => void;
  /** 切换控件显隐（取反：不存在则显示、已存在则关闭）。 */
  togglePanel: (panelId: string, floating: boolean) => void;
  /** 收起组：把组内成员面板最小化至最小尺寸（标签条保留，D25）；`absorb` 指定释放空间让给谁（D29）。 */
  collapsePanels: (
    panelIds: string[],
    absorb?: BlueprintCollapseAbsorb,
  ) => void;
  /** 展开组：恢复成员面板尺寸。 */
  expandPanels: (panelIds: string[]) => void;
  /**
   * 播放文件（action payload { play: true } 联动）。
   *
   * `targetPanelId` 优先决定落到哪个播放器面板（`player` / `music`），
   * 缺省时再按 `mediaType` 回退：音频进音乐播放器，其余进媒体播放器。
   */
  playFile: (fileId: string, mediaType?: string, targetPanelId?: string) => void;
  /** 界面跳转（D48）：切换到目标层（页面）；执行方负责持久化当前层并套用其布局。 */
  navigateLayer: (layerKey: string) => void;
  /**
   * 浮层内容面板的显示（D50，容器语义）：
   * 与普通 `showPanel` 的区别是**必须浮动**——浮层是浮在布局之上的一层，
   * 因此已停靠的面板要移入浮动组、不存在则按浮动创建，并按蓝图的定位与尺寸摆好。
   * 定位换算需要"界面内容区"的实际像素尺寸，属宿主知识，因此由执行器完成
   * （引擎只把蓝图里的锚点/偏移/尺寸原样传下去）。
   */
  showOverlayPanel: (
    panelId: string,
    box: {
      width: number;
      height: number;
      anchor: string;
      offsetX: number;
      offsetY: number;
    },
  ) => void;
  /**
   * 浮层**容器**的显隐与外观（D50）：`key` = 浮层节点 key（2026-09 取消「浮动控件」，
   * 不再有绑定 id）。引擎已按浮动面板显示/隐藏浮层**内容**；宿主据此渲染容器本身
   * （圆角/阴影/标签隐藏/叠放层级），并带上属于该浮层的内容面板。
   */
  applyOverlay: (request: OverlayHostRequest) => void;
  /**
   * **带载荷打开某个面板**（`open` 动作，D268）。
   *
   * 与 `showPanel` 的区别：那个是"显隐一个已经在图上的控件"（按节点解析出 panel_id），
   * 这个是"按**面板 id**直接打开"——`open` 的全部语义就在 `payload.panel` 上，
   * 不需要图上存在对应的控件节点。
   *
   * 宿主实现应当复用 `focusPanel`（已存在则激活、不存在则按需创建），
   * 因此它**不会**因为"默认图上没有这个面板"而失败。
   */
  openPanel: (panelId: string) => void;
  /**
   * **启动一个已登记的程序**（`open` 动作 + `payload.launch: true`，D268）。
   *
   * ⚠️ **安全边界**：执行器只能拿 `fileId` 去调 `program.launch`——
   * **绝不**把 `resolvedPath` 或任何路径回传到蓝图文档里。
   *
   * 理由：蓝图是**用户可编辑的文档**，若 `open` 的载荷能表达路径，
   * 那它就变成绕过 `program.launch` 三道校验（只启动库里的值 / canonicalize 后仍在
   * 程序根下 / `hidden_command` + `arg`）的一条通道。这里刻意只留 `fileId`。
   */
  openProgram: (fileId: string) => void;
}

/** dispatch 入参（单击/双击/选中变化 + 目标条目）。 */
export interface BlueprintDispatchInput {
  trigger: BlueprintTrigger;
  target: BlueprintTargetRef;
  /** 条件求值上下文（rating / has_tag 用；缺省按 false 处理）。 */
  context?: { rating?: number; tags?: string[] };
}

/**
 * `collapse` 动作的隐藏方向（D29）：轴向，或 `toward:<组>` 已由引擎解析为
 * 目标组成员面板 id 列表（引擎持有图，执行器持有 dockview，各解析各自能解析的一半）。
 */
export interface BlueprintCollapseAbsorb {
  direction?: HideDirectionAxis;
  towardPanelIds?: string[];
}

const SCOPE_FOR_TRIGGER: Record<BlueprintTrigger, string> = {
  click: "clicked",
  double_click: "double_clicked",
  selection_change: "selected",
};

/** 蓝图运行时引擎实现。 */
export class BlueprintEngine {
  private graph: BlueprintGraph | null = null;
  private executor: BlueprintExecutor | null = null;
  /** 图索引缓存：随 `setGraph` 重建，将运行时查找从 O(N) 降为 O(1)。 */
  private nodeByKey = new Map<string, BlueprintNode>();
  private outEdgesByFrom = new Map<string, BlueprintEdge[]>();
  private inEdgesByTo = new Map<string, BlueprintEdge[]>();
  /** 当前层（D51/D54）：只求值该层的事件；null = 不限层（单层兜底文档）。 */
  private layer: string | null = null;
  /** 浮层期望可见态（`visible` 只是初始值；`toggle` 需要运行时当前态）。 */
  private readonly overlayState = new Map<string, boolean>();
  /**
   * 组收起态记忆（`toggle` 指向标签组时需要"当前态"才能取反；
   * `collapse`/`expand` 会同步它，避免 toggle 与显式动作互相打架）。
   */
  private readonly groupCollapsed = new Map<string, boolean>();

  /**
   * 清空浮层"已应用"记忆。
   *
   * **套用布局（`dv.fromJSON`）会重建整个 dockview 内容**，浮动面板随之消失，
   * 此时旧记忆会让 `applyOverlayDefaults` 误判为"已在目标状态"而不再重显
   * （真实缺陷：`visible: true` 的浮层内容在启动时先被显示、又被随后套用的布局抹掉，之后再不出现）。
   * 与 `resetLayoutReconcileState()` 同理：布局基准已变，旧记忆失效。
   */
  resetOverlayState(): void {
    this.overlayState.clear();
  }
  /** 诊断日志回调（应用装配层注入；null = 不记录）。 */
  private logger: ((message: string) => void) | null = null;

  /** 注入诊断日志回调（用于打包运行下排查"某操作为何仍有/没有联动"）。 */
  setLogger(logger: ((message: string) => void) | null): void {
    this.logger = logger;
  }

  private log(message: string): void {
    this.logger?.(message);
  }

  /** 注入执行器（应用装配层调用）。 */
  setExecutor(executor: BlueprintExecutor | null): void {
    this.executor = executor;
  }

  /** 设置当前层（D51/D54）：只求值该层的事件。 */
  setLayer(layerKey: string | null): void {
    this.layer = layerKey;
    this.log(`[engine] setLayer ${layerKey ?? "(all)"}`);
  }

  /** 设置当前生效蓝图（仓库默认或内置默认；null = 无蓝图）。 */
  setGraph(graph: BlueprintGraph | null): void {
    this.graph = graph;
    this.groupCollapsed.clear();
    if (!graph) {
      this.overlayState.clear();
    }
    this.nodeByKey.clear();
    this.outEdgesByFrom.clear();
    this.inEdgesByTo.clear();
    if (graph) {
      for (const n of graph.nodes) {
        this.nodeByKey.set(n.key, n);
      }
      for (const e of graph.edges) {
        let out = this.outEdgesByFrom.get(e.from);
        if (!out) {
          out = [];
          this.outEdgesByFrom.set(e.from, out);
        }
        out.push(e);
        let inc = this.inEdgesByTo.get(e.to);
        if (!inc) {
          inc = [];
          this.inEdgesByTo.set(e.to, inc);
        }
        inc.push(e);
      }
    }
    this.log(
      `[engine] setGraph nodes=${graph?.nodes.length ?? "null"} edges=${graph?.edges.length ?? "-"} layers=${
        graph?.layers?.length ?? 0
      } events=${
        graph
          ? graph.nodes
              .filter((n) => n.type === "event")
              .map((n) => `${n.key}:${n.trigger ?? "-"}`)
              .join("|") || "(none)"
          : "-"
      }`,
    );
  }

  /** 事件分发入口：按 trigger + target 匹配**当前层**的事件节点并求值。 */
  dispatch(input: BlueprintDispatchInput): void {
    const graph = this.graph;
    const executor = this.executor;
    if (!graph || !executor) {
      this.log(
        `[engine] dispatch ${input.trigger}/${input.target.mediaType ?? "-"} → 跳过（graph=${!!graph} executor=${!!executor}）`,
      );
      return;
    }
    const scope = input.target.scope ?? SCOPE_FOR_TRIGGER[input.trigger];
    const events = graph.nodes.filter(
      (n) =>
        n.type === "event" &&
        this.inCurrentLayer(graph, n) &&
        n.trigger === input.trigger &&
        this.eventMatches(n, input.target, scope, graph),
    );
    this.log(
      `[engine] dispatch ${input.trigger}/${input.target.mediaType ?? "-"} layer=${this.layer ?? "(all)"} → 命中事件=[${
        events.map((e) => e.key).join(", ") || "无"
      }]`,
    );
    for (const ev of events) {
      this.evalChain(ev.key, new Set<string>(), graph, input);
    }
  }

  /** 节点是否属于当前层（D51：非当前层的事件不参与求值）。 */
  private inCurrentLayer(graph: BlueprintGraph, node: BlueprintNode): boolean {
    if (!this.layer) {
      return true;
    }
    return nodeLayerKey(graph, node) === this.layer;
  }

  private findNode(graph: BlueprintGraph, key: string): BlueprintNode | undefined {
    if (graph === this.graph) {
      return this.nodeByKey.get(key);
    }
    return graph.nodes.find((n) => n.key === key);
  }

  private edgesFrom(graph: BlueprintGraph, key: string): readonly BlueprintEdge[] {
    if (graph === this.graph) {
      return this.outEdgesByFrom.get(key) ?? [];
    }
    return graph.edges.filter((e) => e.from === key);
  }

  private edgesTo(graph: BlueprintGraph, key: string): readonly BlueprintEdge[] {
    if (graph === this.graph) {
      return this.inEdgesByTo.get(key) ?? [];
    }
    return graph.edges.filter((e) => e.to === key);
  }

  /** 事件 target（控件/类/对象）与上报目标是否匹配。 */
  private eventMatches(
    event: BlueprintNode,
    target: BlueprintTargetRef,
    scope: string,
    graph: BlueprintGraph,
  ): boolean {
    // 规则三元组：对象 → 操作 → 状态。操作节点的对象来源 = on 入边（优先），
    // 兼容旧图回退 target 字段。
    const objectKeys = this.edgesTo(graph, event.key)
      .filter((e) => e.kind === "on")
      .map((e) => e.from);
    const candidates =
      objectKeys.length > 0
        ? objectKeys.map((k) => this.findNode(graph, k))
        : event.target
          ? [this.findNode(graph, event.target)]
          : [];
    return candidates.some(
      (node) => node && this.objectNodeMatches(node, target, scope, graph),
    );
  }

  /** 对象节点（控件/类/对象）是否命中上报目标。 */
  private objectNodeMatches(
    node: BlueprintNode,
    target: BlueprintTargetRef,
    scope: string,
    graph: BlueprintGraph,
  ): boolean {
    if (node.type === "control") {
      // 对象 = 面板本身（面板级操作）：带媒体类型的上报不命中。
      if (target.mediaType) {
        return false;
      }
      // **控件事件上报**（带 panelId，控件标准第 6 节 / D63）只命中声明了同一个
      // `panel_id` 的节点；**不带** panelId 的上报（媒体条目链路）保持既有行为，
      // 既有蓝图因此零回归。`controlId` 刻意不参与匹配（见 `BlueprintTargetRef`）。
      if (target.panelId === undefined) {
        return true;
      }
      return node.panel_id === target.panelId;
    }
    if (node.type === "class") {
      // 上报方若带 panelId，则类目必须归属于同一面板（防止跨面板同名类目串线）。
      if (target.panelId !== undefined) {
        const controlNode = node.control
          ? this.findNode(graph, node.control)
          : undefined;
        if (
          controlNode?.type === "control" &&
          controlNode.panel_id &&
          controlNode.panel_id !== target.panelId
        ) {
          return false;
        }
      }
      // **两端的语义档位（D136）**：
      // - `unlimited`（无限制）**匹配一切媒体类型**——跳过类型比较，任何上报都算命中；
      // - `empty`（空）**排除全部**——直接不命中（用于"暂时停用这条类目链"：
      //   不删节点、不破坏连线，只把命中集清空）。
      // 其余取值保持精确比较（`album` / `source` 与各自面板上报的枚举同名，故仍走精确比较）。
      if (node.media_type === "empty") {
        return false;
      }
      if (node.media_type !== "unlimited" && node.media_type !== target.mediaType) {
        return false;
      }
      // **子类优先（用户口径）**：子类是类目的**子集**，只负责一种情况。因此当该类目下
      // 已经有覆盖该细分的子类节点时，**类目链路的无子类分支自动排除这一情况**——
      // 否则同一份交互会同时命中「类目 → 对象 → 操作 → 状态」与
      // 「类目 → 子类 → 对象 → 操作 → 状态」两条链，产生互相打架的状态。
      // 未被任何子类覆盖的细分（或没有细分的条目）仍由类目链路负责。
      // **`unlimited` 类目同样遵守这条**（用户口径 D136）：否则"无限制"会连带把
      // 已被子类认领的细分也吞掉，子类链就永远轮不到。
      return !this.subclassClaimsFormat(graph, node.key, target.format);
    }
    if (node.type === "subclass") {
      // 子类（D102）：命中判据是它自己的 `format` 与上报的细分一致；
      // 所属类目的媒体类型不在这里重复判定——子类**从属于**类目，上报方保证了
      // `mediaType` 与 `format` 同源（`bookDispatchTarget`）。
      return node.format !== undefined && node.format === target.format;
    }
    if (node.type === "mark") {
      // 第一段：标记是**集合**——上报的 `marks` 里含它即命中。这一轴与类目/子类**正交**，
      // 因此**不看** `mediaType`：一个被标为 `manga` 的 zip 与一本被标为 `manga` 的 epub
      // 都该命中同一个「漫画」规则（这正是"可交叉"的含义，D102）。
      if (node.mark === undefined || !(target.marks ?? []).includes(node.mark)) {
        return false;
      }
      // 第二段（v3：`class ⊃ object ⊃ mark`，契约 task-4 §3）：**标记只对它所属的那个
      // 对象生效**——用户口径「标记是对单个对象的分类」。因此光有标记命中不够，父对象
      // （`node.object`）也必须命中；否则给某个对象打的标记会连带命中挂在别的对象下、
      // 恰好同名的标记链（D136 时代标记挂类目之下、与对象无关，故只需第一段）。
      // ⚠️ 这里只判父是否存在，不额外判 `parent.type === "object"`：指向存在但类型不对
      // 由校验层判硬错误（task-4 §2），引擎按契约原样走递归。
      const parentKey = node.object;
      const parent = parentKey
        ? this.findNode(graph, parentKey)
        : undefined;
      if (!parent) {
        return false;
      }
      return this.objectNodeMatches(parent, target, scope, graph);
    }
    if (node.type === "object") {
      // `scope` 既可以是三个交互关键字（clicked / double_clicked / selected），
      // 也可以是**具体 file_id**（RFC 0007 决策 1）：后者只对上报的那个文件生效。
      const scopeMatches =
        !node.scope ||
        node.scope === scope ||
        (target.fileId !== undefined && node.scope === target.fileId);
      if (!scopeMatches) {
        return false;
      }
      // 对象的**两条正交轴**（类目 / 子类）：按实际声明的那一条判定。
      // 两者互斥（同时声明是硬错误，由校验拒绝），因此这里取第一个非空的。
      // **v3 起 `mark_ref` 不再参与匹配**（契约 task-4 §3）：标记方向反过来了
      // （标记挂对象之下，见上面 `mark` 分支），旧文档里残留的 `mark_ref` 由迁移改形，
      // 残留值按「未接通」软告警处理——这里若还当第三条轴用，会把本应不命中的旧对象
      // 重新接活，等于绕过迁移。
      const parentKey = node.class ?? node.subclass;
      const parent = parentKey
        ? this.findNode(graph, parentKey)
        : undefined;
      if (!parent) {
        return false;
      }
      return this.objectNodeMatches(parent, target, scope, graph);
    }
    return false;
  }

  /**
   * 该类目下是否有**子类节点**覆盖了上报的细分（`format`）。
   *
   * 用户口径：「子类是类目的细分，只负责一种情况，当有子类蓝图链路时，类目中无子类的
   * 链路就自动排除子类的情况，因为子类被定义了情况」。因此类目链路的匹配判据是
   * **该类目减去已被子类认领的细分**：`text` 类目下建了 `txt` 子类后，`txt` 条目
   * 只走子类链路，类目链路上的规则不再对它生效；`epub` / `md`（没有对应子类）仍走类目链路。
   *
   * 判据是**结构从属**（子类的 `subclass` 字段或 `class --contains--> subclass` 边指向该类目），
   * 与画布连线、属性面板的引用口径一致。
   */
  private subclassClaimsFormat(
    graph: BlueprintGraph,
    classKey: string,
    format: string | undefined,
  ): boolean {
    if (!format) {
      return false;
    }
    return graph.nodes.some((n) => {
      if (n.type !== "subclass" || n.format !== format) {
        return false;
      }
      if (n.subclass === classKey) {
        return true;
      }
      // 结构从属也可以只由 `contains` 边表达（连线即写字段，但旧图/手工 JSON 可能只有边）。
      return this.edgesFrom(graph, classKey).some(
        (e) => e.kind === "contains" && e.to === n.key,
      );
    });
  }

  /** 沿 fires/guards 边求值（order 升序；条件为真才继续；visited 防环）。 */
  private evalChain(
    fromKey: string,
    visited: Set<string>,
    graph: BlueprintGraph,
    input: BlueprintDispatchInput,
  ): void {
    if (visited.has(fromKey)) {
      return;
    }
    visited.add(fromKey);
    const out = this.edgesFrom(graph, fromKey)
      .filter((e) => e.kind === "fires" || e.kind === "guards")
      .sort((a, b) => a.order - b.order);
    for (const edge of out) {
      const node = this.findNode(graph, edge.to);
      if (!node) {
        continue;
      }
      if (node.type === "condition") {
        if (this.evaluateCondition(node, input)) {
          this.evalChain(node.key, visited, graph, input);
        }
        continue;
      }
      if (node.type === "action") {
        this.executeAction(node, input);
      }
    }
  }

  /** 基础条件求值（RFC 0007 决策 1：media_type / selection / rating / has_tag）。 */
  private evaluateCondition(node: BlueprintNode, input: BlueprintDispatchInput): boolean {
    const tokens = (node.expr ?? "").split(/\s+/);
    if (tokens.length !== 3) {
      return false;
    }
    const [lhs, op, rhs] = tokens;
    switch (lhs) {
      case "media_type":
        // 取值域含 `text`（与类目 `media_type` 同源）。
        return op === "==" && input.target.mediaType === rhs;
      case "selection":
        return op === "!=" && rhs === "empty" && !!input.target.fileId;
      case "rating": {
        if (op !== ">=" || input.context?.rating === undefined) {
          return false;
        }
        const threshold = Number(rhs);
        return Number.isFinite(threshold) && input.context.rating >= threshold;
      }
      case "has_tag": {
        if (op !== "==" || !input.context?.tags) {
          return false;
        }
        return input.context.tags.includes(rhs);
      }
      default:
        return false;
    }
  }

  /** 执行动作：show/hide/toggle（面板控件/浮层）+ collapse/expand（组）+ navigate（界面）+ play 联动。 */
  private executeAction(action: BlueprintNode, input: BlueprintDispatchInput): void {
    const executor = this.executor;
    if (!executor) {
      return;
    }
    const op = action.op as BlueprintActionOp | undefined;
    if (!op || !action.target) {
      return;
    }
    const graph = this.graph;
    if (!graph) {
      return;
    }
    const target = this.findNode(graph, action.target);

    this.log(
      `[engine] 执行动作 ${action.key}: ${op} → ${action.target}${
        action.payload ? ` payload=${JSON.stringify(action.payload)}` : ""
      }`,
    );

    switch (op) {
      case "show": {
        if (target?.type === "overlay") {
          // 浮层（D50，容器）：显示 = 把浮层内容（它 contains 的面板控件）以**浮动**方式显示。
          this.setOverlay(target, true, graph);
          break;
        }
        if (target?.type !== "control" || !target.panel_id) {
          return;
        }
        // 显示目标控件：已存在则激活，不存在则创建。默认以标签方式加入（避免默认
        // 布局被浮窗堆满）；动作 `payload.floating = true` 时浮动创建。
        // 互斥组不在此处自动隐藏其他成员：同 dockview 组的成员共享显示区域，
        // 标签激活天然保证同一时间仅一个激活；跨 dockview 组的成员不做自动
        // 隐藏/收缩（避免破坏用户布局）。如需隐藏/收起请用显式 hide/collapse 动作。
        const floating = (action.payload as { floating?: boolean } | undefined)?.floating === true;
        executor.showPanel(target.panel_id, floating);
        break;
      }
      case "hide": {
        if (target?.type === "overlay") {
          this.setOverlay(target, false, graph);
        } else if (target?.type === "control" && target.panel_id) {
          executor.hidePanel(target.panel_id);
        }
        break;
      }
      case "toggle": {
        if (target?.type === "overlay") {
          this.toggleOverlay(target, graph);
        } else if (target?.type === "control" && target.panel_id) {
          executor.togglePanel(target.panel_id, true);
        } else if (target?.type === "group") {
          // 标签组的 toggle = 收起/展开**取反**（RFC 0007 决策 7：切换→面板控件/标签组）。
          // 取反需要"当前态"，因此按组记忆（显式 collapse/expand 会同步该记忆）。
          const nextCollapsed = !(this.groupCollapsed.get(target.key) ?? false);
          this.groupCollapsed.set(target.key, nextCollapsed);
          const members = this.groupMemberPanelIds(target.key, graph);
          if (members.length > 0) {
            if (nextCollapsed) {
              executor.collapsePanels(members, this.resolveCollapseAbsorb(target, graph));
            } else {
              executor.expandPanels(members);
            }
          }
        }
        break;
      }
      case "collapse": {
        if (target?.type === "group") {
          this.groupCollapsed.set(target.key, true);
          const members = this.groupMemberPanelIds(target.key, graph);
          if (members.length > 0) {
            executor.collapsePanels(members, this.resolveCollapseAbsorb(target, graph));
          }
        }
        break;
      }
      case "expand": {
        if (target?.type === "group") {
          this.groupCollapsed.set(target.key, false);
          const members = this.groupMemberPanelIds(target.key, graph);
          if (members.length > 0) {
            executor.expandPanels(members);
          }
        }
        break;
      }
      case "navigate": {
        // 界面跳转（D48）：目标是界面节点；界面与层 1:1（D51），因此跳转 = 切到该层。
        // 层归属走 `nodeLayerKey`（含单层兜底，D58）：旧/兜底文档的界面节点可以没有 `layer`
        // 字段，直接读裸字段会把这类文档的跳转误判为"未接通"。
        if (target?.type === "interface") {
          const layerKey = nodeLayerKey(graph, target);
          if (this.layer === layerKey) {
            this.log(`[engine] navigate 幂等：已在层 ${layerKey}`);
            break;
          }
          executor.navigateLayer(layerKey);
        }
        break;
      }
      case "open": {
        // **带载荷打开某个面板**（D268）。载荷形状 `{ panel, launch? }`。
        //
        // 与 `show` 的分工：`show` 显隐**图上已有**的控件（按节点→panel_id 解析）；
        // `open` 直接按**面板 id** 打开——程序档案这类"不一定要在默认图上"的面板
        // 因此能被"双击一个程序"打开。
        //
        // 校验已在前端（`validateActionPayload`）与 Rust（`blueprint_validate`）做过，
        // 这里仍做一次**防御性判空**：引擎可能拿到旧文档或手改的 JSON。
        const payload = action.payload as
          | { panel?: string; launch?: boolean }
          | undefined;
        const panelId = payload?.panel;
        if (typeof panelId !== "string" || panelId.length === 0) {
          this.log(`[engine] open 动作 ${action.key} 缺 payload.panel，跳过`);
          break;
        }
        executor.openPanel(panelId);
        // `launch: true` = 再启动一次当前选中的程序（只对程序目标有意义）。
        //
        // ⚠️ 只传 `fileId`：路径由 `program.launch` 从库里取（三道边界不动）。
        // 蓝图文档里**不出现任何路径**，因此这条动作绕不过那三道校验。
        if (payload?.launch === true && input.target.fileId) {
          executor.openProgram(input.target.fileId);
        }
        break;
      }
    }

    // payload.play 联动（显示播放器时同时发起播放，RFC 0007 默认蓝图）。
    const payload = action.payload as { play?: boolean; panel?: string } | undefined;
    if (payload?.play && input.target.fileId) {
      const targetPanelId =
        target?.type === "control"
          ? target.panel_id
          : action.op === "open" && typeof payload.panel === "string"
            ? payload.panel
            : undefined;
      executor.playFile(input.target.fileId, input.target.mediaType, targetPanelId);
    }
  }

  /**
   * 浮层显隐（D50，容器语义 / 2026-09 取消「浮动控件」）：
   * 浮层的内容就是它 `contains` 的**面板控件**（含经标签组间接包含的），
   * 因此 `show` = 把这些面板以浮动方式显示、`hide` = 关闭它们；
   * 同时把「容器期望可见态 + 外观档位 + 属于它的内容面板」一并交给宿主，
   * 由宿主渲染**容器本身**（圆角/阴影/标签隐藏/叠放；像素取 `packages/ui` 的 token）。
   */
  private setOverlay(node: BlueprintNode, visible: boolean, graph: BlueprintGraph): void {
    // 未连接到界面（未接通）时**不允许显示**；隐藏仍然执行，用于断开连接后的收尾。
    if (visible && !this.isOverlayAttached(graph, node)) {
      this.log(`[engine] 浮层 ${node.key} 未连接到界面（未接通）→ 不显示`);
      return;
    }
    this.overlayState.set(node.key, visible);
    const panelIds = this.overlayPanelIds(node.key, graph);
    const size = resolveOverlaySize(node.size);
    const box = {
      width: size.width,
      height: size.height,
      anchor: node.anchor ?? DEFAULT_OVERLAY_ANCHOR,
      offsetX: node.offset_x ?? 0,
      offsetY: node.offset_y ?? 0,
    };
    for (const panelId of panelIds) {
      if (visible) {
        // 浮层 = 浮动层：内容面板以**浮动**方式显示（已停靠的移入浮动组，不存在则浮动创建），
        // 并按蓝图定位/尺寸摆好（尺寸不足最小值时按最小值）。
        this.executor?.showOverlayPanel(panelId, box);
      } else {
        this.executor?.hidePanel(panelId);
      }
    }
    // 容器渲染请求放在内容面板之后：宿主要靠它们已经浮动，才找得到容器元素。
    const appearance = resolveOverlayAppearance(node);
    this.executor?.applyOverlay({ key: node.key, visible, panelIds, appearance });
    this.log(
      `[engine] 浮层 ${node.key} ${visible ? "显示" : "隐藏"}：内容面板=[${panelIds.join(", ") || "（空浮层）"}] ${size.width}×${size.height} @${box.anchor}(${box.offsetX}, ${box.offsetY}) 外观 shadow=${appearance.shadow} radius=${appearance.radius} 标签${appearance.hideLabel ? "隐藏" : "显示"} height=${appearance.height}`,
    );
  }

  /**
   * 按蓝图对账**浮层的初始显隐**（装载/套用布局/切层时调用）。
   *
   * 这是"浮层不会自己出现"缺陷的修复：`visible` 过去只是数据，没有任何一处在装载时应用它。
   * 对账规则（保守，不打扰使用者）：
   * - **未连接到界面**（没有 `界面 --contains--> 浮层`）= 未接通 → 视为"不显示"；
   * - 首次见到某浮层且 `visible === true`（且已连到界面）→ 显示它；
   * - 之前显示过、现在不该显示（蓝图改成不显示，或**连接被断开**）→ 隐藏它；
   * - `visible !== true` 且从未显示过 → **什么都不做**（不去关掉使用者布局里本来就有的面板）。
   */
  applyOverlayDefaults(graph: BlueprintGraph, layerKey: string | null): void {
    for (const node of graph.nodes) {
      if (node.type !== "overlay") {
        continue;
      }
      if (layerKey && nodeLayerKey(graph, node) !== layerKey) {
        continue;
      }
      const attached = this.isOverlayAttached(graph, node);
      const desired = attached && node.visible === true;
      const prev = this.overlayState.get(node.key);
      if (prev === undefined && desired) {
        this.setOverlay(node, true, graph);
      } else if (prev !== undefined && prev !== desired) {
        // 覆盖"蓝图改为不显示"与"**界面断开与浮层的连接**"两种情况：都要收起来。
        this.setOverlay(node, desired, graph);
      }
    }
  }

  /**
   * 浮层是否仍属于该页：必须存在 `界面 --contains--> 浮层`。
   *
   * 断开连接后浮层就是"未接通"（与 hp-core 的 `warnings` 口径一致），
   * 因此既不能显示，也不能响应显隐动作。
   */
  private isOverlayAttached(graph: BlueprintGraph, node: BlueprintNode): boolean {
    return this.edgesTo(graph, node.key).some((e) => {
      if (e.kind !== "contains") {
        return false;
      }
      const from = this.findNode(graph, e.from);
      return from?.type === "interface";
    });
  }

  /** 浮层切换：以引擎记录的期望可见态为准（`visible` 只是初始值）。 */
  private toggleOverlay(node: BlueprintNode, graph: BlueprintGraph): void {
    const current = this.overlayState.get(node.key) ?? node.visible ?? false;
    this.setOverlay(node, !current, graph);
  }

  /** 浮层内容：它 contains 的面板控件（也支持 浮层→标签组→面板控件 的间接包含）。 */
  private overlayPanelIds(overlayKey: string, graph: BlueprintGraph): string[] {
    const ids: string[] = [];
    const seen = new Set<string>();
    const walk = (keys: string[]): void => {
      for (const key of keys) {
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        const node = this.findNode(graph, key);
        if (!node) {
          continue;
        }
        if (node.type === "control") {
          if (node.panel_id) {
            ids.push(node.panel_id);
          }
        } else if (node.type === "group") {
          walk(
            this.edgesFrom(graph, key)
              .filter((e) => e.kind === "contains")
              .map((e) => e.to),
          );
        }
      }
    };
    walk(
      this.edgesFrom(graph, overlayKey)
        .filter((e) => e.kind === "contains")
        .map((e) => e.to),
    );
    return ids;
  }

  /** 标签组内成员控件对应的面板 ID 列表（contains 组→控件；兼容旧 memberOf）。 */
  private groupMemberPanelIds(groupKey: string, graph: BlueprintGraph): string[] {
    const ids: string[] = [];
    const seen = new Set<string>();
    const edges = [
      ...this.edgesFrom(graph, groupKey).filter((e) => e.kind === "contains"),
      ...this.edgesTo(graph, groupKey).filter((e) => e.kind === "memberOf"),
    ];
    for (const edge of edges) {
      const controlKey = edge.kind === "contains" ? edge.to : edge.from;
      if (seen.has(controlKey)) {
        continue;
      }
      seen.add(controlKey);
      const node = this.findNode(graph, controlKey);
      if (node?.type === "control" && node.panel_id) {
        ids.push(node.panel_id);
      }
    }
    return ids;
  }

  /**
   * 把组节点的 `hide_direction` 解析为执行器可消费的吸收指令（D29）：
   * 轴向原样透传；`toward:<groupKey>` 解析为目标组的成员面板 id（执行器据此找 dockview 组）。
   */
  private resolveCollapseAbsorb(
    groupNode: BlueprintNode,
    graph: BlueprintGraph,
  ): BlueprintCollapseAbsorb | undefined {
    const hd = groupNode.hide_direction;
    if (!hd) {
      return undefined;
    }
    if (hd.startsWith("toward:")) {
      const towardKey = hd.slice("toward:".length);
      const towardPanelIds = this.groupMemberPanelIds(towardKey, graph);
      return towardPanelIds.length > 0 ? { towardPanelIds } : undefined;
    }
    return { direction: hd as HideDirectionAxis };
  }

  /**
   * 蓝图图文档解析（**解析层校验**，RFC 0007 决策 6）。
   *
   * 非法文档返回 `null`：调用方（`blueprintRuntime`）据此回退内置默认蓝图并提示用户，
   * 而不是把一个取值域非法的文档直接执行（RFC 0007 决策 3）。
   */
  static parse(json: string): BlueprintGraph | null {
    return parseBlueprintDocument(json);
  }
}

/** 全局单例引擎（应用装配层注入 executor，仓库切换时装载蓝图）。 */
export const blueprintEngine = new BlueprintEngine();
