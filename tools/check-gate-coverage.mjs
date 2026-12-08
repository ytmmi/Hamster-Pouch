// check-gate-coverage.mjs：**元门禁**——保证「新加的东西也被约束」。
//
// ## 为什么需要它
//
// 本仓有 50 条 `check:*`，覆盖得很密。但所有门禁都只回答"我管的那件事对不对"，
// **没有一条回答"有没有东西没人管"**。于是每新增一个顶层目录、一份门禁输入文档、
// 一个 hook 阶段、一条共享件，都是**默认落在全部门禁之外**，而且不会有任何提示——
// 这类腐坏不会让任何一次 CI 变红，只会让约束体系悄悄漏出一个洞。
//
// 2026-12 自查时确认了三个真实盲区：
//   - `tools/check-line-count.mjs` 的 ROOTS 不含 `plugins/`，插件源码不受 1200 行约束；
//     （这不一定是错的——但"没人意识到"和"有意的取舍"是两件事，前者需要先被看见。）
//   - `docs/spec/*.md` 是 `check:panels` / `check:settings` / `check:commands` 的**输入**，
//     可这条依赖只写在 `.gitignore` 的注释里；调整忽略规则会让新克隆上的门禁直接崩。
//   - 门禁事实上分三档（阻断 / 延迟 / 手动），但从未形式化，新增门禁时无从判断该进哪档。
//
// 本脚本把这三件事变成了**必须登记的矩阵**（`tools/gate-coverage.json`）：
// 仓库现状与矩阵不符即失败。新增目录/文档/hook 时，登记一行是唯一成本。
//
// ## 断言（6 组；git 可用时 10 条，否则 9 条）
//
// 1. 仓库的**每个顶层目录**都在矩阵 `topLevelDirs` 里登记（未登记 = 逃逸审计）。
// 2. 矩阵**声明过的目录仍然存在**（防止矩阵变成一份过期的愿望清单）。
// 3. 门禁**输入文档**全部存在，且没有被 `.gitignore` 排除（排除后新克隆上必崩）。
// 4. `tools/hooks/` 里的每个钩子都在 `hookPhases` 里登记，且登记的都有实现。
// 5. `package.json` 的每条 `check:*` 都归入 `checkTiers` 的某一档，且矩阵里的档位没有幽灵项。
// 6. 门禁脚本**不自指仓库的绝对路径**（自指 = 换机器必失效；本机事实类路径只提示）。
//
// 用法：pnpm check:gate-coverage

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const json = (rel) => JSON.parse(read(rel));

const results = [];
/** 只提示不阻断的观察项（本机绝对路径等）。 */
const advisories = [];
const check = (label, ok, detail = "") => {
  results.push({ label, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
};

const matrix = json("tools/gate-coverage.json");
const pkg = json("package.json");

// ── 1. 顶层目录必须全部登记 ──────────────────────────────────────
// 只认**实际存在**的目录；未登记的即"新增但没人管"。
const declaredDirs = Object.keys(matrix.topLevelDirs ?? {});
const actualDirs = readdirSync(ROOT, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .filter((name) => !name.startsWith(".") && name !== "node_modules" && name !== "target")
  .sort();

const unregistered = actualDirs.filter((d) => !declaredDirs.includes(d));
check(
  "每个顶层目录都在门禁矩阵里登记",
  unregistered.length === 0,
  unregistered.length
    ? `未登记：${unregistered.join("、")}（新增目录请先写进 tools/gate-coverage.json 并说明它受哪些门禁约束）`
    : "",
);

// ── 2. 矩阵声明的目录仍然存在 ────────────────────────────────────
//
// **`privateTopLevelDirs` 豁免这一条**（2026-12）：矩阵里有三个顶层目录是**私人本地
// 资料**（`archive` / `backups` / `参考`，均在 `.gitignore` 里），全新克隆与 CI 上
// 本来就不存在。此前这一条把它们与本仓自有目录一视同仁，于是**任何新克隆上必红**
// （CI 实测：`已不存在：archive、backups、参考`）——一条"门禁没漏东西"的元门禁，
// 反而成了唯一一条永远拦下发布的断言。
//
// 豁免判据**不是"名字好听"，而是它是否入库**：下面第 3 节对门禁输入文档用的正是
// 同一条判据（`git check-ignore`）。所以这里不只相信矩阵的自述，还要用 git 复核一遍
// ——把 `apps` 挪进豁免清单必须当场失败，否则这条豁免会变成"删掉任何一条断言"的万能口子。
const privateDirs = matrix.privateTopLevelDirs ?? [];
const vanished = declaredDirs.filter((d) => !actualDirs.includes(d) && !privateDirs.includes(d));
check(
  "矩阵声明的顶层目录都还在（过期的登记项必须删掉；私人目录豁免）",
  vanished.length === 0,
  vanished.length ? `已不存在：${vanished.join("、")}` : "",
);

// ── 3. 门禁输入文档存在且入库 ────────────────────────────────────
const inputs = matrix.gateInputs ?? [];
const missingInputs = inputs.filter((p) => !existsSync(join(ROOT, p)));
check(
  "门禁输入文档全部存在",
  missingInputs.length === 0,
  missingInputs.length ? `缺：${missingInputs.join("、")}` : `共 ${inputs.length} 份`,
);

// 是否被 .gitignore 排除：用 git 的权威判定（`git check-ignore`），不自己猜规则。
// 未安装 git 或不在仓库内时跳过——那是环境问题，不该伪装成"文档合规"。
import { spawnSync } from "node:child_process";
const ignored = [];
let gitUsable = true;
for (const p of inputs) {
  const r = spawnSync("git", ["check-ignore", "-q", p], { cwd: ROOT });
  if (r.error) {
    gitUsable = false;
    break;
  }
  if (r.status === 0) ignored.push(p);
}
if (gitUsable) {
  check(
    "门禁输入文档没有被 .gitignore 排除（否则新克隆上门禁必崩）",
    ignored.length === 0,
    ignored.length ? `被排除：${ignored.join("、")}` : "",
  );
  // 第 2 节那条豁免的**反向断言**：清单里的每个目录必须真的被 `.gitignore` 排除。
  // 没有这一条，豁免清单就退化成"想让哪条断言消失就把谁写进来"的万能口子——
  // 而 `apps` / `crates` / `tools` 恰恰是最不能豁免的那几个。
  //
  // **两种形状都要试**（`archive` 与 `archive/`）：`.gitignore` 里的目录规则写成
  // `archive/`（带尾斜杠）时，`git check-ignore archive` 对**不存在的目录**返回 1
  // ——它只按字面路径去匹配目录规则。实测：全新克隆上 `archive` → 1、`archive/` → 0，
  // 而 `参考`（规则为 `/参考`，无尾斜杠）两种形状都是 0。只试一种会把"确实被排除的
  // 私人目录"误判成"不该豁免"，这条保护性断言反而变成新的假阳性来源。
  const isIgnored = (p) =>
    ["", "/"].some((suffix) => spawnSync("git", ["check-ignore", "-q", p + suffix], { cwd: ROOT }).status === 0);
  const bogusPrivate = privateDirs.filter((d) => !declaredDirs.includes(d) || !isIgnored(d));
  check(
    "私人目录豁免清单里的每个目录都确实被 .gitignore 排除",
    bogusPrivate.length === 0,
    bogusPrivate.length ? `不该豁免：${bogusPrivate.join("、")}` : `共 ${privateDirs.length} 个`,
  );
} else {
  console.log("SKIP  git 不可用，跳过「输入文档是否入库」的校验");
}

// ── 4. git 钩子与矩阵一致 ───────────────────────────────────────
const hookDir = join(ROOT, "tools/hooks");
const hookFiles = existsSync(hookDir)
  ? readdirSync(hookDir).filter((f) => !f.startsWith("."))
  : [];
const declaredHooks = matrix.hookPhases ?? [];
const undeclaredHooks = hookFiles.filter((f) => !declaredHooks.includes(f));
const missingHooks = declaredHooks.filter((h) => !hookFiles.includes(h));
check(
  "tools/hooks 下的每个钩子都在矩阵里登记",
  undeclaredHooks.length === 0,
  undeclaredHooks.length ? `未登记：${undeclaredHooks.join("、")}` : "",
);
check(
  "矩阵登记的钩子都有实现文件",
  missingHooks.length === 0,
  missingHooks.length ? `缺实现：${missingHooks.join("、")}` : "",
);

// ── 5. check:* 必须归入且只归入一档 ─────────────────────────────
const allChecks = Object.keys(pkg.scripts ?? {}).filter((k) => k.startsWith("check:"));
const tiers = matrix.checkTiers ?? {};
const tierOf = new Map();
for (const [tier, names] of Object.entries(tiers)) {
  for (const n of names) {
    if (tierOf.has(n)) tierOf.set(n, `重复${tierOf.get(n)}+${tier}`);
    else tierOf.set(n, tier);
  }
}
const unclassified = allChecks.filter((n) => !tierOf.has(n));
const duplicated = [...tierOf.entries()].filter(([, t]) => t.startsWith("重复")).map(([n]) => n);
const ghosts = [...tierOf.keys()].filter((n) => !allChecks.includes(n));

check(
  "每条 check:* 都归入了某一档（阻断 / 延迟 / 手动）",
  unclassified.length === 0,
  unclassified.length ? `未归档：${unclassified.join("、")}` : `共 ${allChecks.length} 条`,
);
check(
  "没有 check:* 被同时归入多档",
  duplicated.length === 0,
  duplicated.length ? `重复归档：${duplicated.join("、")}` : "",
);
check(
  "矩阵里没有幽灵 check:*（脚本已删除但归档还在）",
  ghosts.length === 0,
  ghosts.length ? `幽灵项：${ghosts.join("、")}` : "",
);

// ── 6. 门禁脚本不得写死开发机绝对路径 ───────────────────────────
//
// 动机：`tools/` 下曾有 7 个门禁写死 `E:/Hamster Pouch/...`（见矩阵的 local-data 档）。
// 后果不是"报错"，而是**静默指向一个不存在或过期的本机文件**——换机器、重建仓库、
// 跑一次 `pnpm clean` 都会让它们失效，而失败信息只说"文件不存在"，看不出是路径写死。
// 判据很窄：只查 Windows 盘符绝对路径与 `~/` 开头的家目录路径；注释里**提到**旧路径
// 不算违规（历史说明需要保留），所以先抠掉注释再判。
{
  const walk = (dir, out = []) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (!["node_modules", "dist", ".git"].includes(e.name)) walk(join(dir, e.name), out);
      } else if (e.name.endsWith(".mjs")) {
        out.push(join(dir, e.name));
      }
    }
    return out;
  };
  const scripts = walk(join(ROOT, "tools"));
  // 只认"像绝对路径的字符串字面量"：盘符 + 路径分隔符，或 ~/ 开头。
  const ABS_RE = /["\x60]\s*(?:[A-Za-z]:[\\/][^"\x60\n]*|~[\\/][^"\x60\n]*)/g;
  // **判定的是"自指"这一类**：绝对路径指向**本仓库自己**，换任何一台机器、
  // 任何一个 clone 目录都会失效，而失败信息只说"文件不存在"。
  // 其它绝对路径（Edge 安装位置、个人语料库、conda 的 openssl）不在此列——
  // 它们确实是"本机事实"，硬编码是合理的，扩进来只会制造噪声。
  const repoBasenames = ["Hamster Pouch", "hamster-pouch", "Hamster-Pouch"];
  const isSelfRef = (s) =>
    repoBasenames.some((n) => s.includes(n)) ||
    s.replace(/\\/g, "/").toLowerCase().startsWith(ROOT.replace(/\\/g, "/").toLowerCase());
  const offenders = [];
  for (const file of scripts) {
    const raw = readFileSync(file, "utf8");
    const lines = raw.split("\n");
    // 逐行抠掉注释（行注释与块注释都按行处理：块注释里的路径也不算违规）。
    let inBlock = false;
    lines.forEach((line, i) => {
      let text = line;
      if (inBlock) {
        const end = text.indexOf("*/");
        if (end < 0) return;
        text = text.slice(end + 2);
        inBlock = false;
      }
      const blockStart = text.indexOf("/*");
      if (blockStart >= 0) {
        const blockEnd = text.indexOf("*/", blockStart + 2);
        if (blockEnd < 0) {
          inBlock = true;
          text = text.slice(0, blockStart);
        } else {
          text = text.slice(0, blockStart) + text.slice(blockEnd + 2);
        }
      }
      const code = text.replace(/\/\/.*$/, "");
      for (const m of code.matchAll(ABS_RE)) {
        const literal = m[0].slice(1).trim();
        const where = `${relative(ROOT, file).split("\\").join("/")}:${i + 1}`;
        if (isSelfRef(literal)) offenders.push(`${where}  ${literal.slice(0, 60)}`);
        else advisories.push(`${where}  ${literal.slice(0, 60)}`);
      }
    });
  }
  check(
    `门禁脚本不自指仓库的绝对路径（扫描 ${scripts.length} 个 .mjs）`,
    offenders.length === 0,
    offenders.length ? offenders.join(" | ") : "",
  );
  // 其余绝对路径只提示：它们是"本机事实"（浏览器装在哪、个人语料库在哪），
  // 硬编码本身没错，但值得让人看见——真要跑通得先确认这些路径在本机成立。
  if (advisories.length > 0) {
    console.log(`提示：${advisories.length} 处本机绝对路径（不阻断，属本机事实）`);
    for (const a of advisories.slice(0, 12)) console.log("  · " + a);
    if (advisories.length > 12) console.log(`  … 另有 ${advisories.length - 12} 处`);
  }
}

// ── 汇总 ────────────────────────────────────────────────────────
const passed = results.filter((r) => r.ok).length;
console.log(String.fromCharCode(10) + `${passed}/${results.length} 通过`);
process.exit(passed === results.length ? 0 : 1);
