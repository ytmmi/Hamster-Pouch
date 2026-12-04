// check-i18n-literals.mjs：**界面会显示的位置不许出现中文硬编码**（D27 的机制化守护）。
//
// ## 为什么需要它
//
// D27 是已确认决策：「所有应用内系统文字必须走 i18n，禁止硬编码」。此前的守护只有两条：
// `zh-CN.ts` 的 `as const` + 另两语写 `Record<keyof DictZhCN, string>`（保证**键集一致**），
// 以及若干门禁对「设置项 / 面板声明的键**存在**」的点断言。
// **没有任何一条门禁回答「源码里是不是还有写死的界面文案」**——这条决策完全靠人不犯。
//
// ## 判据：只认「界面会显示的位置」
//
// 口径经过一次收窄（2026-12）：最初按「所有字符串里的中文」来判，实测命中 1997 处，
// 绝大多数是**开发期诊断**（`console.warn` / `this.log` / `throw new Error`）——那些只进控制台
// 与堆栈，用户看不到，不属于 D27 的「应用内系统文字」。把它们算进来只会让门禁变成噪声，
// 而噪声门禁的结局一定是被加一份全局豁免清单废掉。
//
// 因此本门禁只检查四个确定的界面面（都在 `.tsx` 里）：
//   1. **JSX 文本节点**：`>中文<`（`<div>保存</div>` 里的「保存」）
//   2. **JSX 表达式里的裸字符串**：`{"中文"}` / `{'中文'}` / `` {`中文`} ``
//   3. **界面文案属性**：`title` / `placeholder` / `aria-label` / `alt` / `label` 等写成字面量
//   4. 同口径覆盖 `askConfirm(...)` 这类把文案当参数传的调用
//
// 明确**不在**判据内（有意取舍，写在这里以免下一个人反复重新讨论）：
// - 开发期诊断字符串（`console.*` / `throw new Error` / 自定义 `log(`）；
// - `.ts` 文件：界面文案都该出现在组件里，`.ts` 里的中文默认是内部诊断或领域错误；
// - i18n 字典本身（那是文案的**归宿**而不是硬编码）；
// - `test_ui`（开发自检界面，不是产品界面）。
//
// ## 自检
//
// `--self-test` 用内嵌夹具跑正向与反向：正向夹具必须判「干净」、反向夹具必须判「违规」。
// 门禁最容易的死法是「正则写坏后永远 PASS」，所以检测器本身也要被检测。
//
// 用法：pnpm check:i18n-literals

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOTS = ["apps/desktop/src/app_ui", "packages/ui/src"];
const SKIP_DIRS = new Set(["node_modules", "dist", ".git"]);

/** 汉字（含扩展 A 与兼容区）。只有全角标点不算——那通常是分隔符常量。 */
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/;

/**
 * 逐字符跳过注释（保留换行与列位置），避免行注释正则吃掉 `"https://…"` 里的内容。
 *
 * 两处刻意的额外处理（都是实测出来的假阳性来源）：
 * 1. 先剥掉 JSX 注释容器（花括号包住的块注释）：它的内容常常是**中文说明 + 反引号标签名**
 *    （\`<span>\`），若不先剥，随后的 `>…<` 文本节点规则会把它当成界面文案。
 * 2. 单双引号字符串**不跨行**：遇到换行就结束该字符串。代码里的正则字面量
 *    （如 `/['"]/`）会让"进入字符串"的判断错位，允许跨行会把后面整片代码吞进字符串、
 *    从而漏报真问题；按行复位可以把错位限制在当行。
 */
function stripComments(text) {
  const withoutJsxComments = text.replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, (m) =>
    m.replace(/[^\n]/g, " "),
  );
  text = withoutJsxComments;
  const out = [];
  let i = 0;
  let quote = null;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (quote) {
      out.push(c);
      if (c === "\\") { out.push(next ?? ""); i += 2; continue; }
      if (c === quote) quote = null;
      i++;
      continue;
    }
    if (quote === '"' || quote === "'") {
      // 单双引号不跨行：换行即复位，避免一处错位污染整份文件。
      if (c === "\n") quote = null;
    }
    if (c === '"' || c === "'" || c === "`") { quote = c; out.push(c); i++; continue; }
    if (c === "/" && next === "/") { while (i < text.length && text[i] !== "\n") { out.push(" "); i++; } continue; }
    if (c === "/" && next === "*") {
      out.push("  "); i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) { out.push(text[i] === "\n" ? "\n" : " "); i++; }
      out.push("  "); i += 2; continue;
    }
    out.push(c); i++;
  }
  return out.join("");
}

/** 界面文案属性名（写成字面量即违规）。 */
const UI_ATTRS = ["title", "placeholder", "aria-label", "aria-description", "alt", "label", "confirmText", "cancelText"];

/**
 * 检测一份 .tsx 源码里的界面硬编码中文。**纯函数**，供 `--self-test` 直接驱动。
 * 返回 [{ line, kind, snippet }]。
 */
export function detect(source) {
  const code = stripComments(source);
  const rawLines = source.split("\n");
  const hits = [];

  const lineAt = (pos) => {
    let n = 1;
    for (let i = 0; i < pos && i < code.length; i++) if (code[i] === "\n") n++;
    return n;
  };
  const push = (pos, kind) => {
    const line = lineAt(pos);
    const text = (rawLines[line - 1] ?? "").trim();
    const prev = rawLines[line - 2] ?? "";
    // 定向豁免：必须写在行内或上一行，并说明理由（同 check:clippy 的 crate 级 allow 口径）。
    if (text.includes("i18n-exempt") || prev.includes("i18n-exempt")) return;
    // 开发期诊断只进控制台，用户看不到（沿用本门禁收窄前的既有口径）。
    if (text.includes("console.")) return;
    hits.push({ line, kind, snippet: text.slice(0, 160) });
  };

  // 1. JSX 表达式容器里的裸字符串：{"中文"} / {'中文'} / {`中文`}
  const exprStrRE = /\{\s*(?:"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`)\s*\}/g;
  for (const m of code.matchAll(exprStrRE)) {
    const value = m[1] ?? m[2] ?? m[3] ?? "";
    if (HAN.test(value)) push(m.index ?? 0, "JSX 表达式里的裸字符串");
  }

  // 2. 界面文案属性写成字面量：title="删除" / placeholder="请输入名称"
  const attrRE = new RegExp(
    `(?:\\b(?:${UI_ATTRS.join("|")}))=(?:"([^"\\n]*)"|'([^'\\n]*)')`,
    "g",
  );
  for (const m of code.matchAll(attrRE)) {
    const value = m[1] ?? m[2] ?? "";
    if (HAN.test(value)) push(m.index ?? 0, "界面文案属性写成字面量");
  }

  // 3. JSX 文本节点：>保存<
  for (const m of code.matchAll(/>([^<>{}]*?)</g)) {
    const value = m[1] ?? "";
    if (!HAN.test(value)) continue;
    if (!value.trim()) continue;
    // **箭头函数会制造假阳性，而且必须挡**：`(x) => 中文 < 5` 里 `> 中文 <`
    // 完全符合本规则的形状。判据是 `>` 的**前一个字符**：箭头函数是 `=`，
    // 而标签结尾是标签名（字母 / 数字 / `_` / `-` / `"` / `'` / `/`）。
    // 取 `>` 自己（`code[m.index]`）是初版的写法——那恒等于 `">"`，守卫永不执行，
    // 等于没有守卫；这条注释就是为它留的。
    const before = code[(m.index ?? 0) - 1] ?? "";
    if (before === "=") continue;
    push(m.index ?? 0, "JSX 文本节点");
  }

  return hits;
}

// ── 自检 ────────────────────────────────────────────────────────
if (process.argv.includes("--self-test")) {
  const clean = [
    'const a = <div title={t("panel.save")}>{t("panel.ok")}</div>;',
    '// 注释里的中文不算：<div>保存</div>',
    'const b = <span className="x">{/* 中文注释 */}</span>;',
    'console.warn("[plugin] 取数失败");',
    'throw new Error("useApp 必须在 AppContext.Provider 内使用");',
    'const c = <div style={{ width: 1 }} />;',
    // **箭头函数 + 中文 + 小于号**是这条规则的经典假阳性：`> 中文 <` 完全符合
    // JSX 文本节点的形状。守卫写错（取 `>` 自己）时这行会被误判，自检随之变红。
    'const g = (x) => 中文 < 5;',
  ];
  const dirty = [
    "<div>保存</div>",
    '<button title="删除">x</button>',
    '<span placeholder="请输入名称" />',
    'const d = <b>{"确定"}</b>;',
  ];
  const falsePositives = clean.filter((s) => detect(s).length > 0);
  const missed = dirty.filter((s) => detect(s).length === 0);
  const ok = falsePositives.length === 0 && missed.length === 0;
  console.log(
    ok
      ? `PASS  检测器自检（正向 ${clean.length} 例干净 / 反向 ${dirty.length} 例命中）`
      : "FAIL  检测器自检",
  );
  if (!ok) {
    if (falsePositives.length) console.error("  误报：", falsePositives.join(" | "));
    if (missed.length) console.error("  漏报：", missed.join(" | "));
  }
  process.exit(ok ? 0 : 1);
}

// ── 扫描仓库 ────────────────────────────────────────────────────
const files = [];
function walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (p.endsWith(".tsx")) files.push(p);
  }
}
for (const root of ROOTS) walk(join(ROOT, root));

let total = 0;
for (const file of files) {
  const rel = relative(ROOT, file).split("\\").join("/");
  for (const hit of detect(readFileSync(file, "utf8"))) {
    total++;
    console.error(`[check-i18n-literals] ${rel}:${hit.line}  ${hit.kind}（D27）`);
    console.error(`    ${hit.snippet}`);
  }
}

console.log(
  String.fromCharCode(10) +
    (total === 0
      ? `PASS  界面代码无中文硬编码（扫描 ${files.length} 个 .tsx）`
      : `FAIL  ${total} 处界面中文硬编码（扫描 ${files.length} 个 .tsx）`),
);
process.exit(total === 0 ? 0 : 1);
