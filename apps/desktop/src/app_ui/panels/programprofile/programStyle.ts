/**
 * 程序档案面板的**样式**（面板设置 `style`，纯逻辑、无 React / Tauri 依赖）。
 *
 * 用户 2026-12-08 裁决（D262 / 规划 §8.2）：**样式切换的槽位先建好，样式 2 待定**。
 * 目前一种：
 *
 * - `poster`（样式 1，海报式）：封面在左、信息在右；窄面板下改竖排
 *   （判据用**容器查询**而不是面板最小宽度——D224 / D226 已定的口径）。
 *
 * ## 如实登记的过渡态（规划 §8.2）
 *
 * `select` 只有**一个**候选，下拉点开只有一项——这看起来像半成品。保留它的理由是
 * 用户明确要求"支持样式切换"：把槽位与消费点先建好，加样式 2 时只需
 * 「加一个 option + 加一段 CSS + 在 `PROGRAM_STYLES` 加一项」，**零结构改动**；
 * 若无这个槽位，第二个样式会变成"改面板骨架"的活。
 *
 * 门禁要求 `select` 必须有 `options`（`tools/panels/registry.mjs`），一项也合法。
 * **待样式 2 定了，这一条说明应删除。**
 *
 * 取值域与设置声明（`packages/config/src/panels.ts` 的 `programprofile` 面板
 * `settings`）**逐项一致**，门禁会拿两边对账；非法取值一律回落缺省。
 */

/** 面板设置键的短名（落库键 = `panel.programprofile.style`）。 */
export const PROGRAM_STYLE_SETTING_KEY = "style";

/**
 * 取值域（顺序即设置界面里的顺序）。
 *
 * **加样式 2 时唯一要动的地方**（外加一段 CSS 与一个 option）。
 */
export const PROGRAM_STYLES = ["poster"] as const;

/** 样式取值。 */
export type ProgramStyle = (typeof PROGRAM_STYLES)[number];

/** 缺省样式（与设置声明的 `default` 同源）。 */
export const DEFAULT_PROGRAM_STYLE: ProgramStyle = "poster";

/** 归一化：只认取值域内的字符串，其余回落缺省（失败方向 = 画得出来，不是空白面板）。 */
export function normalizeProgramStyle(raw: unknown): ProgramStyle {
  return typeof raw === "string" && (PROGRAM_STYLES as readonly string[]).includes(raw)
    ? (raw as ProgramStyle)
    : DEFAULT_PROGRAM_STYLE;
}

/** 样式 → i18n 键（设置项候选文案）。 */
export function programStyleTitleKey(style: ProgramStyle): string {
  return `program.settings.style.${style}`;
}

// ============================== 七块内容的缺值口径 ==============================

/**
 * 样式 1（海报式）的**七个内容块**（R7 / 规划 §8.3）。
 *
 * 这一份是**门禁的对账基准**：`tools/panels/program-profile.mjs` 断言面板实现里
 * 每一块都有一处渲染 + 一条缺值路径。新增/删除块时必须同时改这里——
 * 否则门禁会红（这是有意的，块数是用户明确要求的"七块"）。
 */
export const PROGRAM_PROFILE_BLOCKS = [
  { key: "cover", i18n: "program.profile.cover", fallback: "textCover" },
  { key: "name", i18n: "program.profile.name", fallback: "placeholder" },
  { key: "version", i18n: "program.profile.version", fallback: "placeholder" },
  { key: "description", i18n: "program.profile.description", fallback: "placeholder" },
  { key: "tags", i18n: "program.profile.tags", fallback: "collapse" },
  { key: "launch", i18n: "program.profile.launch", fallback: "never" },
  { key: "stats", i18n: "program.profile.stats", fallback: "placeholder" },
] as const;

export type ProgramProfileBlockKey = (typeof PROGRAM_PROFILE_BLOCKS)[number]["key"];

/**
 * 某块的**缺值形态**（决定渲染分支，不是文案）。
 *
 * - `textCover`：恒可画（文字封面），**不存在空态**；
 * - `placeholder`：缺值渲染 `—`，**不省略该行**（与元数据面板同口径）；
 * - `collapse`：整块收起（tag / 标记各自独立收起，不是显示"暂无"）；
 * - `never`：启动按钮**永远显示**（未设主 exe 时可点并就地展开候选）。
 */
export function blockFallback(key: ProgramProfileBlockKey): string {
  return PROGRAM_PROFILE_BLOCKS.find((b) => b.key === key)?.fallback ?? "placeholder";
}
