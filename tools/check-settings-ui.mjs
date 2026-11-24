/**
 * 设置行排版自检（`docs/spec/settings-standard.md` 第 2 节规则 8 / D243）。
 *
 * 守的是「一行设置项长什么样」这条**排版口径**，不是注册表合法性（那是
 * `pnpm check:settings` 的事）：
 *   1. 控制件贴行尾——`.settings-row-value` 用 `justify-content: flex-end`；
 *   2. 「恢复默认」在控制件**左边**——DOM 顺序（按钮先于控制件）即视觉顺序，
 *      且容器上**没有** `row-reverse` / `order` 这类"源码看着在右、实际画在左"的反向技巧；
 *   3. 按钮只在值**偏离声明缺省**时出现（`changedFromDefault` +
 *      `encodeSettingValue(decl.default)` 比较，避免 `"100" !== 100` 恒真）。
 *
 * 用法：pnpm check:settings-ui
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP_REL = "apps/desktop/src/app_ui/settings/SettingsApp.tsx";
const CSS_REL = "apps/desktop/src/app_ui/shared/styles.css";
const app = readFileSync(join(ROOT, APP_REL), "utf8");
const css = readFileSync(join(ROOT, CSS_REL), "utf8");

const results = [];
const check = (label, ok, detail = "") => {
  results.push({ label, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
};

/** 取某条 CSS 规则的声明块正文；规则不存在返回 `null`。 */
const cssBlock = (src, selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(src);
  return match ? match[1] : null;
};

// ── 1. 值区容器：贴行尾、且不给反向技巧留位置 ──────────────────────────────
const valueBlock = cssBlock(css, ".settings-row-value");
check(
  "值区容器存在，且整组贴行尾（`justify-content: flex-end`）",
  valueBlock !== null && /justify-content:\s*flex-end/.test(valueBlock),
  valueBlock === null ? "缺少 .settings-row-value 规则" : "flex-end",
);
check(
  "值区容器不靠 `row-reverse` / `order` 翻转顺序（顺序由 DOM 决定，源码与观感必须一致）",
  valueBlock !== null && !/row-reverse/.test(valueBlock) && !/(^|[^-])order\s*:/.test(valueBlock),
  valueBlock === null ? "缺少 .settings-row-value 规则" : "无反向技巧",
);

// ── 2. DOM 顺序：恢复默认 → 控制件 ─────────────────────────────────────────
const rowValueIdx = app.indexOf('className="settings-row-value"');
const resetIdx = rowValueIdx < 0 ? -1 : app.indexOf("<button", rowValueIdx);
const controlIdx = rowValueIdx < 0 ? -1 : app.indexOf('className="settings-row-control"', rowValueIdx);
check(
  "设置行有值区容器，且「恢复默认」与控制件都在它里面",
  rowValueIdx > 0 && resetIdx > rowValueIdx && controlIdx > rowValueIdx,
  `row=${rowValueIdx} reset=${resetIdx} control=${controlIdx}`,
);
check(
  "「恢复默认」按钮在控制件**左边**（DOM 顺序：按钮先于控制件）",
  resetIdx > 0 && controlIdx > 0 && resetIdx < controlIdx,
  `按钮 @${resetIdx} < 控制件 @${controlIdx}`,
);
const resetButtonBlock = resetIdx > 0 ? app.slice(resetIdx, resetIdx + 320) : "";
check(
  "「恢复默认」带自己的类名（`.settings-reset`），不是裸 `.menu-item.small`",
  /settings-reset/.test(resetButtonBlock),
);
check(
  "「恢复默认」不再渲染在控制件里（回归判据：控制件之后 300 字符内没有 onReset 调用）",
  controlIdx > 0 && !/onReset\(/.test(app.slice(controlIdx, controlIdx + 300)),
);

// ── 3. 出现条件：偏离缺省才给按钮 ──────────────────────────────────────────
const condIdx = app.indexOf("const changedFromDefault");
check(
  "「恢复默认」的渲染条件 = `changedFromDefault`（不是「写过值」）",
  condIdx > 0 && /\{changedFromDefault && \(/.test(app),
  condIdx > 0 ? "条件已接进 JSX" : "缺少 changedFromDefault",
);
check(
  "偏离判定与写入路径共用同一份序列化（`encodeSettingValue(decl.default)`），不是直接比标量",
  condIdx > 0 &&
    /raw !== encodeSettingValue\(decl\.default\)/.test(app) &&
    /raw !== undefined &&/.test(app.slice(condIdx, condIdx + 260)) &&
    /import \{[^}]*encodeSettingValue/s.test(app.slice(0, app.indexOf("export function SettingsApp"))),
  "数字项落库是字符串，直接比标量会恒真",
);

// ── 4. 按钮外观：次级操作，弱化但不抢焦点 ─────────────────────────────────
const resetCss = cssBlock(css, ".settings-reset");
check(
  "`.settings-reset` 是次级操作外观（弱化前景色 + 不换行）",
  resetCss !== null && /color:\s*var\(--fg-dim\)/.test(resetCss) && /white-space:\s*nowrap/.test(resetCss),
  resetCss === null ? "缺少 .settings-reset 规则" : "fg-dim + nowrap",
);

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} 通过`);
process.exit(passed === results.length ? 0 : 1);
