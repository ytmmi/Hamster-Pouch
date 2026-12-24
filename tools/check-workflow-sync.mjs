/**
 * check-workflow-sync.mjs：校验工程构建流程文档（AGENTS.md 与 docs/spec/development-workflow.md）
 * 与仓库脚本、权威规范索引保持一致，防止流程文档与实际工具链漂移。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const pkg = JSON.parse(read("package.json"));
const scripts = new Set(Object.keys(pkg.scripts ?? {}));

let failed = 0;
let passed = 0;
function check(label, ok, detail = "") {
  if (ok) {
    passed += 1;
    console.log(`PASS  ${label}${detail ? ` — ${detail}` : ""}`);
  } else {
    failed += 1;
    console.error(`FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

check("根目录 AGENTS.md 存在", existsSync(join(ROOT, "AGENTS.md")));
check(
  "规范 docs/spec/development-workflow.md 存在",
  existsSync(join(ROOT, "docs/spec/development-workflow.md")),
);

const readme = read("docs/README.md");
check(
  "docs/README.md 索引表已登记 development-workflow.md",
  readme.includes("development-workflow.md"),
);

const agentsSrc = read("AGENTS.md");
const workflowSrc = read("docs/spec/development-workflow.md");
const combined = `${agentsSrc}\n${workflowSrc}`;

// 校验文档中引用的所有 `pnpm <script>` 在 package.json 中真实存在
const referencedScripts = [
  ...new Set([...combined.matchAll(/`pnpm\s+([a-z0-9:_-]+)`/gi)].map((m) => m[1])),
];
const missingScripts = referencedScripts.filter((s) => !scripts.has(s));
check(
  "流程文档引用的 pnpm 脚本均真实存在",
  missingScripts.length === 0,
  missingScripts.length ? `缺失：${missingScripts.join(", ")}` : `共 ${referencedScripts.length} 条`,
);

// 校验流程文档中引用的关键路径均真实存在（豁免 .gitignore 中未入库的本机私人账本）
const LOCAL_ONLY_PATHS = new Set(["docs/architecture/implementation-status.md"]);
const referencedPaths = [
  ...new Set(
    [...combined.matchAll(/\b((?:docs|tools|crates|packages)\/[A-Za-z0-9_./-]+\.(?:md|json|mjs))\b/g)].map(
      (m) => m[1],
    ),
  ),
];
const missingPaths = referencedPaths.filter(
  (p) => !LOCAL_ONLY_PATHS.has(p) && !existsSync(join(ROOT, p)),
);
check(
  "流程文档引用的仓库文件均真实存在",
  missingPaths.length === 0,
  missingPaths.length ? `缺失：${missingPaths.join(", ")}` : `共 ${referencedPaths.length} 份`,
);

console.log(`\n[check-workflow-sync] ${passed}/${passed + failed} 通过`);
process.exit(failed === 0 ? 0 : 1);
