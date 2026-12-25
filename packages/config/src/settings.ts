/**
 * 应用设置：取值域、设置注册表（RFC 0010 决策 7 / `docs/spec/settings-standard.md`）。
 *
 * 「全部设置」是**应用级系统界面**：不进 `blueprints` 表、不受蓝图引擎管辖、不参与
 * `panel_layouts`；设置值只写全局库 `app_settings`（键值对，**不新增库表**）。
 *
 * 本文件是设置注册表的**单一事实来源**（宿主项 + 面板项 + 插件项），供界面、
 * 搜索与门禁 `pnpm check:settings` 共用。与 Rust `crates/hp-core/src/setting_types.rs`
 * 的取值域逐项对齐。
 */

import { allPanels, panelSettingStorageKey } from "./panels";
import { isBareId, isValidPluginId } from "./namespace";
import { normalizeDeclaredValue } from "./settingValue";

/** 界面主题。 */
export type Theme = "light" | "dark";

/** 界面语言。 */
export type Language = "zh-CN" | "zh-TW" | "en";

/** 应用设置键（宿主设置；也是 `app_settings.key`）。 */
export const SETTING_KEYS = {
  theme: "ui.theme",
  language: "ui.language",
  /** 保存布局时是否把 dockview 结构自动同步进默认蓝图（D59，默认开）。 */
  syncBlueprint: "layout.syncBlueprint",
  /** 体积单位制：二进制（KiB/MiB/GiB）或十进制（KB/MB/GB）；**永远按体积自适应**换单位。 */
  sizeUnit: "ui.sizeUnit",
  /** 日期格式（`iso` = YYYY-MM-DD / `us` = MM/DD/YYYY / `eu` = DD/MM/YYYY）。 */
  dateFormat: "ui.dateFormat",
  /** 日期之后是否再显示时间（HH:MM:SS）。 */
  dateShowTime: "ui.dateShowTime",
  /** 是否启用垂直「界面页」标签条（D124，默认开）。 */
  interfacePagesEnabled: "ui.interfacePagesEnabled",
  /** 「界面页」标签条停靠位置（D124，默认左侧）。 */
  interfacePagesPosition: "ui.interfacePagesPosition",
  /** 图形处理器偏好（`high_performance` 独显优先 / `system` 跟随系统 / `low_power` 核显优先，重启生效）。 */
  gpuPreference: "ui.gpuPreference",
  /** 图像渲染后端偏好（`auto` / `webgpu` / `canvas2d` / `dom`，RFC 0013，默认 auto）。 */
  imageBackend: "ui.imageBackend",
  /** 每帧分块上传预算（MiB，默认 32；只约束 LOD1 分块流）。 */
  imageUploadBudgetMB: "ui.imageUploadBudgetMB",
  /** 是否开启内置 MCP 服务（D119，默认关）。 */
  mcpEnabled: "mcp.enabled",
  /** MCP 服务监听端口（仅本机回环，默认 57321）。 */
  mcpPort: "mcp.port",
  /** MCP 是否允许写操作（复制/移动/重命名/回收站；默认关）。 */
  mcpAllowWrite: "mcp.allowWrite",
  /** AI 助手长期记忆作用域（预留配置，默认按仓库隔离 `repo`）。 */
  aiMemoryScope: "ai.memoryScope",
  /** AI 助手上下文压缩策略（默认 `hybrid` 混合三层架构）。 */
  aiCompressionStrategy: "ai.compressionStrategy",
  /** AI 助手触发上下文压缩的 Token 阈值（默认 8192）。 */
  aiCompressionTriggerTokens: "ai.compressionTriggerTokens",
  /** AI 助手保留的最近可撤销回合数（默认 10，另永久保留 Turn 0 初始状态）。 */
  aiUndoTurnLimit: "ai.undoTurnLimit",
  /** AI 助手写操作权限模式（默认 `confirm_writes`）。 */
  aiPermissionMode: "ai.permissionMode",
  /** AI 助手对话显示层级（`concise` / `standard` / `detailed`，默认 `standard`）。 */
  aiDisplayLevel: "ai.displayLevel",
  /** AI 助手回复完成与沙箱审批提示音（默认开）。 */
  aiNotificationSound: "ai.notificationSound",
  /** 双击面板标签时的窗口模式（默认 `fullscreen` 系统全屏；可切换为 `fullWindow` 全窗口）。 */
  panelTabDoubleClickMode: "ui.panelTabDoubleClickMode",
  /** 「返回上一界面」快捷键（默认 `Alt+Escape`，可自定义）。 */
  backInterfaceShortcut: "ui.shortcut.backInterface",
  /** 「回退到上一面板」快捷键（默认 `Escape`，可自定义，限定当前界面层）。 */
  backPanelShortcut: "ui.shortcut.backPanel",
  /** 打开「关于」页时自动检查一次 GitHub 新版本（D140，默认开）。 */
  autoCheckUpdate: "ui.autoCheckUpdate",
  /** 漫画页面缓存上限（MiB，默认 512）。 */
  cacheMangaMaxMB: "cache.mangaMaxMB",
  /** 漫画页面缓存过期天数（默认 7）。 */
  cacheMangaTtlDays: "cache.mangaTtlDays",
  /** 缩略图缓存上限（MiB，默认 1024）。 */
  cacheThumbMaxMB: "cache.thumbMaxMB",
  /** 缩略图缓存过期天数（默认 30）。 */
  cacheThumbTtlDays: "cache.thumbTtlDays",
  /** 播放器字幕/字体缓存上限（MiB，默认 256）。 */
  cachePlayerMaxMB: "cache.playerMaxMB",
  /** 播放器缓存过期天数（默认 7）。 */
  cachePlayerTtlDays: "cache.playerTtlDays",
  /** 诊断日志轮转上限（MiB，默认 5）。 */
  cacheLogMaxMB: "cache.logMaxMB",
  /** 自定义 FFmpeg 可执行文件或目录路径（空 = 自动解析）。 */
  ffmpegPath: "media.ffmpegPath",
  /** 自定义 FFprobe 可执行文件或目录路径（空 = 自动派生或自动解析）。 */
  ffprobePath: "media.ffprobePath",
} as const;

/** 默认主题：白天浅色。 */
export const DEFAULT_THEME: Theme = "light";

/** 默认语言：简体中文。 */
export const DEFAULT_LANGUAGE: Language = "zh-CN";

export function isTheme(value: string | null | undefined): value is Theme {
  return value === "light" || value === "dark";
}

export function isLanguage(value: string | null | undefined): value is Language {
  return value === "zh-CN" || value === "zh-TW" || value === "en";
}

/** D59：布局→蓝图自动同步开关是否开启（未设置 = 开）。 */
export function isSyncBlueprintEnabled(value: string | null | undefined): boolean {
  return value === null || value === undefined || value === "true";
}

// ============ 显示格式设置（2026-09；「全部设置 → 界面 → 其他设置」） ============

/**
 * 体积单位制：`binary` = 1024 进制（KiB / MiB / GiB…）、`decimal` = 1000 进制（KB / MB / GB…）。
 *
 * **永远按体积自适应换单位**（本版**没有**"固定 KiB"模式）：`1536` → `1.50 KiB`，
 * `1.5 GiB` 仍是 `1.50 GiB`。
 */
export const SIZE_UNITS = ["binary", "decimal"] as const;
export type SizeUnit = (typeof SIZE_UNITS)[number];

/** 缺省体积单位：二进制（KiB / MiB / GiB），与资源管理器口径一致。 */
export const DEFAULT_SIZE_UNIT: SizeUnit = "binary";

export function isSizeUnit(value: unknown): value is SizeUnit {
  return value === "binary" || value === "decimal";
}

/** 把（可能缺失/非法的）设置值收敛为合法单位制，调用方不必再判。 */
export function resolveSizeUnit(value: unknown): SizeUnit {
  return isSizeUnit(value) ? value : DEFAULT_SIZE_UNIT;
}

/** 日期格式三选（缺省 `iso` = YYYY-MM-DD）。 */
export const DATE_FORMATS = ["iso", "us", "eu"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

/** 缺省日期格式：`YYYY-MM-DD`。 */
export const DEFAULT_DATE_FORMAT: DateFormat = "iso";

export function isDateFormat(value: unknown): value is DateFormat {
  return value === "iso" || value === "us" || value === "eu";
}

export function resolveDateFormat(value: unknown): DateFormat {
  return isDateFormat(value) ? value : DEFAULT_DATE_FORMAT;
}

/** 日期后是否显示时间；缺省**不显示**（只到日）。 */
export const DEFAULT_DATE_SHOW_TIME = false;

export function resolveDateShowTime(value: unknown): boolean {
  return typeof value === "boolean" ? value : DEFAULT_DATE_SHOW_TIME;
}

// ============ 垂直「界面页」标签条设置（D124；「全部设置 → 界面 → 界面页」） ============

/**
 * 垂直「界面页」标签条：把蓝图里的每个**层**渲染成一条可点击的界面标签。
 *
 * 与 Edge 的垂直标签页逻辑一致（竖向排布、可分组、可折叠），但这里的标签切换的是
 * **应用内界面**（一层 = 一个界面，D51/D53/D54/D55/D60/D67），不做页面导航。
 */
export const INTERFACE_PAGES_POSITIONS = ["left", "right"] as const;
export type InterfacePagesPosition = (typeof INTERFACE_PAGES_POSITIONS)[number];

/** 缺省**启用**界面页（需求：默认启用）。 */
export const DEFAULT_INTERFACE_PAGES_ENABLED = true;

/** 缺省停靠**左侧**（需求：默认在左边）。 */
export const DEFAULT_INTERFACE_PAGES_POSITION: InterfacePagesPosition = "left";

export function isInterfacePagesPosition(value: unknown): value is InterfacePagesPosition {
  return value === "left" || value === "right";
}

export function resolveInterfacePagesEnabled(value: unknown): boolean {
  return typeof value === "boolean" ? value : DEFAULT_INTERFACE_PAGES_ENABLED;
}

export function resolveInterfacePagesPosition(value: unknown): InterfacePagesPosition {
  return isInterfacePagesPosition(value) ? value : DEFAULT_INTERFACE_PAGES_POSITION;
}

// ============ 双击面板标签全屏/全窗口模式（「全部设置 → 界面 → 快捷键」） ============

/** 双击面板标签页的行为模式：`fullscreen` 系统全屏 / `fullWindow` 应用内全窗口。 */
export const PANEL_TAB_DOUBLE_CLICK_MODES = ["fullscreen", "fullWindow"] as const;
export type PanelTabDoubleClickMode = (typeof PANEL_TAB_DOUBLE_CLICK_MODES)[number];

/** 缺省行为：系统全屏（`requestFullscreen()`）。 */
export const DEFAULT_PANEL_TAB_DOUBLE_CLICK_MODE: PanelTabDoubleClickMode = "fullscreen";

export function isPanelTabDoubleClickMode(value: unknown): value is PanelTabDoubleClickMode {
  return value === "fullscreen" || value === "fullWindow";
}

/** 把（可能缺失/非法的）设置值收敛为合法模式，默认 `fullscreen`。 */
export function resolvePanelTabDoubleClickMode(value: unknown): PanelTabDoubleClickMode {
  return isPanelTabDoubleClickMode(value) ? value : DEFAULT_PANEL_TAB_DOUBLE_CLICK_MODE;
}

// ==================== 图像渲染后端设置（D160；「全部设置 → 界面 → 性能」） ====================

/**
 * 图形处理器偏好（启动期绑定 WebView2 GPU 进程，重启生效）：
 * - `high_performance`：默认独显优先，无独显或不可用时自动回退核显；
 * - `system`：跟随系统与 WebView2 默认选择；
 * - `low_power`：核显优先（省电模式）。
 */
export const GPU_PREFERENCES = ["high_performance", "system", "low_power"] as const;
export type GpuPreference = (typeof GPU_PREFERENCES)[number];

/** 出厂默认：独显优先，核显自动回退。 */
export const DEFAULT_GPU_PREFERENCE: GpuPreference = "high_performance";

export function isGpuPreference(value: unknown): value is GpuPreference {
  return value === "high_performance" || value === "system" || value === "low_power";
}

/** 把（可能缺失/非法的）设置值收敛为合法 GPU 偏好。 */
export function resolveGpuPreference(value: unknown): GpuPreference {
  return isGpuPreference(value) ? value : DEFAULT_GPU_PREFERENCE;
}

/**
 * 图像查看器的渲染后端（RFC 0013）。`auto` 是出厂档：按运行时探测的阶梯自动选；
 * 后三档是**强制**档，只给排障用——它们跳过探测，直接按各自的降级链构造。
 */
export const IMAGE_BACKENDS = ["auto", "webgpu", "canvas2d", "dom"] as const;
export type ImageBackend = (typeof IMAGE_BACKENDS)[number];

/** 出厂默认：自动（探测可用则上 GPU，否则逐级降到 canvas2d / dom）。 */
export const DEFAULT_IMAGE_BACKEND: ImageBackend = "auto";

/** 每帧分块上传预算（MiB）：32 MiB ≈ 8 块 1024² 的 rgba8。只约束 LOD1 分块流。 */
export const DEFAULT_IMAGE_UPLOAD_BUDGET_MB = 32;

/** 预算的合法闭区间；越界值在读取处夹紧（RFC §9 的「读取处夹紧」）。 */
export const IMAGE_UPLOAD_BUDGET_MIN_MB = 4;
export const IMAGE_UPLOAD_BUDGET_MAX_MB = 256;

export function isImageBackend(value: unknown): value is ImageBackend {
  return (
    value === "auto" || value === "webgpu" || value === "canvas2d" || value === "dom"
  );
}

/** 把（可能缺失/非法的）设置值收敛为合法后端偏好。 */
export function resolveImageBackend(value: unknown): ImageBackend {
  return isImageBackend(value) ? value : DEFAULT_IMAGE_BACKEND;
}

/** 把预算（MiB）夹进 4–256；非有限数按默认值处理。 */
export function resolveImageUploadBudgetMB(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return DEFAULT_IMAGE_UPLOAD_BUDGET_MB;
  return Math.min(IMAGE_UPLOAD_BUDGET_MAX_MB, Math.max(IMAGE_UPLOAD_BUDGET_MIN_MB, Math.round(n)));
}

// ==================== MCP 服务设置（D119；「全部设置 → MCP」） ====================

/**
 * MCP 服务默认**关闭**。
 *
 * 关闭即不监听任何端口：外部进程无法读取本机库，也不存在"忘了关"的暴露面。
 */
export const DEFAULT_MCP_ENABLED = false;

/** MCP 服务默认端口（仅绑 `127.0.0.1`，不监听外网）。 */
export const DEFAULT_MCP_PORT = 57321;

/** 端口合法区间：避开特权端口与常见服务端口，允许 1024–65535。 */
export const MCP_PORT_MIN = 1024;
export const MCP_PORT_MAX = 65535;

/**
 * MCP 写操作默认**关闭**。
 *
 * 只读能力（查询仓库/文件/标签/相册）开启即可用；复制、移动、重命名、
 * 移入回收站必须由用户显式打开本开关。
 */
export const DEFAULT_MCP_ALLOW_WRITE = false;

export function resolveMcpEnabled(value: unknown): boolean {
  return typeof value === "boolean" ? value : DEFAULT_MCP_ENABLED;
}

export function resolveMcpPort(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value)) return DEFAULT_MCP_PORT;
  if (value < MCP_PORT_MIN || value > MCP_PORT_MAX) return DEFAULT_MCP_PORT;
  return value;
}

export function resolveMcpAllowWrite(value: unknown): boolean {
  return typeof value === "boolean" ? value : DEFAULT_MCP_ALLOW_WRITE;
}

// ==================== 更新检查设置（D140；「全部设置 → 关于 → 更新」） ====================

/**
 * **自动检查更新**默认开启。
 *
 * 更新走 GitHub Releases（`docs/spec/commands-events.md` §3.19）：只发一个匿名
 * `GET /releases` 读 tag，不上传任何本机数据。默认开是为了让用户知道有新版本，
 * 关掉后只有手动点「检查更新」才会发请求。
 *
 * 触发时机是**打开「关于」页时检查一次**（每次挂载一次，不后台轮询、不在启动时
 * 偷偷发请求）：用户没打开关于页就不该有网络行为。
 */
export const DEFAULT_AUTO_CHECK_UPDATE = true;

export function resolveAutoCheckUpdate(value: unknown): boolean {
  return typeof value === "boolean" ? value : DEFAULT_AUTO_CHECK_UPDATE;
}

// ============================== 设置注册表 ==============================

/** 设置**大类**（封闭枚举，顺序即界面的固定顺序）。 */
export const SETTING_CATEGORIES = [
  "interface",
  "blueprint",
  "panel",
  "plugin",
  "language",
  "mcp",
  "ai",
  "system",
  "about",
] as const;
export type SettingCategory = (typeof SETTING_CATEGORIES)[number];

/**
 * 设置项的取值控件类型：**只取控件的输入类 6 种**。
 *
 * 设置项是**值**不是动作，因此 `button` 不允许；布局/展示/集合/反馈类的 `kind`
 * 用作设置项即硬错误（与面板设置同一份白名单）。
 */
export const SETTING_INPUT_KINDS = [
  "switch",
  "textInput",
  "numberInput",
  "select",
  "slider",
  "checkbox",
] as const;
export type SettingInputKind = (typeof SETTING_INPUT_KINDS)[number];

/** 设置值：一律是标量（不接受嵌套对象或任意表达式，同 D32 口径）。 */
export type SettingValue = string | number | boolean;

/** 设置项作用域（缺省 `app`）。 */
export type SettingScope = "app" | "repo";

/** 归属：宿主 / 某面板 / 某插件。 */
export type SettingOwner =
  | { kind: "system" }
  | { kind: "panel"; id: string }
  | { kind: "plugin"; id: string };

/**
 * `select` 的可选项。
 *
 * **规范缺口（如实记录）**：`docs/spec/settings-standard.md` 第 5 节的声明参数列表
 * 没有列 `options`，但 `select` 没有选项就无法渲染。本实现补上该字段并按硬错误校验
 * （见 `validateSettingDecl`），已作为规范缺口上报，未自行改规范。
 */
export interface SettingOption {
  value: string;
  title_key: string;
}

/** 一条设置项声明（纯数据；宿主项 / 面板项 / 插件项**同形**，只有 `owner` 不同）。 */
export interface SettingDecl {
  /** 稳定 id（也是落库键的组成部分）。 */
  id: string;
  category: SettingCategory;
  owner: SettingOwner;
  /** i18n 键（D27）；不得内联文字。 */
  title_key: string;
  kind: SettingInputKind;
  /** 缺省值；不写即「未设置」。 */
  default?: SettingValue;
  /** `select` 的可选项。 */
  options?: readonly SettingOption[];
  /**
   * **该项之前画一条横线**（设置列表内的分组分隔符；纯展示）。
   *
   * 与面板设置同形（`docs/spec/panel-standard.md` 第 5.3 节）：本版只做一级分隔线，
   * 不做分组标题、不做嵌套/折叠，因此**不需要 i18n 键**（D27 无文案可译）。
   */
  divider_before?: boolean;
  scope?: SettingScope;
  requires_capability?: string;
  /** 搜索补充关键词（第 6 节）。 */
  keywords?: readonly string[];
  /** 右侧分节标题的 i18n 键；缺省用 `owner` 的分节。 */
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

/** 落库键（`app_settings.key`）。规则与 Rust `SettingDecl::storage_key` 一致。 */
export function settingStorageKey(decl: SettingDecl): string {
  switch (decl.owner.kind) {
    case "panel":
      return panelSettingStorageKey(decl.owner.id, decl.id);
    case "plugin":
      return `plugin.${decl.owner.id}.${decl.id}`;
    default:
      return decl.id;
  }
}

/**
 * 宿主设置声明（现有三项设置迁入；**零行为变化**）。
 *
 * 与旧口径逐项对齐：`ui.theme` 默认浅色、`ui.language` 默认简体中文、
 * `layout.syncBlueprint` 未设置 = 开。
 */
export const SYSTEM_SETTING_DECLS: readonly SettingDecl[] = [
  {
    id: SETTING_KEYS.theme,
    category: "interface",
    owner: { kind: "system" },
    title_key: "settings.interface.theme",
    kind: "select",
    default: DEFAULT_THEME,
    options: [
      { value: "light", title_key: "settings.interface.theme.light" },
      { value: "dark", title_key: "settings.interface.theme.dark" },
    ],
    keywords: ["theme", "dark", "light", "主题", "深色", "浅色"],
    section_key: "settings.section.appearance",
  },
  // 显示格式三项（2026-09）：跨面板共用的**通用**口径，因此是宿主项而不是某个面板的设置项
  // ——「界面 → 其他设置」分节（大类是封闭枚举，不新增大类，用 `section_key` 分节）。
  {
    id: SETTING_KEYS.sizeUnit,
    category: "interface",
    owner: { kind: "system" },
    title_key: "settings.interface.sizeUnit",
    kind: "select",
    default: DEFAULT_SIZE_UNIT,
    options: [
      { value: "binary", title_key: "settings.interface.sizeUnit.binary" },
      { value: "decimal", title_key: "settings.interface.sizeUnit.decimal" },
    ],
    keywords: ["size", "unit", "KiB", "MiB", "GiB", "KB", "MB", "GB", "体积", "大小", "单位"],
    section_key: "settings.section.other",
  },
  {
    id: SETTING_KEYS.dateFormat,
    category: "interface",
    owner: { kind: "system" },
    title_key: "settings.interface.dateFormat",
    kind: "select",
    default: DEFAULT_DATE_FORMAT,
    options: [
      { value: "iso", title_key: "settings.interface.dateFormat.iso" },
      { value: "us", title_key: "settings.interface.dateFormat.us" },
      { value: "eu", title_key: "settings.interface.dateFormat.eu" },
    ],
    keywords: ["date", "format", "iso", "日期", "日期格式"],
    section_key: "settings.section.other",
  },
  {
    id: SETTING_KEYS.dateShowTime,
    category: "interface",
    owner: { kind: "system" },
    title_key: "settings.interface.dateShowTime",
    kind: "switch",
    default: DEFAULT_DATE_SHOW_TIME,
    keywords: ["time", "clock", "hh:mm:ss", "时间", "時分秒"],
    section_key: "settings.section.other",
  },
  // 垂直「界面页」标签条两项（D124）：**独立分节**而不是塞进「其他设置」——
  // 它是界面骨架的一部分（是否显示、停在哪一侧），和日期/体积这类显示格式不是一回事。
  {
    id: SETTING_KEYS.interfacePagesEnabled,
    category: "interface",
    owner: { kind: "system" },
    title_key: "settings.interface.interfacePagesEnabled",
    kind: "switch",
    default: DEFAULT_INTERFACE_PAGES_ENABLED,
    keywords: ["interface", "pages", "vertical", "tabs", "side bar", "界面页", "垂直标签", "标签条"],
    section_key: "settings.section.interfacePages",
  },
  {
    id: SETTING_KEYS.interfacePagesPosition,
    category: "interface",
    owner: { kind: "system" },
    title_key: "settings.interface.interfacePagesPosition",
    kind: "select",
    default: DEFAULT_INTERFACE_PAGES_POSITION,
    options: [
      { value: "left", title_key: "settings.interface.interfacePagesPosition.left" },
      { value: "right", title_key: "settings.interface.interfacePagesPosition.right" },
    ],
    keywords: ["position", "side", "left", "right", "位置", "左侧", "右侧", "左右"],
    section_key: "settings.section.interfacePages",
  },
  // 图像渲染后端与 GPU 偏好（RFC 0013 / D160）：**独立「性能」分节**——它们不影响任何界面布局，
  // 只影响渲染性能与功耗，混进「其他设置」会让排障时找不到。
  {
    id: SETTING_KEYS.gpuPreference,
    category: "interface",
    owner: { kind: "system" },
    title_key: "settings.interface.gpuPreference",
    kind: "select",
    default: DEFAULT_GPU_PREFERENCE,
    options: [
      { value: "high_performance", title_key: "settings.interface.gpuPreference.highPerformance" },
      { value: "system", title_key: "settings.interface.gpuPreference.system" },
      { value: "low_power", title_key: "settings.interface.gpuPreference.lowPower" },
    ],
    keywords: [
      "gpu",
      "discrete",
      "integrated",
      "graphics",
      "nvidia",
      "amd",
      "intel",
      "显卡",
      "独显",
      "核显",
      "集显",
      "性能",
      "省电",
    ],
    section_key: "settings.section.performance",
  },
  {
    id: SETTING_KEYS.imageBackend,
    category: "interface",
    owner: { kind: "system" },
    title_key: "settings.interface.imageBackend",
    kind: "select",
    default: DEFAULT_IMAGE_BACKEND,
    options: [
      { value: "auto", title_key: "settings.interface.imageBackend.auto" },
      { value: "webgpu", title_key: "settings.interface.imageBackend.webgpu" },
      { value: "canvas2d", title_key: "settings.interface.imageBackend.canvas2d" },
      { value: "dom", title_key: "settings.interface.imageBackend.dom" },
    ],
    keywords: ["image", "render", "backend", "gpu", "webgpu", "canvas", "图像", "渲染", "后端"],
    section_key: "settings.section.performance",
  },
  {
    id: SETTING_KEYS.imageUploadBudgetMB,
    category: "interface",
    owner: { kind: "system" },
    title_key: "settings.interface.imageUploadBudgetMB",
    kind: "numberInput",
    default: DEFAULT_IMAGE_UPLOAD_BUDGET_MB,
    keywords: ["image", "upload", "budget", "memory", "上传", "预算", "显存"],
    section_key: "settings.section.performance",
  },
  {
    id: SETTING_KEYS.panelTabDoubleClickMode,
    category: "interface",
    owner: { kind: "system" },
    title_key: "settings.interface.panelTabDoubleClickMode",
    kind: "select",
    default: DEFAULT_PANEL_TAB_DOUBLE_CLICK_MODE,
    options: [
      { value: "fullscreen", title_key: "settings.interface.panelTabDoubleClickMode.fullscreen" },
      { value: "fullWindow", title_key: "settings.interface.panelTabDoubleClickMode.fullWindow" },
    ],
    keywords: ["double click", "tab", "fullscreen", "full window", "双击", "标签", "全屏", "全窗口"],
    section_key: "settings.section.shortcuts",
  },
  {
    id: SETTING_KEYS.backPanelShortcut,
    category: "interface",
    owner: { kind: "system" },
    title_key: "settings.interface.backPanelShortcut",
    kind: "textInput",
    default: "Escape",
    keywords: ["shortcut", "hotkey", "back", "panel", "escape", "esc", "快捷键", "回退", "上一面板"],
    section_key: "settings.section.shortcuts",
  },
  {
    id: SETTING_KEYS.backInterfaceShortcut,
    category: "interface",
    owner: { kind: "system" },
    title_key: "settings.interface.backInterfaceShortcut",
    kind: "textInput",
    default: "Alt+Escape",
    keywords: ["shortcut", "hotkey", "back", "escape", "esc", "alt", "快捷键", "返回", "上一界面"],
    section_key: "settings.section.shortcuts",
  },
  {
    id: SETTING_KEYS.language,
    category: "language",
    owner: { kind: "system" },
    title_key: "settings.language.interface",
    kind: "select",
    default: DEFAULT_LANGUAGE,
    options: [
      { value: "zh-CN", title_key: "menubar.language.zhCN" },
      { value: "zh-TW", title_key: "menubar.language.zhTW" },
      { value: "en", title_key: "menubar.language.en" },
    ],
    keywords: ["language", "locale", "语言", "語言"],
    section_key: "settings.section.language",
  },
  {
    id: SETTING_KEYS.syncBlueprint,
    category: "blueprint",
    owner: { kind: "system" },
    title_key: "settings.blueprint.syncOnSave",
    kind: "switch",
    default: true,
    keywords: ["blueprint", "layout", "sync", "蓝图", "布局", "同步"],
    section_key: "settings.section.blueprintSync",
  },
  // MCP 服务三项（D119）。为什么独立成大类而不是塞进「界面」：这是**外部进程
  // 接入本机数据**的边界，开关、端口与写权限必须集中在一处可见可关，
  // 和界面观感无关；塞进「界面」会让"关闭外部访问"藏在观感选项里。
  {
    id: SETTING_KEYS.mcpEnabled,
    category: "mcp",
    owner: { kind: "system" },
    title_key: "settings.mcp.enabled",
    kind: "switch",
    default: DEFAULT_MCP_ENABLED,
    keywords: ["mcp", "server", "model context protocol", "服务", "外部访问"],
    section_key: "settings.section.mcpServer",
  },
  {
    id: SETTING_KEYS.mcpPort,
    category: "mcp",
    owner: { kind: "system" },
    title_key: "settings.mcp.port",
    kind: "numberInput",
    default: DEFAULT_MCP_PORT,
    keywords: ["mcp", "port", "端口", "监听"],
    section_key: "settings.section.mcpServer",
  },
  {
    id: SETTING_KEYS.mcpAllowWrite,
    category: "mcp",
    owner: { kind: "system" },
    title_key: "settings.mcp.allowWrite",
    kind: "switch",
    default: DEFAULT_MCP_ALLOW_WRITE,
    divider_before: true,
    keywords: ["mcp", "write", "copy", "move", "trash", "写", "复制", "移动", "回收站"],
    section_key: "settings.section.mcpServer",
  },
  {
    id: SETTING_KEYS.aiMemoryScope,
    category: "ai",
    owner: { kind: "system" },
    title_key: "settings.ai.memoryScope",
    kind: "select",
    default: "repo",
    options: [
      { value: "repo", title_key: "settings.ai.memoryScope.repo" },
      { value: "global", title_key: "settings.ai.memoryScope.global" },
    ],
    keywords: ["ai", "memory", "repo", "global", "长期记忆", "仓库隔离"],
    section_key: "settings.section.aiBehavior",
  },
  {
    id: SETTING_KEYS.aiCompressionStrategy,
    category: "ai",
    owner: { kind: "system" },
    title_key: "settings.ai.compressionStrategy",
    kind: "select",
    default: "hybrid",
    options: [
      { value: "hybrid", title_key: "settings.ai.compressionStrategy.hybrid" },
      { value: "observation_masking", title_key: "settings.ai.compressionStrategy.masking" },
      { value: "lumisona", title_key: "settings.ai.compressionStrategy.lumisona" },
    ],
    keywords: ["ai", "context", "compression", "lumisona", "上下文压缩"],
    section_key: "settings.section.aiBehavior",
  },
  {
    id: SETTING_KEYS.aiCompressionTriggerTokens,
    category: "ai",
    owner: { kind: "system" },
    title_key: "settings.ai.compressionTriggerTokens",
    kind: "numberInput",
    default: 8192,
    keywords: ["ai", "tokens", "compression", "trigger", "阈值"],
    section_key: "settings.section.aiBehavior",
  },
  {
    id: SETTING_KEYS.aiUndoTurnLimit,
    category: "ai",
    owner: { kind: "system" },
    title_key: "settings.ai.undoTurnLimit",
    kind: "numberInput",
    default: 10,
    keywords: ["ai", "undo", "rollback", "turns", "撤销", "回退"],
    section_key: "settings.section.aiSafety",
  },
  {
    id: SETTING_KEYS.aiPermissionMode,
    category: "ai",
    owner: { kind: "system" },
    title_key: "settings.ai.permissionMode",
    kind: "select",
    default: "confirm_writes",
    options: [
      { value: "readonly_only", title_key: "settings.ai.permissionMode.readonly" },
      { value: "confirm_writes", title_key: "settings.ai.permissionMode.confirm" },
      { value: "auto_allow_safe", title_key: "settings.ai.permissionMode.autoSafe" },
    ],
    keywords: ["ai", "permission", "sandbox", "沙箱", "权限"],
    section_key: "settings.section.aiSafety",
  },
  {
    id: SETTING_KEYS.aiDisplayLevel,
    category: "ai",
    owner: { kind: "system" },
    title_key: "settings.ai.displayLevel",
    kind: "select",
    default: "standard",
    options: [
      { value: "concise", title_key: "settings.ai.displayLevel.concise" },
      { value: "standard", title_key: "settings.ai.displayLevel.standard" },
      { value: "detailed", title_key: "settings.ai.displayLevel.detailed" },
    ],
    keywords: ["ai", "display", "level", "verbosity", "显示层级", "精简", "详细"],
    section_key: "settings.section.aiBehavior",
  },
  {
    id: SETTING_KEYS.aiNotificationSound,
    category: "ai",
    owner: { kind: "system" },
    title_key: "settings.ai.notificationSound",
    kind: "switch",
    default: true,
    keywords: ["ai", "sound", "audio", "notification", "提示音", "声音"],
    section_key: "settings.section.aiBehavior",
  },
  // 系统与存储：运行时缓存配额/TTL 清理、日志轮转与 FFmpeg 路径解析。
  {
    id: SETTING_KEYS.cacheMangaMaxMB,
    category: "system",
    owner: { kind: "system" },
    title_key: "settings.system.cacheMangaMaxMB",
    kind: "numberInput",
    default: 512,
    min: 64,
    max: 32768,
    step: 64,
    keywords: ["cache", "manga", "storage", "缓存", "漫画", "空间", "上限"],
    section_key: "settings.section.systemCache",
  },
  {
    id: SETTING_KEYS.cacheMangaTtlDays,
    category: "system",
    owner: { kind: "system" },
    title_key: "settings.system.cacheMangaTtlDays",
    kind: "numberInput",
    default: 7,
    min: 1,
    max: 365,
    step: 1,
    keywords: ["cache", "manga", "ttl", "days", "缓存", "漫画", "过期", "天数"],
    section_key: "settings.section.systemCache",
  },
  {
    id: SETTING_KEYS.cacheThumbMaxMB,
    category: "system",
    owner: { kind: "system" },
    title_key: "settings.system.cacheThumbMaxMB",
    kind: "numberInput",
    default: 1024,
    min: 128,
    max: 65536,
    step: 128,
    keywords: ["cache", "thumbnail", "storage", "缓存", "缩略图", "空间", "上限"],
    section_key: "settings.section.systemCache",
  },
  {
    id: SETTING_KEYS.cacheThumbTtlDays,
    category: "system",
    owner: { kind: "system" },
    title_key: "settings.system.cacheThumbTtlDays",
    kind: "numberInput",
    default: 30,
    min: 1,
    max: 365,
    step: 1,
    keywords: ["cache", "thumbnail", "ttl", "days", "缓存", "缩略图", "过期", "天数"],
    section_key: "settings.section.systemCache",
  },
  {
    id: SETTING_KEYS.cachePlayerMaxMB,
    category: "system",
    owner: { kind: "system" },
    title_key: "settings.system.cachePlayerMaxMB",
    kind: "numberInput",
    default: 256,
    min: 64,
    max: 16384,
    step: 64,
    keywords: ["cache", "player", "subtitle", "font", "缓存", "播放器", "字幕", "字体"],
    section_key: "settings.section.systemCache",
  },
  {
    id: SETTING_KEYS.cachePlayerTtlDays,
    category: "system",
    owner: { kind: "system" },
    title_key: "settings.system.cachePlayerTtlDays",
    kind: "numberInput",
    default: 7,
    min: 1,
    max: 365,
    step: 1,
    keywords: ["cache", "player", "ttl", "days", "缓存", "播放器", "过期", "天数"],
    section_key: "settings.section.systemCache",
  },
  {
    id: SETTING_KEYS.cacheLogMaxMB,
    category: "system",
    owner: { kind: "system" },
    title_key: "settings.system.cacheLogMaxMB",
    kind: "numberInput",
    default: 5,
    min: 1,
    max: 100,
    step: 1,
    keywords: ["log", "debug", "rotate", "日志", "轮转", "上限"],
    section_key: "settings.section.systemCache",
  },
  {
    id: SETTING_KEYS.ffmpegPath,
    category: "system",
    owner: { kind: "system" },
    title_key: "settings.system.ffmpegPath",
    kind: "textInput",
    default: "",
    keywords: ["ffmpeg", "media", "video", "path", "路径", "视频", "转码"],
    section_key: "settings.section.systemFfmpeg",
  },
  {
    id: SETTING_KEYS.ffprobePath,
    category: "system",
    owner: { kind: "system" },
    title_key: "settings.system.ffprobePath",
    kind: "textInput",
    default: "",
    keywords: ["ffprobe", "media", "video", "path", "路径", "探测"],
    section_key: "settings.section.systemFfmpeg",
  },
  // 更新检查（D140）。为什么放在「关于」大类而不是「界面」：这是**版本与更新**的
  // 事实区（版本号、构建时间、许可证、GitHub 链接都在同一屏），开关留在它旁边
  // 才看得出"关掉自动检查"意味着什么；塞进「界面」会变成一条孤立的网络开关。
  {
    id: SETTING_KEYS.autoCheckUpdate,
    category: "about",
    owner: { kind: "system" },
    title_key: "settings.about.autoCheckUpdate",
    kind: "switch",
    default: DEFAULT_AUTO_CHECK_UPDATE,
    keywords: ["update", "check", "version", "github", "更新", "检查更新", "版本", "自动"],
    section_key: "settings.section.aboutUpdate",
  },
];

/**
 * 面板设置声明（由**面板注册表**派生，第 5.3 节）。
 *
 * 面板设置值按面板隔离：落库键 `panel.<panel_id>.<key>`。
 */
export function panelSettingDecls(): readonly SettingDecl[] {
  const out: SettingDecl[] = [];
  for (const panel of allPanels()) {
    for (const setting of panel.settings ?? []) {
      out.push({
        id: setting.key,
        category: "panel",
        owner: { kind: "panel", id: panel.id },
        title_key: setting.title_key,
        kind: setting.kind,
        default: setting.default,
        // `options` 只对 `select` 有意义（面板标准第 5.3 节 + 设置标准第 5 节）。
        options: setting.options,
        // 分组分隔线是同形的展示字段（不参与取值与校验）。
        divider_before: setting.divider_before,
        scope: setting.scope,
        requires_capability: setting.requires_capability,
        section_key: setting.section_key,
        advanced: setting.advanced,
        min: setting.min,
        max: setting.max,
        step: setting.step,
      });
    }
  }
  return out;
}

// ============================== 插件设置（`settingsSection` 贡献点） ==============================

/** 插件经 `settingsSection` 声明的一组设置项。 */
export interface PluginSettingsSection {
  /** 插件 id（manifest `id`）。 */
  plugin_id: string;
  /** 该分节的 i18n 键。 */
  title_key: string;
  /** 归入哪个大类（**不得新增大类**）。 */
  category: SettingCategory;
  settings: readonly {
    key: string;
    kind: SettingInputKind;
    title_key: string;
    default?: SettingValue;
    options?: readonly SettingOption[];
    scope?: SettingScope;
    requires_capability?: string;
    keywords?: readonly string[];
  }[];
}

let pluginSections: PluginSettingsSection[] = [];

/** 登记插件的设置分节（宿主在插件加载/启用后调用）。 */
export function registerPluginSettingsSections(
  sections: readonly PluginSettingsSection[],
): void {
  if (sections.length === 0) return;
  const next = [...pluginSections];
  for (const section of sections) {
    if (!isValidPluginId(section.plugin_id)) continue;
    if (!SETTING_CATEGORIES.includes(section.category)) continue;
    const at = next.findIndex((s) => s.plugin_id === section.plugin_id);
    if (at >= 0) next[at] = section;
    else next.push(section);
  }
  pluginSections = next;
}

/** 注销某插件的设置分节（卸载/禁用）；**值保留**在 `app_settings` 里（第 7 节）。 */
export function unregisterPluginSettingsSections(pluginId?: string): void {
  pluginSections = pluginId ? pluginSections.filter((s) => s.plugin_id !== pluginId) : [];
}

/** 当前已登记的插件设置分节。 */
export function pluginSettingsSections(): readonly PluginSettingsSection[] {
  return pluginSections;
}

/** 插件设置声明（由已登记的分节展平）。 */
export function pluginSettingDecls(): readonly SettingDecl[] {
  const out: SettingDecl[] = [];
  for (const section of pluginSections) {
    for (const setting of section.settings) {
      out.push({
        id: setting.key,
        category: section.category,
        owner: { kind: "plugin", id: section.plugin_id },
        title_key: setting.title_key,
        kind: setting.kind,
        default: setting.default,
        options: setting.options,
        scope: setting.scope,
        requires_capability: setting.requires_capability,
        keywords: setting.keywords,
        section_key: section.title_key,
      });
    }
  }
  return out;
}

/** 全部设置项（宿主 + 面板 + 插件）。 */
export function allSettingDecls(): readonly SettingDecl[] {
  return [...SYSTEM_SETTING_DECLS, ...panelSettingDecls(), ...pluginSettingDecls()];
}

/** 按落库键取设置声明（未注册返回 `undefined`）。 */
export function settingDeclByKey(key: string): SettingDecl | undefined {
  return allSettingDecls().find((d) => settingStorageKey(d) === key);
}

/**
 * **宿主设置值**的归一化：按声明把 `app_settings` 里的原始值转成标量。
 *
 * 规则本体与面板项共用同一份内核（`settingValue.ts` 的 `normalizeDeclaredValue`），
 * 因此"非法取值回落声明缺省、`select` 越界回落缺省"的口径处处一致。
 * 未注册的键返回 `undefined`（写入路径同样按未知键拒绝，见契约 3.13 规则①）。
 */
export function normalizeHostSettingValue(key: string, raw: unknown): SettingValue | undefined {
  const decl = settingDeclByKey(key);
  if (!decl) return undefined;
  return normalizeDeclaredValue(decl, raw);
}

/** 某大类下的设置项。 */
export function settingDeclsOfCategory(category: SettingCategory): readonly SettingDecl[] {
  return allSettingDecls().filter((d) => d.category === category);
}

// ============================== 校验 ==============================

/** 设置项 id 规则（`^[a-z][a-z0-9._-]{0,63}$`），与 Rust 同口径。 */
export function isValidSettingId(id: string): boolean {
  return isBareId(id);
}

/**
 * 校验一条设置项声明；返回全部**硬错误**（空 = 可注册/可渲染）。
 *
 * 逐条对应 `docs/spec/settings-standard.md` 第 8 节 + 面板标准第 7.1 节。
 */
export function validateSettingDecl(
  decl: SettingDecl,
  ctx: { takenKeys?: readonly string[]; registeredPanels?: readonly string[] } = {},
): string[] {
  const errors: string[] = [];
  const key = settingStorageKey(decl);

  if (!isValidSettingId(decl.id)) {
    errors.push(`设置项 id 不合命名规则（^[a-z][a-z0-9._-]{0,63}$）: ${decl.id}`);
  }
  if (!SETTING_CATEGORIES.includes(decl.category)) {
    errors.push(`设置项 ${decl.id} 的 category 不在设置大类内: ${decl.category}`);
  }
  if (decl.owner.kind !== "system" && !decl.owner.id.trim()) {
    errors.push(`设置项 ${decl.id} 的 owner.id 缺失（${decl.owner.kind} 归属必需）`);
  }
  if (
    decl.owner.kind === "panel" &&
    ctx.registeredPanels &&
    !ctx.registeredPanels.includes(decl.owner.id)
  ) {
    errors.push(`设置项 ${decl.id} 的 owner.id 未注册: ${decl.owner.id}`);
  }
  if (!decl.title_key.trim()) {
    errors.push(`设置项 ${decl.id} 缺少 title_key（D27：不得内联文字）`);
  }
  if (!SETTING_INPUT_KINDS.includes(decl.kind)) {
    errors.push(
      `设置项 ${decl.id} 的 kind 不是输入类控件: ${decl.kind}（允许 ${SETTING_INPUT_KINDS.join("/")}）`,
    );
  }
  if (decl.kind === "select" && (decl.options?.length ?? 0) === 0) {
    errors.push(`设置项 ${decl.id} 是 select 但没有 options（无法渲染）`);
  }
  if (decl.default !== undefined) {
    const matchesKind =
      (decl.kind === "switch" || decl.kind === "checkbox")
        ? typeof decl.default === "boolean"
        : decl.kind === "numberInput" || decl.kind === "slider"
          ? typeof decl.default === "number"
          : typeof decl.default === "string";
    if (!matchesKind) {
      errors.push(`设置项 ${decl.id} 的 default 与 kind（${decl.kind}）不匹配`);
    }
  }
  if (decl.scope !== undefined && decl.scope !== "app" && decl.scope !== "repo") {
    errors.push(`设置项 ${decl.id} 的 scope 非法: ${decl.scope}`);
  }
  if (ctx.takenKeys?.includes(key)) {
    errors.push(`设置项落库键冲突（不覆盖、不合并）: ${key}`);
  }
  return errors;
}
