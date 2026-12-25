/**
 * 前端基础设计规范门禁（`docs/spec/ui-foundation-standard.md`）。
 *
 * 校验三件事：
 * 1. `@hamster-pouch/ui` tokens 的 WCAG 2.1 对比度、暗色明度阶梯、Apple HIG 圆角与控件高度档位；
 * 2. `apps/desktop/src/app_ui/shared/styles.css` 浅/深色 CSS 变量的配对对比度（严禁白底白字等同极性缺陷）；
 * 3. `controlTokens.ts` 不得绕过 `onAccent` / `onDanger` 硬编码 `#ffffff`。
 *
 * 用法：pnpm check:ui-foundation
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tokens = await import(pathToFileURL(join(ROOT, "packages/ui/src/tokens.ts")).href);

const results = [];
const check = (label, ok, detail = "") => {
  results.push({ label, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
};

function parseHex(hex) {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
    throw new Error(`非 6 位 hex 色值: ${hex}`);
  }
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ];
}

function relativeLuminance(hex) {
  const [r, g, b] = parseHex(hex).map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

// ── 1. @hamster-pouch/ui tokens 校验 ───────────────────────────────────────

for (const theme of ["light", "dark"]) {
  const p = tokens.COLORS[theme];
  const textBg = contrastRatio(p.text, p.bg);
  const textPanel = contrastRatio(p.text, p.panel);
  const dimBg = contrastRatio(p.textDim, p.bg);
  const accentPair = contrastRatio(p.onAccent, p.accent);
  const dangerPair = contrastRatio(p.onDanger, p.danger);
  const okPair = contrastRatio(p.onOk, p.ok);

  check(
    `tokens.COLORS.${theme} 主文本对比度 ≥ 7:1`,
    textBg >= 7 && textPanel >= 7,
    `bg=${textBg.toFixed(2)}, panel=${textPanel.toFixed(2)}`,
  );
  check(
    `tokens.COLORS.${theme} 次要文本对比度 ≥ 4.5:1`,
    dimBg >= 4.5,
    `ratio=${dimBg.toFixed(2)}`,
  );
  check(
    `tokens.COLORS.${theme} 成对强调/语义按钮对比度 ≥ 4.5:1`,
    accentPair >= 4.5 && dangerPair >= 4.5 && okPair >= 4.5,
    `accent=${accentPair.toFixed(2)}, danger=${dangerPair.toFixed(2)}, ok=${okPair.toFixed(2)}`,
  );
}

check(
  "浅色强调色不得为白/高明度浅色（防止白底白字）",
  relativeLuminance(tokens.COLORS.light.accent) < 0.5,
  `accent=${tokens.COLORS.light.accent}`,
);

const dk = tokens.COLORS.dark;
const darkStepOk =
  relativeLuminance(dk.bgSunken) < relativeLuminance(dk.bg) &&
  relativeLuminance(dk.bg) < relativeLuminance(dk.panel) &&
  relativeLuminance(dk.panel) < relativeLuminance(dk.bgRaised) &&
  relativeLuminance(dk.bgRaised) < relativeLuminance(dk.bgOverlay);
check(
  "深色模式表面明度严格递增（L0 < L1 < L2 < L3 < L4）",
  darkStepOk && dk.bg.toLowerCase() !== "#000000" && dk.text.toLowerCase() !== "#ffffff",
);

const r = tokens.RADIUS;
check(
  "RADIUS 符合 Apple HIG 递增阶梯与同心圆角计算",
  r.xs < r.sm &&
    r.sm < r.md &&
    r.md < r.lg &&
    r.lg < r.xl &&
    r.xl < r.full &&
    tokens.concentricRadius(r.xl, tokens.SPACE.sm) === r.lg,
);

const ch = tokens.CONTROL_HEIGHT;
check("CONTROL_HEIGHT 档位严格递增（sm < md < lg）", ch.sm < ch.md && ch.md < ch.lg);

// ── 2. styles.css 变量与防白底白字校验 ─────────────────────────────────────

const css = readFileSync(join(ROOT, "apps/desktop/src/app_ui/shared/styles.css"), "utf8");

function extractVars(selectorPattern) {
  const m = css.match(selectorPattern);
  if (!m) return {};
  const vars = {};
  for (const line of m[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[line[1]] = line[2].trim();
  }
  return vars;
}

const lightVars = extractVars(/:root\s*\{([\s\S]*?)\n\}/);
const darkVars = extractVars(/\.app-root\.theme-dark\s*\{([\s\S]*?)\n\}/);

check(
  "styles.css 浅色 --accent 不得为白色",
  Boolean(lightVars["--accent"]) && relativeLuminance(lightVars["--accent"]) < 0.5,
  `--accent=${lightVars["--accent"] ?? "缺失"}`,
);

for (const [name, vars] of [
  ["浅色 :root", lightVars],
  ["深色 .theme-dark", darkVars],
]) {
  const accentRatio = contrastRatio(vars["--on-accent"], vars["--accent"]);
  const activeRatio = contrastRatio(vars["--active-fg"], vars["--active-bg"]);
  const fgRatio = contrastRatio(vars["--fg"], vars["--bg"]);
  const dimRatio = contrastRatio(vars["--fg-dim"], vars["--bg-2"]);
  check(
    `${name} 成对前景/背景对比度 ≥ 4.5:1`,
    accentRatio >= 4.5 && activeRatio >= 4.5 && fgRatio >= 4.5 && dimRatio >= 4.5,
    `accent=${accentRatio.toFixed(2)}, active=${activeRatio.toFixed(2)}, fg=${fgRatio.toFixed(2)}, dim=${dimRatio.toFixed(2)}`,
  );
}

const requiredFoundationVars = [
  "--radius-xs",
  "--radius-sm",
  "--radius-md",
  "--radius-lg",
  "--radius-xl",
  "--radius-full",
  "--control-h-sm",
  "--control-h-md",
  "--control-h-lg",
  "--focus-ring",
  "--shadow-sm",
  "--shadow-md",
  "--shadow-lg",
];
const missingCssVars = requiredFoundationVars.filter((k) => !(k in lightVars));
check(
  "styles.css :root 声明了全部基础圆角/控件高度/阴影/焦点环 token",
  missingCssVars.length === 0,
  missingCssVars.join(", "),
);

// ── 3. controlTokens.ts 不硬编码 #ffffff ───────────────────────────────────

const controlTokensSrc = readFileSync(
  join(ROOT, "apps/desktop/src/app_ui/shared/control/controlTokens.ts"),
  "utf8",
);
check(
  "controlTokens.ts 按钮文字使用 palette.onAccent / palette.onDanger（不硬编码 #ffffff）",
  !controlTokensSrc.includes('"#ffffff"') &&
    controlTokensSrc.includes("palette.onAccent") &&
    controlTokensSrc.includes("palette.onDanger"),
);

// ── 4. 侧栏滑动窗口、防 Flex 压缩与滚动条规范校验 ─────────────────────────

const appUiCssFiles = [
  "apps/desktop/src/app_ui/shared/styles.css",
  "apps/desktop/src/app_ui/panels/workPanels.css",
  "apps/desktop/src/app_ui/panels/mangareader/mangaReader.css",
  "apps/desktop/src/app_ui/panels/bookreader/bookReaderExtra.css",
  "apps/desktop/src/app_ui/panels/aiAssistant.css",
  "apps/desktop/src/app_ui/panels/stats/stats.css",
];
const thinScrollbarHits = [];
for (const rel of appUiCssFiles) {
  const src = readFileSync(join(ROOT, rel), "utf8");
  if (/scrollbar-width\s*:\s*thin\b/.test(src)) {
    thinScrollbarHits.push(rel);
  }
}
check(
  "app_ui CSS 不得使用 scrollbar-width: thin（避免 WebView2 回退为原生箭头滚动条）",
  thinScrollbarHits.length === 0,
  thinScrollbarHits.join(", "),
);

function extractCssRule(src, selectorRegex) {
  const m = src.match(selectorRegex);
  return m ? m[1] : "";
}

const workPanelsCss = readFileSync(join(ROOT, "apps/desktop/src/app_ui/panels/workPanels.css"), "utf8");
const brRailBody = extractCssRule(css, /\.br-rail-body\s*\{([^}]*)\}/);
check(
  ".br-rail-body 具备独立纵向滚动与防链式滚动",
  /overflow-y\s*:\s*auto/.test(brRailBody) && /overscroll-behavior\s*:\s*contain/.test(brRailBody),
);

const playerAcc = extractCssRule(css, /\.player-acc\s*\{([^}]*)\}/);
const playerRailChildren = extractCssRule(css, /\.player-rail-body\s*>\s*\*\s*\{([^}]*)\}/);
check(
  "媒体播放器侧栏手风琴分组禁止被 Flex 压缩",
  /flex-shrink\s*:\s*0/.test(playerAcc) && /flex-shrink\s*:\s*0/.test(playerRailChildren),
);

const mrRailScroll = extractCssRule(workPanelsCss, /\.mr-rail-scroll\s*\{([^}]*)\}/);
const mrRailChildren = extractCssRule(workPanelsCss, /\.mr-rail-scroll\s*>\s*\*\s*\{([^}]*)\}/);
const mrRailItem = extractCssRule(workPanelsCss, /\.mr-rail-item\s*\{([^}]*)\}/);
const mrOptGroup = extractCssRule(workPanelsCss, /\.mr-opt-group\s*\{([^}]*)\}/);
check(
  "漫画阅读器侧栏具备独立纵向滚动且子项禁止被 Flex 压缩",
  /overflow-y\s*:\s*auto/.test(mrRailScroll) &&
    /overscroll-behavior\s*:\s*contain/.test(mrRailScroll) &&
    (/flex-shrink\s*:\s*0/.test(mrRailChildren) ||
      (/flex-shrink\s*:\s*0/.test(mrRailItem) && /flex-shrink\s*:\s*0/.test(mrOptGroup))),
);

const failed = results.filter((item) => !item.ok).length;
if (failed > 0) {
  console.error(`\n[check-ui-foundation] ${failed} 项未通过`);
  process.exit(1);
}
console.log(`\n[check-ui-foundation] 全部 ${results.length} 项通过`);
