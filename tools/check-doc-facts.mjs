// check-doc-facts.mjs：**文档里的定量事实必须等于代码的派生值**。
//
// ## 为什么需要它
//
// 约束体系里有一类内容最容易腐坏、又最难被现有门禁发现：**写进正文的数字**。
// 2026-12 实测到它已经腐坏——「宿主内置面板数」在文档里同时存在 16 与 17 两个值
// （真实值是 17），而 `check:panels` 只断言「代码 == 17」，**从不读文档里的数字**。
// 于是代码改对了、门禁全绿、文档悄悄过期，读者看到两个互相矛盾的数却没有任何提示。
//
// 本门禁把「可派生事实」从散文里拎出来单独校验：**事实的真相在代码里，文档只是它的副本**。
// 它与 `check:doc-status`（管措辞）互补：那条管「不许写未决措辞」，这条管「写下的数字必须是真的」。
//
// ## 两类断言
//
// 1. **锚点句（canonical）**：每份相关文档必须用**规定句式**写一次该事实，且数字等于代码派生值。
// 2. **扫描句（sweep）**：同一份文档里所有"宽松形态"的同类表述（`宿主内置 16 个`、`宿主内置 **16** 个`）
//    也必须等于派生值——这才是真正抓得住过期副本的那一刀。
//
// ## 只校验能机械派生的四类
//
// 前三类在 `FACTS` 表里（走"锚点句 + 扫描句"两段判定）：
//   1. 宿主内置**面板**数        ← packages/config/src/panels.ts: BUILTIN_PANEL_IDS.length
//   2. 宿主内置**控件**种类数    ← packages/config/src/controlFacts.generated.ts: CONTROL_KINDS.length
//   3. 宿主内置**蓝图节点**类型数 ← packages/config/src/blueprintValues.ts: BLUEPRINT_BUILTIN_NODE_TYPES.length
//
// 第四类在最后单独断言（它的"事实"是一个**文件计数**而不是散文里的数字，
// 没有锚点句可比，只能对账磁盘）：
//   4. **迁移文件**数（分库）     ← crates/*/migrations/**/*.sql
//
// 派生不出来的（历史时点的决策快照、段落里的举例）**一律不校验**——否则会变成
// "为了绿而改文档"的形式主义，而豁免清单本身又会变成新的腐坏点。
//
// 用法：pnpm check:doc-facts

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

const results = [];
const check = (label, ok, detail = "") => {
  results.push({ label, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
};

// ── 从代码侧派生真值 ──────────────────────────────────────────────

const config = await import(pathToFileURL(join(ROOT, "packages/config/src/index.ts")).href);
const panelCount = config.BUILTIN_PANEL_IDS.length;
const controlCount = config.CONTROL_KINDS.length;
const nodeTypeCount = config.BLUEPRINT_BUILTIN_NODE_TYPES.length;

/** 数迁移文件：`crates/<crate>/migrations/<sub>/*.sql`。 */
function countMigrations(crate, sub) {
  try {
    return readdirSync(join(ROOT, "crates", crate, "migrations", sub)).filter((f) =>
      f.endsWith(".sql"),
    ).length;
  } catch {
    return 0;
  }
}
const migrations = {
  repo: countMigrations("hp-repo", "repo"),
  global: countMigrations("hp-global", "global"),
  dict: countMigrations("hp-dict", "dict"),
  dictLib: countMigrations("hp-dict", "dict_lib"),
};
const migrationTotal = migrations.repo + migrations.global + migrations.dict + migrations.dictLib;

// ── 事实表 ──────────────────────────────────────────────────────
//
// canonical：锚点句，捕获组 1 = 数字。写法要求**恰好一种**，避免"同一事实多套说法"。
// sweep：宽松形态，用于在文档正文里抓过期副本。
// docs：参与校验的文档（均可被 `.gitignore` 排除，缺席时 SKIP 而不是假装通过）。

const FACTS = [
  {
    key: "内置面板数",
    expected: panelCount,
    canonical: /宿主内置 (\d+) 个面板/g,
    sweep: /宿主内置\s*\**\s*(\d+)\s*\**\s*个/g,
    docs: ["docs/spec/panel-standard.md", "docs/spec/control-standard.md", "docs/spec/blueprint-node-standard.md"],
    anchors: ["docs/spec/panel-standard.md"],
  },
  {
    key: "内置控件种类数",
    expected: controlCount,
    canonical: /宿主内置控件 (\d+) 种/g,
    sweep: /宿主内置控件\s*\**\s*(\d+)\s*\**\s*种/g,
    docs: ["docs/spec/control-standard.md"],
    anchors: ["docs/spec/control-standard.md"],
  },
  {
    key: "内置蓝图节点类型数",
    expected: nodeTypeCount,
    canonical: /宿主内置蓝图节点类型 (\d+) 种/g,
    sweep: /宿主内置蓝图节点类型\s*\**\s*(\d+)\s*\**\s*种/g,
    docs: ["docs/spec/blueprint-node-standard.md"],
    anchors: ["docs/spec/blueprint-node-standard.md"],
  },
];

// ── 断言 1：解析器自检（防止正则写坏后"永远绿"）────────────────────
// 门禁最常见的失效形态是正则忘了捕获组、或写成永远匹配不到的形式，于是永远 PASS。
// 这里用一句人写的样例句做往返：抓不到数字即失败。
{
  const samples = [
    ["宿主内置 7 个面板", /宿主内置 (\d+) 个面板/, 7],
    ["宿主内置 **7** 个", /宿主内置\s*\**\s*(\d+)\s*\**\s*个/, 7],
    ["宿主内置控件 7 种", /宿主内置控件 (\d+) 种/, 7],
    ["宿主内置蓝图节点类型 7 种", /宿主内置蓝图节点类型 (\d+) 种/, 7],
  ];
  const bad = samples.filter(([s, re, want]) => {
    const m = new RegExp(re.source).exec(s);
    return !m || Number(m[1]) !== want;
  });
  check(
    "事实句式的解析器可用（样例句都能取到数字）",
    bad.length === 0,
    bad.map(([s]) => s).join(" | "),
  );
}

// ── 断言 2：锚点句存在且等于派生值 ────────────────────────────────
for (const fact of FACTS) {
  for (const docPath of fact.anchors) {
    const name = docPath.split("/").pop();
    let text;
    try {
      text = read(docPath);
    } catch {
      console.log(`SKIP  ${name} 不存在（私人文档，不入库）`);
      continue;
    }
    const hits = [...text.matchAll(fact.canonical)].map((m) => Number(m[1]));
    check(
      `${name} 用规定句式写明了「${fact.key}」`,
      hits.length > 0,
      hits.length === 0 ? `未命中句式 /${fact.canonical.source}/` : "",
    );
    if (hits.length === 0) continue;
    const bad = [...new Set(hits.filter((n) => n !== fact.expected))];
    check(
      `${name} 的「${fact.key}」等于代码派生值 ${fact.expected}`,
      bad.length === 0,
      bad.length ? `文档写 ${bad.join(" / ")}，代码是 ${fact.expected}` : "",
    );
  }
}

// ── 断言 3：扫描句——过期副本一个都不许留 ─────────────────────────
for (const fact of FACTS) {
  for (const docPath of fact.docs) {
    const name = docPath.split("/").pop();
    let text;
    try {
      text = read(docPath);
    } catch {
      continue;
    }
    const hits = [...text.matchAll(fact.sweep)].map((m) => Number(m[1]));
    const bad = [...new Set(hits.filter((n) => n !== fact.expected))];
    check(
      `${name} 里没有「${fact.key}」的过期副本`,
      bad.length === 0,
      bad.length ? `出现过 ${bad.join(" / ")}（应为 ${fact.expected}）` : "",
    );
  }
}

// ── 断言 4：迁移文件分库计数与声明一致 ───────────────────────────
check(
  "四个库的迁移目录都有文件（repo / global / dict / dict_lib）",
  [migrations.repo, migrations.global, migrations.dict, migrations.dictLib].every((n) => n > 0),
  `repo=${migrations.repo} global=${migrations.global} dict=${migrations.dict} dict_lib=${migrations.dictLib}`,
);
{
  // schema-drift 属私人对账账（.gitignore 排除），缺席时跳过；它在场时则必须与磁盘一致。
  let drift = null;
  try {
    drift = read("docs/architecture/schema-drift.md");
  } catch {
    drift = null;
  }
  if (drift) {
    // 反引号在模板字符串里会打架，这里用字符常量拼正则（可读性用注释补）。
    const TICK = String.fromCharCode(96);
    // ⚠️ 这里的数字类必须写成 "\\d"（JS 字符串里两个字符 → 正则里 `\d`）。
    // 曾经写成 "\\\\d"（正则里是 `\\d`，匹配一段字面反斜杠），于是这条正则**永远
    // 匹配不到**、每次都走下面的 SKIP，而整份门禁仍报全绿——一次典型的"门禁失效
    // 形态是永远绿而不是永远红"。SKIP 分支不再能掩盖它：下面有解析器自检。
    const driftRE = new RegExp(
      ["个文件：", TICK, "repo/", TICK, " (\\d+)、", TICK, "global/", TICK, " (\\d+)、", TICK, "dict/", TICK, " (\\d+)、", TICK, "dict_lib/", TICK, " (\\d+)"].join(""),
    );
    // 解析器自检（同本文件「断言 1」的口径）：先用人写的样例句往返一次，
    // 正则写坏、捕获组写丢时**当场变红**，而不是让下面的 SKIP 把它咽下去。
    {
      const sample =
        "**23** 个文件：" + TICK + "repo/" + TICK + " 16、" + TICK + "global/" + TICK + " 5、" +
        TICK + "dict/" + TICK + " 1、" + TICK + "dict_lib/" + TICK + " 1";
      const probe = driftRE.exec(sample);
      const got = probe ? probe.slice(1, 5).map(Number) : [];
      check(
        "schema-drift 迁移数声明的解析器可用（样例句能取到 16/5/1/1）",
        got.length === 4 && got.join("/") === "16/5/1/1",
        got.length ? `实际 ${got.join("/")}` : "正则没抓到任何数字",
      );
    }
    const m = driftRE.exec(drift);
    if (m) {
      const declared = m.slice(1, 5).map(Number);
      const actual = [migrations.repo, migrations.global, migrations.dict, migrations.dictLib];
      check(
        `schema-drift 的迁移数声明（${declared.join("/")}）与磁盘一致`,
        declared.every((n, i) => n === actual[i]),
        `磁盘 ${actual.join("/")}（合计 ${migrationTotal}）`,
      );
    } else {
      console.log("SKIP  schema-drift 未找到迁移数声明，跳过该项");
    }
  } else {
    console.log(`SKIP  schema-drift.md 不存在（私人对账账，不入库）；磁盘迁移合计 ${migrationTotal}`);
  }
}

// ── 汇总 ────────────────────────────────────────────────────────
const passed = results.filter((r) => r.ok).length;
console.log(String.fromCharCode(10) + `${passed}/${results.length} 通过`);
process.exit(passed === results.length ? 0 : 1);
