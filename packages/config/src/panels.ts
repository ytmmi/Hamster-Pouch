/**
 * 面板注册表（RFC 0010 决策 4 / `docs/spec/panel-standard.md`）。
 *
 * 「面板」是 dockview 承载单元与功能边界（蓝图节点枚举 `control`），**可注册**：
 * 宿主内置 17 个 + 插件注册项（`plugin.<plugin_id>.<local_id>`）。它与「控件」
 * （面板**内部**的 26 种宿主 UI 单元，`docs/spec/control-standard.md`）**不是一回事**。
 *
 * 声明是**纯数据**：不含代码、样式、像素布局或任意表达式；`origin` 由宿主按实际安装方式
 * 判定，插件自称无效。注册项**不落用户数据**：插件注册的面板随插件包存在，
 * 卸载即消失；蓝图里对它的引用按「未接通」处理（软告警、允许保存，见
 * `docs/spec/panel-standard.md` 第 7.2 节）。
 *
 * 与 Rust `crates/hp-core/src/panel_types.rs` 的取值域逐项对齐，一致性由
 * `pnpm check:panels` 断言。
 */

import { PLAYER_PANEL_SETTINGS } from "./playerPanelSettings";
import { MUSIC_PREVIEW_PANEL_SETTINGS } from "./musicPreviewPanelSettings";

/** 面板分类（封闭枚举 + 兜底 `other`；第 3 节）。 */
export const PANEL_CATEGORIES = ["source", "media", "info", "system", "other"] as const;
export type PanelCategory = (typeof PANEL_CATEGORIES)[number];

/** 面板设置的取值控件类型：**只取控件的输入类 6 种**（`button` 不允许）。 */
export const PANEL_SETTING_KINDS = [
  "switch",
  "textInput",
  "numberInput",
  "select",
  "slider",
  "checkbox",
] as const;
export type PanelSettingKind = (typeof PANEL_SETTING_KINDS)[number];

/** 面板设置项的作用域（缺省 `app`）。 */
export const PANEL_SETTING_SCOPES = ["app", "repo"] as const;
export type PanelSettingScope = (typeof PANEL_SETTING_SCOPES)[number];

/** 设置值一律是标量（不接受嵌套对象或任意表达式，同 D32 口径）。 */
export type PanelSettingValue = string | number | boolean;

/** `select` 的可选项（与 `docs/spec/settings-standard.md` 第 5 节的 `options` 同形）。 */
export interface PanelSettingOption {
  /** 落库取值（标量）。 */
  value: string;
  /** 选项文案的 i18n 键（D27）：不得内联文字。 */
  title_key: string;
}

/** 面板自身设置项声明（`docs/spec/panel-standard.md` 第 5.3 节）。 */
export interface PanelSettingDecl {
  /** 该面板内唯一（落库键由 `panelSettingStorageKey` 加上前缀）。 */
  key: string;
  /** 值控件类型：只取输入类白名单。 */
  kind: PanelSettingKind;
  /** i18n 键（D27）；不得内联文字。 */
  title_key: string;
  /** `select` 的候选（仅 `select` 可用；缺它即无法渲染）。 */
  options?: readonly PanelSettingOption[];
  /**
   * **该项之前画一条横线**（把设置按关注点分组的分隔符）。
   *
   * 纯展示字段：不参与取值、不落库、不影响校验；分节内的**第一项**上写它无意义
   * （渲染层会忽略）。本版只做"一条横线"这一级分组，**不做嵌套/折叠**
   * （`docs/spec/panel-standard.md` 第 10 节的开放点因此收窄为"仅分隔线"）。
   */
  divider_before?: boolean;
  /** 缺省值；不写即「未设置」。 */
  default?: PanelSettingValue;
  /** 作用域：`app`（缺省）/ `repo`（按仓库隔离）。 */
  scope?: PanelSettingScope;
  /** 未授权即该项置灰并说明（不静默隐藏）。 */
  requires_capability?: string;
  /** 子分节标题的 i18n 键（纯展示分组，不拆散面板在全部设置中的主从 section）。 */
  section_key?: string;
  /** 是否默认折叠在子分节「高级 / 详细参数」区域下（纯展示）。 */
  advanced?: boolean;
  /** 数值/滑块下界（纯前端控件范围约束）。 */
  min?: number;
  /** 数值/滑块上界（纯前端控件范围约束）。 */
  max?: number;
  /** 数值/滑块步进（纯前端控件步进）。 */
  step?: number;
}

/** 宿主约束：可挂载位置（第 5.4 节）。只**收窄**宿主既有约束，不新增能力。 */
export interface PanelMount {
  /** 能否作为浮层内容（浮层 `contains` 的目标）；缺省 `true`。 */
  overlay_content: boolean;
  /** 能否被蓝图 `control` 节点通过 `panel_id` 引用；缺省 `true`。 */
  blueprint_ref: boolean;
  /** 同一界面内是否允许多个实例；缺省 `true`（`false` 时第二个实例为软告警）。 */
  multiple_per_interface: boolean;
}

/** `mount` 的缺省值（三项全开）。 */
export const DEFAULT_PANEL_MOUNT: PanelMount = {
  overlay_content: true,
  blueprint_ref: true,
  multiple_per_interface: true,
};

/** 面板来源（宿主填充，插件不得自称，RFC 0004 决策 17 / RFC 0009）。 */
export interface PanelOrigin {
  kind: "system" | "plugin";
  /** `kind = "plugin"` 时为 manifest `id`。 */
  plugin_id?: string;
}

/** 首次创建面板时的建议尺寸（不写死像素布局）。 */
export interface PanelDefaultSize {
  width: number;
  height: number;
}

/**
 * 面板注册表的一项（纯数据声明）。
 *
 * 必需项：`id` / `title_key` / `category` / `has_class` / `blueprint_node`；
 * 插件项还必须有 `origin`（宿主填充）。缺失即硬错误（第 7.1 节）。
 */
export interface PanelSpec {
  /** 面板稳定 id；蓝图 `control` 节点的 `panel_id` 引用它。 */
  id: string;
  /** i18n 键（D27）：面板标题 + 「全部设置」条目名 + 蓝图属性面板候选名。 */
  titleKey: string;
  category: PanelCategory;
  /** **有无类目**：该面板能否挂「类目」节点（第 5.1 节）。 */
  hasClass: boolean;
  /** 该面板在蓝图里由哪种节点承载（内置 17 个均为 `control`）。 */
  blueprintNode: string;
  /** 面板自身设置项（供「全部设置 → 面板」按面板分节渲染）。 */
  settings?: readonly PanelSettingDecl[];
  /** 该面板需要的能力；建面板与写操作按仓库校验（插件项）。 */
  capabilities?: readonly string[];
  /** 宿主约束：可挂载位置（缺省见 `DEFAULT_PANEL_MOUNT`）。 */
  mount?: Partial<PanelMount>;
  /** 是否只读；缺省 `true`，`false` 需 `repo.write`。 */
  readOnly?: boolean;
  /** 宿主图标集内的名字（白名单外即拒绝）。 */
  icon?: string;
  defaultSize?: PanelDefaultSize;
  /** 来源与启用状态；宿主填充。 */
  origin: PanelOrigin;
}

// ============================== id 规则（第 6 节） ==============================
//
// id 规则下沉到 `namespace.ts`（与 Rust `hp-core/src/namespace.rs` 同源），
// 面板 / 蓝图节点类型共用同一套形式，避免两处各写一遍。

export {
  isBareId as isBarePanelId,
  isIdInPluginNamespace,
  isPluginNamespacedId,
  isValidPluginId,
} from "./namespace";

import { isBareId, isPluginNamespacedId } from "./namespace";
import { normalizeDeclaredValue } from "./settingValue";

/** 面板 id 是否符合命名规则（宿主裸 id 或插件命名空间 id）。 */
export function isValidPanelId(id: string): boolean {
  return isBareId(id) || isPluginNamespacedId(id);
}

// ============================== 内置 19 个面板 ==============================

/** 宿主内置面板 id（封闭清单）。 */
export const BUILTIN_PANEL_IDS = [
  "repo",
  "sources",
  "albums",
  "media",
  "bookpreview",
  "viewer",
  "bookreader",
  "imageviewer",
  "metadata",
  "tags",
  "tagtable",
  "color",
  "player",
  "musicpreview",
  "music",
  // 程序实体域（D262，2026-12-08）：预览（磁贴总览）+ 档案（单程序展开页）。
  // id 必须是**纯小写字母**（`tools/panels/shared.mjs` 用 `/^ {2}([a-z]+):/gm`
  // 从 `panelRegistry.tsx` 的 `RENDERERS` 抓键；`program-preview` 会被静默漏抓）。
  "programpreview",
  "programprofile",
  // 漫画与作品档案域（2026-12）：四面板 id 均为纯小写字母。
  "mangapreview",
  "mangaprofile",
  "mangareader",
  "bookprofile",
  "stats",
  "tasks",
  "plugins",
  "blueprint",
  "aiassistant",
] as const;

export type BuiltinPanelId = (typeof BUILTIN_PANEL_IDS)[number];

/** 面板 id：内置裸 id，或插件的 `plugin.<plugin_id>.<local_id>`。 */
export type PanelId = BuiltinPanelId | `plugin.${string}`;

const SYSTEM_ORIGIN: PanelOrigin = { kind: "system" };

/**
 * 宿主内置 19 个面板的声明（顺序即 `PANEL_IDS` 顺序）。
 *
 * `has_class` 如实反映当前默认蓝图：**媒体预览（`media`）、图书预览（`bookpreview`）、
 * 相册（`albums`）、源（`sources`）与程序预览（`programpreview`）有类目**，
 * 其余 14 个没有条目分类（第 5.1 节）。
 *
 * **`albums` / `sources` 于 2026-11-01（D135）由 `false` 改为 `true`**：此前它们确实没有
 * "按媒体类型分类"的层，但用户口径是"相册面板的条目就是相册、源面板的条目就是源"——
 * 这两个面板**有各自的条目分类**，只是分类维度不是媒体类型（2026-11-01 / D135 起
 * 类目类型取值域加入 `album` / `source`）。保持 `false` 的后果是**类目连上去反而读不回**：
 * 前端 `blueprintLint` 判 `panel-has-no-class` 灰显、Rust `find_panel_class_violations`
 * 对内置面板直接报硬错误（拒绝保存）。
 *
 * **`programpreview` 于 2026-12-08（D262 裁决 7）为 `true`**：`has_class` 只管"能不能挂
 * 类目"，而裁决 5 增加了「程序 ⊃ 游戏 / 工具」两个**标记**，标记在结构上挂在**对象**
 * 之下（v3 / D137：`面板 ⊃ 类目 ⊃ 对象 ⊃ 标记`）。若 `false`，整条链从类目处就断了
 * ——那两个新标记在程序预览里根本挂不上去。这是开它的**决定性原则**，不是"将来可能
 * 有用"。配套口径：**类目类型不新增取值**（仍 9 项），程序用 `unlimited`，
 * 细分交给 `game` / `tool` 标记。
 *
 * `category` 用于「全部设置 → 面板」二级列表分组（第 3 节）。
 */
export const BUILTIN_PANEL_SPECS: readonly PanelSpec[] = [
  { id: "repo", titleKey: "panel.repo", category: "source", hasClass: false, blueprintNode: "control", origin: SYSTEM_ORIGIN },
  // 源面板：条目是源目录树里的一支 → 类目类型 `source`（D135）。
  { id: "sources", titleKey: "panel.sources", category: "source", hasClass: true, blueprintNode: "control", origin: SYSTEM_ORIGIN },
  // 相册面板：条目是相册 → 类目类型 `album`（D135）。
  { id: "albums", titleKey: "panel.albums", category: "source", hasClass: true, blueprintNode: "control", origin: SYSTEM_ORIGIN },
  {
    id: "media",
    titleKey: "panel.media",
    category: "media",
    hasClass: true,
    blueprintNode: "control",
    origin: SYSTEM_ORIGIN,
    // 面板设置（`docs/spec/panel-standard.md` 第 5.3 节）：**缺省**视图与排序。
    // 面板右上角的两个下拉是**本会话内**的临时覆盖（`MediaPreviewPanel`），
    // 这里声明的才是缺省值——用户没在面板里改过时，面板显示的就是这里选的值。
    // 取值域与 `panels/mediaPreviewView.ts` 的枚举逐项对齐（`pnpm check:panels` 断言）；
    // 排序两项之间用 `divider_before` 在「全部设置」里画一条横线（视图 / 排序两组）。
    // **`name`（文件名列表）是第四种视图**（2026-11-24）：顶端的「预览图 / 文件名」模式开关
    // 已删除，列表并入本下拉——"怎么排"只有一个入口。
    settings: [
      {
        key: "view",
        kind: "select",
        title_key: "media.settings.view",
        default: "adaptive",
        options: [
          { value: "tile", title_key: "media.settings.view.tile" },
          { value: "adaptive", title_key: "media.settings.view.adaptive" },
          { value: "masonry", title_key: "media.settings.view.masonry" },
          { value: "name", title_key: "media.settings.view.name" },
        ],
      },
      {
        // 图片尺寸：平铺 / 瀑布流 = 单元格宽度，自适应 = 行高（该视图宽度随图）。
        // `numberInput` 而不是 `slider`：设置声明没有 min/max，宿主 `slider` 会把值夹在
        // 浏览器默认的 0–100，尺寸范围只能由面板夹紧（与 `imageviewer.filmstripSize` 同理）。
        key: "imageSize",
        kind: "numberInput",
        title_key: "media.settings.imageSize",
        default: 160,
      },
      {
        // 是否显示缩略图下的文件名（三种缩略图视图共用；`name` 列表视图不受影响
        // ——那里的文件名就是条目本身）。缺省显示 = 与既有观感一致（零行为变化）。
        // 这是**总开关**：关掉即三类都不显示，下面三个分项随之失效。
        key: "showFileName",
        kind: "switch",
        title_key: "media.settings.showFileName",
        default: true,
      },
      {
        // 总开关之下按媒体类型分项：图像 / 视频 / 音频各自独立。
        // 音频的缩略图是波形图、视频的缩略图常自带标题，关掉各自的文件名能让行更干净；
        // 三类缺省都显示 = 与既有观感一致（零行为变化）。
        // `divider_before` 把这一组与上面的「视图 / 尺寸 / 总开关」隔开。
        key: "showImageFileName",
        kind: "switch",
        title_key: "media.settings.showImageFileName",
        default: true,
        divider_before: true,
      },
      {
        key: "showVideoFileName",
        kind: "switch",
        title_key: "media.settings.showVideoFileName",
        default: true,
      },
      {
        key: "showAudioFileName",
        kind: "switch",
        title_key: "media.settings.showAudioFileName",
        default: true,
      },
      {
        key: "sortKey",
        kind: "select",
        title_key: "media.settings.sortKey",
        default: "name",
        divider_before: true,
        options: [
          { value: "name", title_key: "media.settings.sortKey.name" },
          { value: "time", title_key: "media.settings.sortKey.time" },
          { value: "size", title_key: "media.settings.sortKey.size" },
          { value: "type", title_key: "media.settings.sortKey.type" },
        ],
      },
      {
        key: "sortDir",
        kind: "select",
        title_key: "media.settings.sortDir",
        default: "asc",
        options: [
          { value: "asc", title_key: "media.settings.sortDir.asc" },
          { value: "desc", title_key: "media.settings.sortDir.desc" },
        ],
      },
    ],
  },
  {
    id: "bookpreview",
    titleKey: "panel.bookpreview",
    category: "media",
    // **有类目**（2026-10-10）：文本类条目的 epub / txt / md 三个格式 + book 标记
    // （见 `BOOK_VIEW_MODES` 旁的类目取值域 `blueprintValues.ts`）。
    // 此前是 `false`（文本类没有任何类目能表达），`media_type` 增加 `text`
    // 与类目增加 `format` 之后才成立。
    hasClass: true,
    blueprintNode: "control",
    origin: SYSTEM_ORIGIN,
    // 面板设置（`docs/spec/panel-standard.md` 第 5.3 节）：视图与封面宽度。
    // 取值域与 `panels/bookpreview/bookPreviewView.ts` 的 `BOOK_VIEW_MODES` 逐项对齐
    // （一致性由 `pnpm check:panels` 断言）；`coverSize` 的范围由面板夹紧
    // （声明层没有 min/max，与 `media.imageSize`、`imageviewer.filmstripSize` 同理）。
    settings: [
      {
        key: "view",
        kind: "select",
        title_key: "book.settings.view",
        // 缺省**卡片模式**（封面在上 + 文件名在下）。
        default: "card",
        options: [
          { value: "card", title_key: "book.settings.view.card" },
          { value: "list", title_key: "book.settings.view.list" },
          { value: "cover", title_key: "book.settings.view.cover" },
        ],
      },
      {
        key: "coverSize",
        kind: "numberInput",
        title_key: "book.settings.coverSize",
        default: 160,
      },
      {
        key: "sortKey",
        kind: "select",
        title_key: "manga.preview.sort",
        default: "name",
        divider_before: true,
        options: [
          { value: "name", title_key: "manga.preview.sortName" },
          { value: "mtime", title_key: "manga.preview.sortTime" },
          { value: "size", title_key: "manga.preview.sortSize" },
          { value: "lastRead", title_key: "preview.sort.lastRead" },
        ],
      },
      {
        key: "sortDir",
        kind: "select",
        title_key: "media.settings.sortDir",
        default: "asc",
        options: [
          { value: "asc", title_key: "manga.preview.sortAsc" },
          { value: "desc", title_key: "manga.preview.sortDesc" },
        ],
      },
    ],
  },
  {
    id: "viewer",
    titleKey: "panel.viewer",
    category: "media",
    hasClass: false,
    blueprintNode: "control",
    origin: SYSTEM_ORIGIN,
    // 面板设置（第 5.3 节）：顶部**基础信息栏**（`relative_path` + 媒体类型 · 体积）是否显示。
    // 缺省 `true` = 与既有观感完全一致（零行为变化）；关掉即只留预览舞台。
    settings: [
      {
        key: "infoBarEnabled",
        kind: "switch",
        title_key: "viewer.settings.infoBarEnabled",
        default: true,
      },
    ],
  },
  {
    id: "bookreader",
    titleKey: "panel.bookreader",
    category: "media",
    // **无类目**：阅读器不按条目分类（与 `viewer` 同款）；读者挑书在图书预览里做。
    hasClass: false,
    blueprintNode: "control",
    origin: SYSTEM_ORIGIN,
    // 首次打开的建议尺寸：比查看器大一些——阅读需要行宽，窄面板下"页宽/字号"都退化成摆设。
    defaultSize: { width: 900, height: 700 },
    // 面板设置（第 5.3 节）：**阅读选项**的 13 项（用户 2026-10-16 口径，逐项对应参考图；
    // 2026-10-17 追加「仿真背景（图书阴影）」开关，见 D116）。
    // 取值域与 `panels/bookreader/readerView.ts` 的枚举**逐项对齐**（`pnpm check:panels` 断言）；
    // 数值项的范围由面板夹紧（声明层没有 min/max，与 `media.imageSize` 同一处置）。
    // `divider_before` 把它们分成四组（翻页 / 配色 / 排版 / 字体与对齐），组间在「全部设置」里画横线。
    settings: [
      {
        key: "viewMode",
        kind: "select",
        title_key: "bookreader.option.viewMode",
        // 缺省**连续滚动**：与查看器的既有观感一致（分页是增强，不是默认）。
        default: "scroll",
        options: [
          { value: "scroll", title_key: "bookreader.option.viewMode.scroll" },
          { value: "page", title_key: "bookreader.option.viewMode.page" },
          { value: "spread", title_key: "bookreader.option.viewMode.spread" },
        ],
      },
      {
        // 背景预设（封闭清单：面板按预设套 CSS 类，不落任意色值）。
        key: "bg",
        kind: "select",
        title_key: "bookreader.option.bg",
        default: "paper",
        divider_before: true,
        options: [
          { value: "paper", title_key: "bookreader.option.bg.paper" },
          { value: "sepia", title_key: "bookreader.option.bg.sepia" },
          { value: "green", title_key: "bookreader.option.bg.green" },
          { value: "gray", title_key: "bookreader.option.bg.gray" },
          { value: "dark", title_key: "bookreader.option.bg.dark" },
          { value: "black", title_key: "bookreader.option.bg.black" },
        ],
      },
      {
        // 文字颜色预设；`auto` = 跟随背景（默认，保证对比度）。
        key: "text",
        kind: "select",
        title_key: "bookreader.option.text",
        default: "auto",
        options: [
          { value: "auto", title_key: "bookreader.option.text.auto" },
          { value: "ink", title_key: "bookreader.option.text.ink" },
          { value: "gray", title_key: "bookreader.option.text.gray" },
          { value: "sepia", title_key: "bookreader.option.text.sepia" },
          { value: "white", title_key: "bookreader.option.text.white" },
        ],
      },
      {
        // 「仿真背景（图书阴影）」：分页模式下把正文画成纸页（纸色 + 投影 + 双页书脊缝），
        // 纸张之外是加深的"桌面"。缺省 `true` = 本项是新增的**增强**（不是把既有分页观感
        // 改成"没有纸"）；关掉即朴素分页观感（只有居中的正文栏）。
        // 只在**单页 / 双页**生效——滚动模式的正文高度随内容增长，没有"一页纸"可言（D116）。
        key: "simulatedPageBackground",
        kind: "switch",
        title_key: "bookreader.option.simulatedPageBackground",
        default: true,
      },
      {
        // 字号（px）：12–48，范围由面板夹紧（`readerView.READER_FONT_SIZE`）。
        key: "fontSize",
        kind: "numberInput",
        title_key: "bookreader.option.fontSize",
        default: 20,
        divider_before: true,
      },
      {
        // 行间距按**百分比**存（170 = 1.7 倍）：行高是字号的比例，百分比是唯一的无量纲写法。
        key: "lineHeight",
        kind: "numberInput",
        title_key: "bookreader.option.lineHeight",
        default: 170,
      },
      {
        key: "pageMargin",
        kind: "slider",
        title_key: "bookreader.option.pageMargin",
        default: 24,
      },
      {
        // 正文栏最大宽度占面板宽度的百分比（100 = 铺满）。
        key: "pageWidth",
        kind: "slider",
        title_key: "bookreader.option.pageWidth",
        default: 100,
      },
      {
        key: "letterSpacing",
        kind: "slider",
        title_key: "bookreader.option.letterSpacing",
        default: 0,
      },
      {
        key: "paragraphSpacing",
        kind: "slider",
        title_key: "bookreader.option.paragraphSpacing",
        // **缺省 0**（2026-10-18 由 12 改为 0）：中文 / 英文书刊都用**首行缩进**分段，
        // 再叠一段间距就是双重分隔。参考实现：Readium CSS 的 `--RS__paraSpacing: 0`。
        default: 0,
      },
      {
        key: "brightness",
        kind: "slider",
        title_key: "bookreader.option.brightness",
        default: 100,
      },
      {
        // 字体：**只用系统字体栈**（D20：不把字体目录变成运行期前提，也不捆绑字体文件）。
        key: "fontFamily",
        kind: "select",
        title_key: "bookreader.option.fontFamily",
        default: "system",
        divider_before: true,
        options: [
          { value: "system", title_key: "bookreader.option.fontFamily.system" },
          { value: "serif", title_key: "bookreader.option.fontFamily.serif" },
          { value: "sans", title_key: "bookreader.option.fontFamily.sans" },
          { value: "kai", title_key: "bookreader.option.fontFamily.kai" },
          { value: "mono", title_key: "bookreader.option.fontFamily.mono" },
        ],
      },
      {
        key: "textAlign",
        kind: "select",
        title_key: "bookreader.option.textAlign",
        default: "default",
        options: [
          { value: "default", title_key: "bookreader.option.textAlign.default" },
          { value: "justify", title_key: "bookreader.option.textAlign.justify" },
          { value: "start", title_key: "bookreader.option.textAlign.start" },
          { value: "center", title_key: "bookreader.option.textAlign.center" },
        ],
      },
      {
        key: "zhConvert",
        kind: "select",
        title_key: "bookreader.option.zhConvert",
        default: "none",
        options: [
          { value: "none", title_key: "bookreader.option.zhConvert.none" },
          { value: "s2t", title_key: "bookreader.option.zhConvert.s2t" },
          { value: "t2s", title_key: "bookreader.option.zhConvert.t2s" },
        ],
      },
    ],
  },
  {
    id: "imageviewer",
    titleKey: "panel.imageviewer",
    category: "media",
    hasClass: false,
    blueprintNode: "control",
    origin: SYSTEM_ORIGIN,
    // 面板设置（`docs/spec/panel-standard.md` 第 5.3 节）：导航器 / 胶片栏的启用与位置、
    // 滚轮缩放的中心点。取值域与 `panels/imageviewer/viewerPlacement.ts` 的枚举逐项对齐
    // （一致性由 `pnpm check:panels` 断言）。
    // `divider_before` 把它分成三组（导航器 / 胶片栏 / 缩放），组间在「全部设置」里画横线。
    settings: [
      { key: "navigatorEnabled", kind: "switch", title_key: "imageviewer.settings.navigatorEnabled", default: true },
      {
        key: "navigatorPosition",
        kind: "select",
        title_key: "imageviewer.settings.navigatorPosition",
        default: "bottom-right",
        options: [
          { value: "top-left", title_key: "imageviewer.settings.corner.topLeft" },
          { value: "top-right", title_key: "imageviewer.settings.corner.topRight" },
          { value: "bottom-left", title_key: "imageviewer.settings.corner.bottomLeft" },
          { value: "bottom-right", title_key: "imageviewer.settings.corner.bottomRight" },
        ],
      },
      { key: "filmstripEnabled", kind: "switch", title_key: "imageviewer.settings.filmstripEnabled", default: true, divider_before: true },
      {
        key: "filmstripPosition",
        kind: "select",
        title_key: "imageviewer.settings.filmstripPosition",
        default: "right",
        options: [
          { value: "left", title_key: "imageviewer.settings.edge.left" },
          { value: "right", title_key: "imageviewer.settings.edge.right" },
          { value: "top", title_key: "imageviewer.settings.edge.top" },
          { value: "bottom", title_key: "imageviewer.settings.edge.bottom" },
        ],
      },
      {
        // **一个数值两用**：停靠左右边时为宽、上下边时为高（胶片栏"厚度"）。
        // 数值范围由面板夹紧（`viewerPlacement.clampFilmstripSize`）——声明层没有 min/max。
        key: "filmstripSize",
        kind: "numberInput",
        title_key: "imageviewer.settings.filmstripSize",
        default: 76,
      },
      {
        // 视图：自适应（缩略图按图像宽高比完整显示）/ 平铺（统一方形、裁剪填满）。
        key: "filmstripView",
        kind: "select",
        title_key: "imageviewer.settings.filmstripView",
        default: "adaptive",
        options: [
          { value: "adaptive", title_key: "imageviewer.settings.filmstripView.adaptive" },
          { value: "tile", title_key: "imageviewer.settings.filmstripView.tile" },
        ],
      },
      {
        key: "zoomAnchor",
        kind: "select",
        title_key: "imageviewer.settings.zoomAnchor",
        // 缺省：以**指针位置**为中心缩放（不是图像中心）。
        default: "pointer",
        divider_before: true,
        options: [
          { value: "pointer", title_key: "imageviewer.settings.zoomAnchor.pointer" },
          { value: "center", title_key: "imageviewer.settings.zoomAnchor.center" },
        ],
      },
      {
        // **相邻图像预加载**半径：以当前图为中心，前后各预加载 N 张（0 = 关闭）。
        // 换图链路里最贵的是 HEIC/HEIF 的**全分辨率生成**（实测 102 MP 需 0.8 s，
        // 见缺陷 0019），预加载把它提前到用户还在看当前图的时候。
        // 数值范围由面板夹紧（`viewerPreload.clampPreloadRadius`，上限 3）——声明层
        // 没有 min/max 字段，与 `filmstripSize` 同一处置；上限的理由是内存：
        // 一张 100 MP 的图解码后可达数百 MB。
        key: "preloadRadius",
        kind: "numberInput",
        title_key: "imageviewer.settings.preloadRadius",
        default: 1,
        divider_before: true,
      },
    ],
  },
  {
    id: "metadata",
    titleKey: "panel.metadata",
    category: "info",
    hasClass: false,
    blueprintNode: "control",
    origin: SYSTEM_ORIGIN,
  },
  { id: "tags", titleKey: "panel.tags", category: "info", hasClass: false, blueprintNode: "control", origin: SYSTEM_ORIGIN },
  { id: "tagtable", titleKey: "panel.tagtable", category: "info", hasClass: false, blueprintNode: "control", origin: SYSTEM_ORIGIN },
  {
    id: "color",
    titleKey: "panel.color",
    category: "media",
    hasClass: false,
    blueprintNode: "control",
    origin: SYSTEM_ORIGIN,
    // 面板设置（第 5.3 节）：色值显示格式——十六进制 `#ffffff` / 十进制 RGB `255, 255, 255`。
    // 缺省十六进制（与调色板的存储口径同形，零认知成本）。取值域与
    // `panels/colorValue.ts` 的 `COLOR_VALUE_FORMATS` 逐项对齐（`pnpm check:panels` 断言）。
    settings: [
      {
        key: "valueFormat",
        kind: "select",
        title_key: "color.settings.valueFormat",
        default: "hex",
        options: [
          { value: "hex", title_key: "color.settings.valueFormat.hex" },
          { value: "decimal", title_key: "color.settings.valueFormat.decimal" },
        ],
      },
    ],
  },
  {
    // 媒体播放器（视频）。音乐**不在这里**：它是独立面板 `music`（D166）。
    id: "player",
    titleKey: "panel.player",
    category: "media",
    hasClass: false,
    blueprintNode: "control",
    origin: SYSTEM_ORIGIN,
    settings: PLAYER_PANEL_SETTINGS,
  },
  { id: "musicpreview", titleKey: "panel.musicpreview", category: "media", hasClass: true, blueprintNode: "control", origin: SYSTEM_ORIGIN, settings: MUSIC_PREVIEW_PANEL_SETTINGS },
  {
    // 音乐播放器（2026-11-13 / D166）：**独立面板**，只处理 `media_type === "audio"`。
    // 面板自己的音量与自动暂停，与媒体播放器面板互不干扰（两个面板可以同时开着）。
    id: "music",
    titleKey: "panel.music",
    category: "media",
    hasClass: false,
    blueprintNode: "control",
    origin: SYSTEM_ORIGIN,
    settings: [
      {
        key: "autoPauseOnTabSwitch",
        kind: "switch",
        title_key: "music.settings.autoPauseOnTabSwitch",
        default: true,
      },
      {
        // 音乐面板的样式（用户 2026-11-13 要求"多种样式，设置内切换"）：
        // 取值域与 `panels/music/musicStyle.ts` 的 `MUSIC_STYLES` 逐项一致，
        // 非法值由 `normalizeMusicStyle` 回落缺省（样式 1 色晕）。
        key: "style",
        kind: "select",
        title_key: "music.settings.style",
        default: "haze",
        options: [
          { value: "haze", title_key: "music.settings.style.haze" },
          { value: "disc", title_key: "music.settings.style.disc" },
        ],
      },
      {
        // 音量（0–100 百分比）：口径同 `player.volume`，越界值由面板夹紧。
        key: "volume",
        kind: "slider",
        title_key: "music.settings.volume",
        default: 100,
      },
      {
        // 色晕的渲染档位（2026-12-04，用户口径「动态模糊背景对集显压力大」）：
        // 取值域与 `panels/music/hazeQuality.ts` 的 `HAZE_QUALITIES` **逐项一致**，
        // 非法值由 `normalizeHazeQuality` 回落缺省（`full` = 行为与以前完全一致）。
        key: "hazeQuality",
        kind: "select",
        title_key: "music.settings.hazeQuality",
        default: "full",
        options: [
          { value: "full", title_key: "music.settings.hazeQuality.full" },
          { value: "full-gpu", title_key: "music.settings.hazeQuality.gpu" },
          { value: "balanced", title_key: "music.settings.hazeQuality.balanced" },
          { value: "off", title_key: "music.settings.hazeQuality.off" },
        ],
      },
    ],
  },
  {
    // 程序预览（D262，2026-12-08）：磁贴式**总览**，一个程序文件夹 = 一个条目。
    // 与 `media` / `bookpreview` 同组——"看图 / 看书 / 看程序"是同一类"看"。
    id: "programpreview",
    titleKey: "panel.programpreview",
    category: "media",
    // **有类目**（裁决 7）：见本文件头注释里那条决定性原则。
    hasClass: true,
    blueprintNode: "control",
    origin: SYSTEM_ORIGIN,
    // 磁贴网格需要横向空间（同 `bookreader` 给 900×700 的理由）。
    defaultSize: { width: 900, height: 640 },
    // 面板设置（第 5.3 节）：视图 / 图标尺寸 / 显示名 / 排序。
    // 取值域与 `panels/programpreview/programView.ts` 的枚举**逐项对齐**
    // （`pnpm check:panels` 断言）；`iconSize` 的范围由面板夹紧（声明层没有 min/max，
    // 与 `media.imageSize`、`bookpreview.coverSize` 同一处置）。
    settings: [
      {
        key: "view",
        kind: "select",
        title_key: "program.settings.view",
        // 缺省**自适应**：磁贴列数随面板宽度走，与媒体预览的默认观感一致。
        default: "adaptive",
        options: [
          { value: "tile", title_key: "program.settings.view.tile" },
          { value: "adaptive", title_key: "program.settings.view.adaptive" },
        ],
      },
      {
        key: "iconSize",
        kind: "numberInput",
        title_key: "program.settings.iconSize",
        default: 128,
      },
      {
        key: "showName",
        kind: "switch",
        title_key: "program.settings.showName",
        default: true,
      },
      {
        // 排序：`divider_before` 把这一组与上面的「视图 / 尺寸 / 显示名」隔开
        // （与媒体预览同一套分组口径）。
        key: "sortKey",
        kind: "select",
        title_key: "program.settings.sortKey",
        default: "name",
        divider_before: true,
        options: [
          { value: "name", title_key: "program.settings.sortKey.name" },
          { value: "lastLaunched", title_key: "program.settings.sortKey.lastLaunched" },
          { value: "runTime", title_key: "program.settings.sortKey.runTime" },
          { value: "launchCount", title_key: "program.settings.sortKey.launchCount" },
          // D266 新增：目录项自身的字节数（`files.size`，**非递归**）。
          // 取值域与 `programView.ts` 的 `PROGRAM_SORT_KEYS` 逐项对齐（门禁断言）。
          { value: "size", title_key: "program.settings.sortKey.size" },
        ],
      },
      {
        key: "sortDir",
        kind: "select",
        title_key: "program.settings.sortDir",
        default: "asc",
        options: [
          { value: "asc", title_key: "program.settings.sortDir.asc" },
          { value: "desc", title_key: "program.settings.sortDir.desc" },
        ],
      },
    ],
  },
  {
    // 程序档案（D262）：单个程序的**展开页**。挑程序在「程序预览」里做，
    // 因此**无类目**（与 `bookreader` / `viewer` 同一条分工）。
    id: "programprofile",
    titleKey: "panel.programprofile",
    category: "media",
    hasClass: false,
    blueprintNode: "control",
    origin: SYSTEM_ORIGIN,
    // 封面 + 信息栏：比查看器大、比阅读器小。
    defaultSize: { width: 720, height: 560 },
    settings: [
      {
        // 样式（规划 §8.2）：D262 建槽位、**D266 落地样式 2**。
        //
        // D262 的注释写着"加样式 2 时只需「加一个 option + 加一段 CSS + 在
        // `PROGRAM_STYLES` 加一项」，**零结构改动**"——本轮正是按那句话做的，
        // 结构一动不动。原"当前只有一项 / 待样式 2 定了应删除这一条"的过渡态说明
        // 已按它自己写下的条件删除（留着就是"文档说一项、代码有两项"的腐坏）。
        key: "style",
        kind: "select",
        title_key: "program.settings.style",
        default: "poster",
        options: [
          { value: "poster", title_key: "program.settings.style.poster" },
          { value: "list", title_key: "program.settings.style.list" },
        ],
      },
      {
        // 运行统计整块的开关（R7 的第 7 块）：关掉即**整块不渲染**。
        key: "showStats",
        kind: "switch",
        title_key: "program.settings.showStats",
        default: true,
      },
    ],
  },
  {
    id: "mangapreview",
    titleKey: "panel.mangapreview",
    category: "media",
    hasClass: true,
    blueprintNode: "control",
    origin: SYSTEM_ORIGIN,
    settings: [
      {
        key: "view",
        kind: "select",
        title_key: "book.settings.view",
        default: "card",
        options: [
          { value: "card", title_key: "book.settings.view.card" },
          { value: "list", title_key: "book.settings.view.list" },
          { value: "cover", title_key: "book.settings.view.cover" },
        ],
      },
      {
        key: "coverSize",
        kind: "numberInput",
        title_key: "manga.preview.coverSize",
        default: 152,
      },
      {
        key: "sortKey",
        kind: "select",
        title_key: "manga.preview.sort",
        default: "name",
        divider_before: true,
        options: [
          { value: "name", title_key: "manga.preview.sortName" },
          { value: "mtime", title_key: "manga.preview.sortTime" },
          { value: "size", title_key: "manga.preview.sortSize" },
          { value: "lastRead", title_key: "preview.sort.lastRead" },
        ],
      },
      {
        key: "sortDir",
        kind: "select",
        title_key: "media.settings.sortDir",
        default: "asc",
        options: [
          { value: "asc", title_key: "manga.preview.sortAsc" },
          { value: "desc", title_key: "manga.preview.sortDesc" },
        ],
      },
    ],
  },
  {
    id: "mangaprofile",
    titleKey: "panel.mangaprofile",
    category: "info",
    hasClass: true,
    blueprintNode: "control",
    origin: SYSTEM_ORIGIN,
  },
  {
    id: "mangareader",
    titleKey: "panel.mangareader",
    category: "media",
    hasClass: false,
    blueprintNode: "control",
    origin: SYSTEM_ORIGIN,
    settings: [
      {
        key: "layoutMode",
        kind: "select",
        title_key: "manga.reader.layoutLabel",
        default: "single",
        options: [
          { value: "single", title_key: "manga.reader.modeSingle" },
          { value: "double", title_key: "manga.reader.modeDouble" },
          { value: "strip", title_key: "manga.reader.modeStrip" },
        ],
      },
      {
        key: "direction",
        kind: "select",
        title_key: "manga.reader.directionLabel",
        default: "rtl",
        options: [
          { value: "rtl", title_key: "manga.reader.dirRtl" },
          { value: "ltr", title_key: "manga.reader.dirLtr" },
        ],
      },
      {
        key: "fitMode",
        kind: "select",
        title_key: "manga.reader.fitLabel",
        default: "contain",
        options: [
          { value: "contain", title_key: "manga.reader.fitContain" },
          { value: "width", title_key: "manga.reader.fitWidth" },
          { value: "height", title_key: "manga.reader.fitHeight" },
          { value: "original", title_key: "manga.reader.fitOriginal" },
        ],
      },
      {
        key: "canvasBg",
        kind: "select",
        title_key: "manga.reader.bgLabel",
        default: "dark",
        options: [
          { value: "theme", title_key: "manga.reader.bgTheme" },
          { value: "dark", title_key: "manga.reader.bgDark" },
          { value: "black", title_key: "manga.reader.bgBlack" },
        ],
      },
      {
        key: "doubleCoverOffset",
        kind: "switch",
        title_key: "manga.reader.doubleCoverOffset",
        default: true,
      },
      {
        key: "preloadAhead",
        kind: "numberInput",
        title_key: "manga.reader.preloadAhead",
        default: 3,
      },
    ],
  },
  {
    id: "bookprofile",
    titleKey: "panel.bookprofile",
    category: "info",
    hasClass: true,
    blueprintNode: "control",
    origin: SYSTEM_ORIGIN,
  },
  {
    id: "stats",
    titleKey: "panel.stats",
    category: "info",
    hasClass: false,
    blueprintNode: "control",
    origin: SYSTEM_ORIGIN,
    settings: [
      {
        key: "defaultCategory",
        kind: "select",
        title_key: "stats.settings.defaultCategory",
        default: "overview",
        options: [
          { value: "overview", title_key: "stats.category.overview" },
          { value: "import", title_key: "stats.category.import" },
          { value: "audio", title_key: "stats.category.audio" },
          { value: "program", title_key: "stats.category.program" },
          { value: "curation", title_key: "stats.category.curation" },
        ],
      },
      {
        key: "defaultChartType",
        kind: "select",
        title_key: "stats.settings.defaultChartType",
        default: "bar",
        options: [
          { value: "bar", title_key: "stats.chart.bar" },
          { value: "heatmap", title_key: "stats.chart.heatmap" },
          { value: "line", title_key: "stats.chart.line" },
          { value: "donut", title_key: "stats.chart.donut" },
          { value: "table", title_key: "stats.chart.table" },
        ],
      },
      {
        key: "weekStart",
        kind: "select",
        title_key: "stats.settings.weekStart",
        default: "monday",
        options: [
          { value: "monday", title_key: "stats.settings.weekStart.monday" },
          { value: "sunday", title_key: "stats.settings.weekStart.sunday" },
        ],
        divider_before: true,
      },
      {
        key: "trackVideoPlayback",
        kind: "switch",
        title_key: "stats.settings.trackVideoPlayback",
        default: true,
      },
    ],
  },
  { id: "tasks", titleKey: "panel.tasks", category: "system", hasClass: false, blueprintNode: "control", origin: SYSTEM_ORIGIN },
  { id: "plugins", titleKey: "panel.plugins", category: "system", hasClass: false, blueprintNode: "control", origin: SYSTEM_ORIGIN },
  { id: "blueprint", titleKey: "panel.blueprint", category: "system", hasClass: false, blueprintNode: "control", origin: SYSTEM_ORIGIN },
  { id: "aiassistant", titleKey: "panel.aiassistant", category: "system", hasClass: false, blueprintNode: "control", origin: SYSTEM_ORIGIN },
];

/** 规范面板 ID 列表（内置 19 个；插件面板不进这张常量表，走运行时注册表）。 */
export const PANEL_IDS: readonly PanelId[] = BUILTIN_PANEL_IDS;

/** 面板 ID → 标题翻译键（内置；插件面板用 `panelTitleKeyOf`）。 */
export const PANEL_TITLES: Readonly<Record<BuiltinPanelId, string>> = Object.fromEntries(
  BUILTIN_PANEL_SPECS.map((spec) => [spec.id, spec.titleKey]),
) as Readonly<Record<BuiltinPanelId, string>>;

// ============================== 运行时（插件）注册表 ==============================

/** 插件注册的面板（按注册顺序；同名 id 覆盖不了内置项——内置项根本不在这个表里）。 */
let pluginPanels: PanelSpec[] = [];
const panelListeners = new Set<() => void>();
let revision = 0;

/** 注册表版本号：每次注册/注销都递增（React 用它触发重渲染）。 */
export function panelsRevision(): number {
  return revision;
}

/** 订阅注册表变化；返回退订函数。 */
export function subscribePanels(listener: () => void): () => void {
  panelListeners.add(listener);
  return () => panelListeners.delete(listener);
}

function bumpPanels(): void {
  revision += 1;
  for (const listener of [...panelListeners]) listener();
}

/**
 * 登记插件注册的面板（宿主在插件加载/启用后调用；重复 id 后者替换前者）。
 *
 * **拒绝**非插件命名空间的 id 与非法分类：宿主是最终裁决者，白名单外的取值一律不进入
 * 注册表（RFC 0010 决策 3）。
 */
export function registerPluginPanels(specs: readonly PanelSpec[]): void {
  if (specs.length === 0) return;
  const next = [...pluginPanels];
  for (const spec of specs) {
    if (!isPluginNamespacedId(spec.id) || spec.origin.kind !== "plugin") continue;
    if (!PANEL_CATEGORIES.includes(spec.category)) continue;
    const at = next.findIndex((p) => p.id === spec.id);
    if (at >= 0) next[at] = spec;
    else next.push(spec);
  }
  pluginPanels = next;
  bumpPanels();
}

/** 注销某插件的全部面板（插件被卸载/禁用）；不传 `pluginId` 则清空全部插件面板。 */
export function unregisterPluginPanels(pluginId?: string): void {
  const next = pluginId
    ? pluginPanels.filter((p) => p.origin.plugin_id !== pluginId)
    : [];
  if (next.length === pluginPanels.length) return;
  pluginPanels = next;
  bumpPanels();
}

/** 全部已注册面板（内置 17 个 + 插件项）。 */
export function allPanels(): readonly PanelSpec[] {
  return pluginPanels.length === 0 ? BUILTIN_PANEL_SPECS : [...BUILTIN_PANEL_SPECS, ...pluginPanels];
}

/** 当前**仅插件注册**的面板（自检脚本与「全部设置」用）。 */
export function pluginRegisteredPanels(): readonly PanelSpec[] {
  return pluginPanels;
}

/** 按 id 取面板声明（未注册返回 `undefined`）。 */
export function panelSpec(id: string): PanelSpec | undefined {
  return allPanels().find((p) => p.id === id);
}

/** 该 id 是否已有注册项（内置或插件）。 */
export function isRegisteredPanel(id: string): boolean {
  return panelSpec(id) !== undefined;
}

/** 面板标题翻译键（未注册返回 `undefined`，调用方按「未接通」呈现）。 */
export function panelTitleKeyOf(id: string): string | undefined {
  return panelSpec(id)?.titleKey;
}

/** 面板分类（未注册返回 `other`，与「未接通」的兜底呈现一致）。 */
export function panelCategoryOf(id: string): PanelCategory {
  return panelSpec(id)?.category ?? "other";
}

/** 解析 `mount` 的缺省值（第 5.4 节）。 */
export function resolvePanelMount(spec: PanelSpec): PanelMount {
  return { ...DEFAULT_PANEL_MOUNT, ...(spec.mount ?? {}) };
}

/** 解析 `read_only` 的缺省值（缺省 `true`；`false` 隐含要求 `repo.write`）。 */
export function resolvePanelReadOnly(spec: PanelSpec): boolean {
  return spec.readOnly ?? true;
}

/**
 * 面板设置项的**应用设置键**（`app_settings.key`）。
 *
 * 规则：`panel.<panel_id>.<key>` —— 面板设置**按面板隔离**，键空间不重叠
 * （`docs/spec/panel-standard.md` 第 5.3 节）。插件面板的 `panel_id` 自带
 * `plugin.<plugin_id>.` 前缀，因此插件设置天然落在自己的键空间内。
 */
export function panelSettingStorageKey(panelId: string, key: string): string {
  return `panel.${panelId}.${key}`;
}

/**
 * 面板设置值的**归一化**：把 `app_settings` 里的原始值按声明转成标量。
 *
 * 规则本体在 `settingValue.ts` 的 [`normalizeDeclaredValue`]（宿主项与面板项共用一份，
 * 避免两套解析规则漂移）；这里只做"按面板 id + key 找声明"。
 *
 * 放在注册表旁边而不是各面板里：`kind` 与 `default` 只有这一份权威（第 5.3 节）。
 */
export function normalizePanelSettingValue(
  panelId: string,
  key: string,
  raw: unknown,
): PanelSettingValue | undefined {
  const decl = panelSpec(panelId)?.settings?.find((setting) => setting.key === key);
  if (!decl) return undefined;
  return normalizeDeclaredValue(decl, raw);
}

/**
 * 面板标签条高度（与 CSS 变量 `--dv-tabs-and-actions-container-height` 一致）。
 */
export const PANEL_HEADER_HEIGHT = 16;

/** 正文内容最小尺寸（近乎隐藏）。 */
export const PANEL_CONTENT_MIN = 6;

/**
 * 面板最小尺寸：**标签条保留且始终可见，6px 只约束正文**。
 *
 * dockview 默认最小为 100×100；此处放宽：
 * - 最小宽度 = 正文 6px（标签条在顶部，不占宽度）；
 * - 最小高度 = 标签条高度 16px + 正文 6px = 22px，使压扁后标签条仍可见、可再展开。
 */
export const PANEL_MIN_SIZE = {
  minimumWidth: PANEL_CONTENT_MIN,
  minimumHeight: PANEL_HEADER_HEIGHT + PANEL_CONTENT_MIN,
} as const;
