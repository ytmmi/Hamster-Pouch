/**
 * check-mcp.mjs：MCP 工具表、AI 助手去重、内置面板蓝图/MCP 规划与文档计数对账门禁。
 *
 * 断言项：
 * 1. Rust MCP 工具名唯一 & 全小写 snake_case；
 * 2. 每个声明的 ToolSpec 在对应模块的 call() 中存在精确分支，且无未声明死分支；
 * 3. assistant/tools.rs 不再硬编码重复的 LlmToolSpec { name: "layout_..." }；
 * 4. 全部 BUILTIN_PANEL_IDS 在 BUILTIN_PANEL_PLANS 中均有蓝图角色与 MCP 规划登记；
 * 5. 规划表中零幽灵工具名（每个引用工具都必须在 Rust MCP 工具表中存在）；
 * 6. Rust MCP 工具表零孤儿工具（每个工具都归属至少一个面板或 SYSTEM_DOMAIN_MCP_TOOLS）；
 * 7. docs/spec/commands-events.md §3.16 中的工具总数与写工具数等于 Rust 实际值。
 *
 * 用法：pnpm check:mcp
 */

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MCP_DIR = join(ROOT, "apps/desktop/src-tauri/src/mcp");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const results = [];
function check(label, ok, detail = "") {
  results.push({ label, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
}

/** 从 Rust 模块源码解析 ToolSpec 声明与 match 分支名。 */
function parseMcpModule(fileName) {
  const src = readFileSync(join(MCP_DIR, fileName), "utf8");
  const specs = [];
  const specRe = /ToolSpec\s*\{[\s\S]*?name:\s*"([^"]+)"[\s\S]*?write:\s*(true|false)/g;
  let m;
  while ((m = specRe.exec(src)) !== null) {
    specs.push({ name: m[1], write: m[2] === "true", file: fileName });
  }

  // 解析 pub(super) fn call(...) 之后的 match 分支字符串字面量
  const callIdx = src.indexOf("pub(super) fn call(");
  const arms = new Set();
  if (callIdx >= 0) {
    const callBody = src.slice(callIdx);
    const armRe = /^\s*(?:"([a-z0-9_]+)"(?:\s*\|\s*"([a-z0-9_]+)")*)\s*=>/gm;
    let am;
    while ((am = armRe.exec(callBody)) !== null) {
      for (const nm of am[0].matchAll(/"([a-z0-9_]+)"/g)) {
        arms.add(nm[1]);
      }
    }
  }
  return { specs, arms };
}

const toolFiles = readdirSync(MCP_DIR)
  .filter((f) => f.endsWith("_tools.rs"))
  .sort();

const allSpecs = [];
const missingDispatch = [];
const deadArms = [];

for (const file of toolFiles) {
  const { specs, arms } = parseMcpModule(file);
  for (const spec of specs) {
    allSpecs.push(spec);
    if (!arms.has(spec.name)) {
      missingDispatch.push(`${file}:${spec.name}`);
    }
  }
  const specNames = new Set(specs.map((s) => s.name));
  for (const arm of arms) {
    if (!specNames.has(arm)) {
      deadArms.push(`${file}:${arm}`);
    }
  }
}

// 1. 唯一性与 snake_case
const seen = new Set();
const duplicates = [];
const badNames = [];
for (const s of allSpecs) {
  if (seen.has(s.name)) duplicates.push(s.name);
  seen.add(s.name);
  if (!/^[a-z][a-z0-9_]*$/.test(s.name)) badNames.push(s.name);
}
check(
  "Rust MCP 工具名全局唯一",
  duplicates.length === 0,
  duplicates.length ? duplicates.join(", ") : `共 ${allSpecs.length} 个`,
);
check(
  "Rust MCP 工具名均为合法 snake_case",
  badNames.length === 0,
  badNames.length ? badNames.join(", ") : "",
);

// 2. 注册表与 call() 分发一致
check(
  "每个 ToolSpec 在对应模块 call() 中都有精确分发分支",
  missingDispatch.length === 0,
  missingDispatch.join(", "),
);
check(
  "MCP call() 分发无未声明的死分支",
  deadArms.length === 0,
  deadArms.join(", "),
);

// 3. AI 助手零重复注册
const assistantToolsSrc = read("apps/desktop/src-tauri/src/assistant/tools.rs");
const assistantHardcoded = [...assistantToolsSrc.matchAll(/LlmToolSpec\s*\{\s*name:\s*"([^"]+)"/g)].map(
  (m) => m[1],
);
check(
  "assistant/tools.rs 不再硬编码重复的 LlmToolSpec",
  assistantHardcoded.length === 0,
  assistantHardcoded.join(", "),
);

// 4. 全部内置面板登记蓝图与 MCP 规划
const config = await import(pathToFileURL(join(ROOT, "packages/config/src/index.ts")).href);
const panelIds = config.BUILTIN_PANEL_IDS;
const plans = config.BUILTIN_PANEL_PLANS ?? {};
const systemTools = config.SYSTEM_DOMAIN_MCP_TOOLS ?? [];
const VALID_ROLES = new Set([
  "source_trigger",
  "media_list",
  "viewer_target",
  "info_follower",
  "system_tool",
]);

const missingPanels = [];
const invalidPlans = [];
const referencedTools = new Set(systemTools);

for (const id of panelIds) {
  const plan = plans[id];
  if (!plan) {
    missingPanels.push(id);
    continue;
  }
  if (!VALID_ROLES.has(plan.blueprintRole)) {
    invalidPlans.push(`${id}:非法blueprintRole(${plan.blueprintRole})`);
  }
  if (typeof plan.blueprintNotes !== "string" || plan.blueprintNotes.trim().length < 6) {
    invalidPlans.push(`${id}:blueprintNotes过短或缺失`);
  }
  const hasTools = Array.isArray(plan.mcpTools) && plan.mcpTools.length > 0;
  const hasRationale = typeof plan.mcpRationale === "string" && plan.mcpRationale.trim().length >= 8;
  if (!hasTools && !hasRationale) {
    invalidPlans.push(`${id}:mcpTools为空且未填mcpRationale`);
  }
  if (Array.isArray(plan.mcpTools)) {
    for (const tool of plan.mcpTools) referencedTools.add(tool);
  }
}

check(
  `全部 ${panelIds.length} 个内置面板均已在 BUILTIN_PANEL_PLANS 中登记`,
  missingPanels.length === 0,
  missingPanels.join(", "),
);
check(
  "每个面板规划均含合法 blueprintRole、说明以及 mcpTools/mcpRationale",
  invalidPlans.length === 0,
  invalidPlans.join(" | "),
);

// 5. 零幽灵工具名
const phantomTools = [...referencedTools].filter((t) => !seen.has(t));
check(
  "面板规划与系统域清单中零幽灵 MCP 工具名",
  phantomTools.length === 0,
  phantomTools.join(", "),
);

// 6. 零孤儿工具
const orphanTools = allSpecs.map((s) => s.name).filter((t) => !referencedTools.has(t));
check(
  "Rust MCP 工具表零孤儿工具（均已归属面板或系统域）",
  orphanTools.length === 0,
  orphanTools.join(", "),
);

// 7. 文档 §3.16 数量对账
const writeCount = allSpecs.filter((s) => s.write).length;
const cmdDoc = read("docs/spec/commands-events.md");
const countMatch = cmdDoc.match(/共\s*(\d+)\s*个；写工具\s*(\d+)\s*个/);
const docTotal = countMatch ? Number(countMatch[1]) : null;
const docWrite = countMatch ? Number(countMatch[2]) : null;
check(
  "docs/spec/commands-events.md §3.16 工具计数与代码一致",
  docTotal === allSpecs.length && docWrite === writeCount,
  `文档=${docTotal ?? "?"}/${docWrite ?? "?"}，代码=${allSpecs.length}/${writeCount}`,
);

const passed = results.filter((r) => r.ok).length;
console.log(`\n[check-mcp] ${passed}/${results.length} 通过（只读 ${allSpecs.length - writeCount}，写 ${writeCount}，总计 ${allSpecs.length}）`);
if (passed !== results.length) process.exit(1);
