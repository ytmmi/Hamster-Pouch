// check-doc-status.mjs：扫描 docs/**/*.md，检测残留的未决状态措辞并报告，
// 防止未决措辞误导实现。
//
// ## 规则 2：失效结论必须指明"被谁取代"（2026-12 新增）
//
// 规则 1 只拦「状态：草案」「待确认」两种写法。但实测文档里更常见的误导措辞是
// 「**已作废**」「**已被 …取代**」「**仍未结案**」——它们不会被规则 1 拦住，
// 而恰恰是读者最容易读成"现状"的那类句子。把结论直接删掉不行（历史必须留痕），
// 所以采用的判据是：**说某条失效，就必须在同一句里指明取代它的是什么**。
//
// 判据（只对 `docs/spec/` 与 `docs/rfc/` 生效——这两处是**读者当规范用**的地方）：
// 出现「已作废 / 已被…取代 / 仍未结案」的行，若前后各一小段里找不到可追的指向
// （决策编号 `D数字`、`RFC 数字`、`第 N 条`、`决策 N`，或 `本轮 / 上方 / 下文 / 后文`
// 这类指向相邻正文的说法），就报出来。
//
// **这条规则只提示、不阻断**（2026-12 定口径）。原因：实测首轮命中 10 处，
// 其中 7 处是**合规写法**——「已被本条之后的最新一轮推翻」「已被上方修订取代」，
// 它们确实给出了可追的指向，只是指向的是相邻正文而不是决策编号。
// 按"宁可断言窄，也不要断言脆"的取舍：为了变绿去改这些正确的文档，
// 正是要避免的"为绿而改文档"的形式主义。所以它输出的是一条**待人判断的线索**，
// 不参与退出码。真要强制，得先把判据从"词形"换成"能解析出目标"，那是另一件事。
// `docs/architecture/` 与 `docs/issues/` 不受此限：前者本身就是决策与历史账，
// 后者的"已修复"由 `docs/issues/README.md` 的准入判据管。
import { readdirSync, statSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = "docs";
let failed = false;

// 需要标记的措辞：状态行非"正式草案/已确认"，或出现待确认类词汇。
const BAD_PATTERNS = [/状态：草案(?!。)/, /待确认/];

/** 规则 2：失效结论必须带指向（决策编号 / RFC / 第 N 条）。 */
const SUPERSEDED_RE = /已作废|已被[^。\n]{0,24}取代|仍未结案/g;
const POINTER_RE =
  /D\d+|RFC\s*\d+|第\s*\d+\s*条|决策\s*\d+|本轮|上方|下文|后文|本条之后|下一行|下一段|本节/;
/** 只提示不阻断：见文件头「这条规则只提示、不阻断」。 */
const advisories = [];
const POINTER_SCOPE = /^(docs[\\/](spec|rfc)[\\/])/;

function checkSuperseded(p, text) {
  if (!POINTER_SCOPE.test(p.split("\\").join("/"))) return;
  for (const m of text.matchAll(SUPERSEDED_RE)) {
    // 取「该处起 240 字符」作为判定窗口：允许指向紧跟在同一句或下一句里。
    const at = m.index ?? 0;
    const window = text.slice(Math.max(0, at - 120), at + 240);
    if (!POINTER_RE.test(window)) {
      const line = text.slice(0, at).split("\n").length;
      advisories.push(`${p}:${line}  「${m[0]}」周边未见可追的指向`);
    }
  }
}

function walk(dir) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith(".md")) {
      const text = readFileSync(p, "utf8");
      for (const re of BAD_PATTERNS) {
        if (re.test(text)) {
          console.error(`[check-doc-status] ${p}: 命中未决措辞`);
          failed = true;
          break;
        }
      }
      checkSuperseded(p, text);
    }
  }
}

walk(ROOT);

// 提示项集中打印在最后：它们需要人判断，不该淹没在真正的失败里，也不进退出码。
if (advisories.length > 0) {
  console.log(
    `[check-doc-status] 提示：${advisories.length} 处失效措辞周边未见指向（不阻断，待人判断）`,
  );
  for (const a of advisories) console.log("  · " + a);
}

process.exit(failed ? 1 : 0);
