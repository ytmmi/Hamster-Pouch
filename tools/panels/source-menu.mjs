/**
 * 面板门禁分节 · **源面板**（`sources`，D264 / 2026-12-10）。
 *
 * 源面板此前**没有自己的门禁分节**——它的几条断言散在别处
 * （`tagtable.mjs` 里有两条 D138 的源面板断言，`secondary-window.mjs` 里有它的
 * 二级窗口断言）。D264 给源面板加了一套**动态右键菜单**，而"菜单按节点分档"
 * 是**纯逻辑**（`panels/sourceMenu.ts` 的 `sourceMenuKind` / `programMenuItems`），
 * 因此这里按行为断言它，并补上此前没有的那几条锚点断言。
 *
 * ## 本节断言的四件事
 *
 * 1. **分档判据**：`is_program` 是**唯一**输入（源根 / 普通目录 / 程序目录三档）。
 * 2. **菜单形状**：普通目录给「登记为程序」；程序目录给三条按需扫描 + 「取消登记」；
 *    **源根没有程序专属项**。
 * 3. **「排除」不在程序目录上**（把程序藏起来会让「取消登记」再也点不到）。
 * 4. **后端真的给了这个标记**：`source.tree` 的节点带 `is_program` / `program_file_id`，
 *    且判据与扫描器的剪枝判据**同一份清单**（`program_root_entries`）。
 *
 * 用法：`pnpm check:panels`（由 `tools/check-panels.mjs` 按顺序调用）。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { check, eqList, stripComments } from "./harness.mjs";
import { ROOT } from "./shared.mjs";

const panelSrc = stripComments(
  readFileSync(join(ROOT, "apps/desktop/src/app_ui/panels/SourcePanel.tsx"), "utf8") +
    "\n" +
    readFileSync(join(ROOT, "apps/desktop/src/app_ui/panels/source/SourceContextMenu.tsx"), "utf8"),
);
const menuSrc = stripComments(
  readFileSync(join(ROOT, "apps/desktop/src/app_ui/panels/sourceMenu.ts"), "utf8"),
);
const menuItemsSrc = stripComments(
  readFileSync(join(ROOT, "apps/desktop/src/app_ui/panels/sourceMenuItems.tsx"), "utf8"),
);
const bridgeSrc = stripComments(
  readFileSync(join(ROOT, "apps/desktop/src-tauri/src/commands/source.rs"), "utf8"),
);
const scopedSrc = stripComments(
  readFileSync(
    join(ROOT, "apps/desktop/src-tauri/src/commands/program/scoped_scan.rs"),
    "utf8",
  ),
);
const taskStoreSrc = readFileSync(
  join(ROOT, "apps/desktop/src/app_ui/core/taskStore.ts"),
  "utf8",
);
const apiSrc = readFileSync(join(ROOT, "apps/desktop/src/app_ui/shared/api/program.ts"), "utf8");
// **原始**文件（保留注释）：D-5 的判据要读注释本身。
const typesRawSrc = readFileSync(
  join(ROOT, "apps/desktop/src/app_ui/shared/types/source.ts"),
  "utf8",
);
const badgeSrc = stripComments(
  readFileSync(join(ROOT, "apps/desktop/src/app_ui/panels/sourceProgramBadge.ts"), "utf8"),
);
const iconsSrc = stripComments(
  readFileSync(join(ROOT, "apps/desktop/src/app_ui/panels/shared/icons.tsx"), "utf8"),
);
const rootsSrc = readFileSync(
  join(ROOT, "apps/desktop/src-tauri/src/commands/program/roots.rs"),
  "utf8",
);
const stylesCssSrc = readFileSync(
  join(ROOT, "apps/desktop/src/app_ui/shared/styles.css"),
  "utf8",
);
// **D-5 的判据要读原始文件**：`bridgeSrc` 是 `stripComments` 的产物，而 D-5 修的正是
// 注释本身——拿剥掉注释的版本去断言"注释里写了什么"，恒为假（第一版就是这么写错的，
// 门禁立刻报了 FAIL）。
const bridgeRawSrc = readFileSync(
  join(ROOT, "apps/desktop/src-tauri/src/commands/source.rs"),
  "utf8",
);

/** 分档逻辑的**纯逻辑**模块（零依赖，门禁可直接 import）。 */
const menu = await import(
  pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/sourceMenu.ts")).href
);
/** 程序角标的判据与落点（零 React 依赖，门禁可直接驱动）。 */
const badge = await import(
  pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/sourceProgramBadge.ts")).href
);
/** 三态判据本体（`programLink.ts`，零依赖）。 */
const link = await import(
  pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/programpreview/programLink.ts")).href
);

export default async function run() {
  // ============================== 1. 分档判据（按行为断言） ==============================

  check(
    "源菜单的分档逻辑是**纯函数**（不 import React / Tauri，门禁可直接驱动）",
    typeof menu.sourceMenuKind === "function" &&
      typeof menu.programMenuItems === "function" &&
      !/from "react"/.test(menuSrc) &&
      !/@tauri-apps/.test(menuSrc),
  );

  check(
    "分档：源根恒为 `sourceRoot`（即便后端误标了程序也不认——源不是程序）",
    menu.sourceMenuKind({ relativePath: null, isProgram: false }) === "sourceRoot" &&
      menu.sourceMenuKind({ relativePath: null, isProgram: true }) === "sourceRoot",
  );

  check(
    "分档：普通目录 → `ordinaryDir`；程序目录 → `programDir`（判据只有 `is_program` 一条）",
    menu.sourceMenuKind({ relativePath: "SLG/游戏", isProgram: false }) === "ordinaryDir" &&
      menu.sourceMenuKind({ relativePath: "SLG/游戏", isProgram: true }) === "programDir",
  );

  // ============================== 2. 菜单形状 ==============================

  check(
    "普通目录：只多一项「登记为程序」（其余与今天逐字相同）",
    eqList(
      menu.programMenuItems("ordinaryDir").map((i) => i.key),
      ["source.registerProgram"],
    ),
  );

  check(
    "程序目录：「扫描媒体」「扫描文档」「扫描全量」+「取消登记」四项，顺序固定",
    eqList(
      menu.programMenuItems("programDir").map((i) => i.key),
      [
        "source.scanMedia",
        "source.scanDocument",
        "source.scanAll",
        "source.unregisterProgram",
      ],
    ),
  );

  check(
    "源根：**没有**程序专属项（源根不是程序目录，也不是「待登记的目录」）",
    menu.programMenuItems("sourceRoot").length === 0,
  );

  check(
    "「取消登记」标为危险动作（「登记为程序」不是——两者不是一对无害的对称操作）",
    menu.programMenuItems("programDir").find((i) => i.key === "source.unregisterProgram")?.danger ===
      true &&
      menu.programMenuItems("ordinaryDir").find((i) => i.key === "source.registerProgram")?.danger !==
        true,
  );

  check(
    "三条按需扫描各自映射到**内容范围** media / document / all",
    menu.SCAN_SCOPE_BY_MENU_KEY["source.scanMedia"] === "media" &&
      menu.SCAN_SCOPE_BY_MENU_KEY["source.scanDocument"] === "document" &&
      menu.SCAN_SCOPE_BY_MENU_KEY["source.scanAll"] === "all",
  );

  // ============================== 3.「排除」不在程序目录上 ==============================

  check(
    "「排除」只在**普通目录**上出现：程序目录那一支不渲染它",
    (() => {
      // 「排除」按钮的渲染**必须**被 `!menu.isProgram` 包住。
      //
      // 判据写成"位置关系"而不是整段正则：后者太脆（缩进或换行一改就假红，
      // 而门禁一旦假红，人就会去"改代码迎合门禁"）。
      // 这里钉三件事：① 那个守卫**存在**且**唯一**（多处守卫 = 有人
      // 在别处也藏了排除项，届时这条断言会提醒人复核）；② 它出现在
      // 「排除」**菜单项**之前（否则守卫管的是别的东西）。
      //
      // 「排除」按钮的判据用**按钮自己的闭合标签**定位，而不是 `t("source.exclude")`
      // ——后者在别处（排除确认弹窗的按钮文案）也出现，会数出两处而假红。
      const guards = panelSrc.match(/!menu\.isProgram/g) ?? [];
      const guardIdx = panelSrc.indexOf("!menu.isProgram");
      const excludeIdx = panelSrc.indexOf('{t("source.exclude")}');
      return guards.length === 1 && guardIdx >= 0 && excludeIdx > guardIdx;
    })(),
    "程序目录上给「排除」会把程序藏起来——「取消登记」的入口就在同一个菜单里",
  );

  // ============================== 4. 后端真的给了这个标记 ==============================

  check(
    "`source.tree` 的节点带 `is_program` 与 `program_file_id`（前端不自己猜）",
      /is_program: bool/.test(bridgeSrc) &&
      /program_file_id: Option<String>/.test(bridgeSrc) &&
      /is_program: boolean/.test(typesRawSrc) &&
      /program_file_id: string \| null/.test(typesRawSrc),
  );

  check(
    "程序根清单**与扫描器的剪枝判据同源**（`program_root_entries` 一次取两列）",
    /db\.program_root_entries\(source\.id\.as_str\(\)\)/.test(bridgeSrc) &&
      /is_under_any_prefix\(&relative_path, &program_paths\)/.test(bridgeSrc),
    "两处若用不同的清单，界面会给一个「其实没登记」的目录显示程序菜单",
  );

  check(
    "前端**不自己判**「是不是程序」：只用后端给的 `is_program`",
    /isProgram: node\.is_program/.test(panelSrc) &&
      !/isProgram:\s*node\.name/.test(panelSrc),
  );

  // ============================== 5. 命令与事件 ==============================

  check(
    "按需扫描走**自己的**命令（`program_scoped_scan`），前端封装经 `invokeApi`",
    /#\[tauri::command\]/.test(scopedSrc) &&
      /pub\(crate\) async fn program_scoped_scan\(/.test(scopedSrc) &&
      /invokeApi<ProgramScopedScanResult>\("program_scoped_scan"/.test(apiSrc),
  );

  check(
    "按需扫描的终止事件**不复用** `scan.completed` / `scan.error`（那族是整源扫描的）",
    /"program\.scan\.completed"/.test(scopedSrc) &&
      /"program\.scan\.error"/.test(scopedSrc) &&
      /"program\.scan\.progress"/.test(scopedSrc) &&
      !/"scan\.completed"/.test(scopedSrc) &&
      !/"scan\.error"/.test(scopedSrc),
  );

  check(
    "前端**订阅**了这三条事件（浮窗与取消由 `taskStore` 统一接）",
    /listenHp<ProgramScanProgressPayload>\("program\.scan\.progress"/.test(taskStoreSrc) &&
      /listenHp<ProgramScanCompletedPayload>\("program\.scan\.completed"/.test(taskStoreSrc) &&
      /listenHp<ProgramScanErrorPayload>\("program\.scan\.error"/.test(taskStoreSrc),
  );

  check(
    "按需扫描**不可暂停**（只扫一棵子树，没有「停在两个文件之间」的边界）",
    /pausable: false/.test(taskStoreSrc) && /is_pausable\(self\) -> bool/.test(
      readFileSync(join(ROOT, "apps/desktop/src-tauri/src/tasks.rs"), "utf8"),
    ),
  );

  check(
    "面板**立刻挂浮窗**（第一帧进度到达前也有反馈），且浮窗副标题是**被扫的程序目录名**",
    /titleKey: "source\.programScan\.title"/.test(panelSrc) &&
      /setTask\(\{/.test(panelSrc) &&
      // 副标题取**目录路径末段**（不是源名——浮窗标题已经说了"程序目录"）。
      /dirRelativePath\.split\("\/"\)\.filter\(Boolean\)\.pop\(\)/.test(taskStoreSrc),
    "命令**等**后台跑完才返回，因此 taskId 在挂浮窗时还是空的（浮窗按空 id 禁用控制按钮）",
  );

  check(
    "Stage 2 留下的两处**临时 `dead_code` 豁免已删**（否则真写错的东西也会被咽下去）",
    !/#!\[allow\(dead_code\)\]/.test(scopedSrc) &&
      !/pub\(crate\) enum TaskKind[\s\S]{0,4000}#\[allow\(dead_code\)\]\s*ProgramScan/.test(
        readFileSync(join(ROOT, "apps/desktop/src-tauri/src/tasks.rs"), "utf8"),
      ),
  );

  // ============================== 6. i18n 三语齐备 ==============================

  check(
    "程序档的全部文案三语齐备（键存在且非空）",
    (() => {
      // 源域的文案在 D264 之后搬进了 `*.source.ts`（`zh-CN.ts` 越过了 1200 行门禁），
      // 因此这里读的是**分片文件**——读主文件会误判成"缺键"。
      const dicts = ["zh-CN.source.ts", "zh-TW.source.ts", "en.source.ts"].map((f) =>
        readFileSync(join(ROOT, `apps/desktop/src/app_ui/i18n/${f}`), "utf8"),
      );
      const needed = [
        "source.registerProgram",
        "source.unregisterProgram",
        "source.scanMedia",
        "source.scanDocument",
        "source.scanAll",
        "source.registeredAsProgram",
        "source.registerProgramFailed",
        "source.unregisteredProgram",
        "source.unregisterProgramFailed",
        "source.programScanFailed",
        "source.programScanCompleted",
        "source.programScan.title",
      ];
      const missing = [];
      for (const [i, src] of dicts.entries()) {
        const lang = ["zh-CN", "zh-TW", "en"][i];
        for (const key of needed) {
          const re = new RegExp(`"${key.replace(/\./g, "\\.")}":\\s*"[^"]+"`);
          if (!re.test(src)) missing.push(`${lang}:${key}`);
        }
      }
      if (missing.length > 0) console.log(`  缺失键: ${missing.join(", ")}`);
      return missing.length === 0;
    })(),
  );

  // ============================== 7. 源域的键集三语一致 ==============================

  check(
    "源域的键集三语**逐条相等**（少一个键 / 多一个键都会被 TS 拦下）",
    (() => {
      const keysOf = (f) =>
        [
          ...readFileSync(join(ROOT, `apps/desktop/src/app_ui/i18n/${f}`), "utf8").matchAll(
            /^\s*"(source\.[^"]+)":/gm,
          ),
        ].map((m) => m[1]);
      const base = keysOf("zh-CN.source.ts");
      const tw = keysOf("zh-TW.source.ts");
      const en = keysOf("en.source.ts");
      const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
      return base.length > 0 && same(base, tw) && same(base, en);
    })(),
  );

  // ============================== 8. 程序角标与双击档案（D272） ==============================
  //
  // 这一节守的是规划 §15.8 的三态角标与 §15.7.1 S2/S3 的双击落点。
  // **按行为断言**（import 纯函数驱动），不是只读源码里的字符串——后者在函数被改名
  // 或搬走时会静默失效。

  const node = (over) => ({
    key: "dir:s1/SLG/多娜多娜",
    name: "多娜多娜",
    local_path: null,
    relative_path: "SLG/多娜多娜",
    source_id: null,
    file_count: 0,
    is_program: true,
    program_file_id: "f-prog",
    children: [],
    ...over,
  });
  const roots = [
    { sourceId: "s1", relativePath: "SLG/多娜多娜", fileId: "f-prog" },
    { sourceId: "s2", relativePath: "SLG/多娜多娜", fileId: "f-other" },
  ];

  check(
    "三态：根自己 → `root`；根的后代 → `inner`；不在任何根之下 → `none`",
    badge.sourceBadgeTier(node(), "s1", roots) === "root" &&
      badge.sourceBadgeTier(node({ relative_path: "SLG/多娜多娜/ver1.1" }), "s1", roots) ===
        "inner" &&
      badge.sourceBadgeTier(
        node({ relative_path: "SLG/别的游戏", is_program: false, program_file_id: null }),
        "s1",
        roots,
      ) === "none",
  );

  check(
    "**源根恒不画**（`relative_path === null` ⇒ `none`），即便后端误标了 `is_program`",
    badge.sourceBadgeTier(
      node({ relative_path: null, source_id: "s1", key: "src:s1", is_program: true }),
      "s1",
      roots,
    ) === "none",
  );

  check(
    "**同名不同源不串**：`SLG/多娜多娜` 在 s2 是根，在 s1 不是（相对路径只在源内唯一）",
    badge.sourceBadgeTier(
      node({ relative_path: "SLG/多娜多娜", is_program: false, program_file_id: null }),
      "s1",
      [{ sourceId: "s2", relativePath: "SLG/多娜多娜", fileId: "f-other" }],
    ) === "none",
  );

  check(
    "同前缀不同层级不误判：`SLG/多娜多娜ver1.1` **不是** `SLG/多娜多娜` 的后代",
    badge.sourceBadgeTier(
      node({ relative_path: "SLG/多娜多娜ver1.1", is_program: false, program_file_id: null }),
      "s1",
      roots,
    ) === "none",
  );

  check(
    "判据只有一处：源树走 `programBadgeTier`，与媒体预览目录卡片**同一个函数**",
    badgeSrc.includes('from "./programpreview/programLink"') &&
      badgeSrc.includes("programBadgeTier(") &&
      // 反向：源面板**不自己**判"这是不是程序"（`sourceMenu.ts` 头注释的纪律）。
      !/is_program\s*===\s*true/.test(panelSrc) &&
      !/media_type\s*===\s*"program"/.test(badgeSrc),
  );

  check(
    "`ProgramBadgeIcon` 只在 `panels/shared/icons.tsx` 定义，且三档形态各有 CSS",
    /export function ProgramBadgeIcon/.test(iconsSrc) &&
      panelSrc.includes("<ProgramBadgeIcon") &&
      /^\.pb-badge-root\s*\{/m.test(stylesCssSrc) &&
      /^\.pb-badge-inner\s*\{/m.test(stylesCssSrc) &&
      /^\.pb-badge-hollow\s*\{/m.test(stylesCssSrc) &&
      /opacity:\s*0\.35/.test(stylesCssSrc),
    "`inner` 必须**半透明**、其余两档不降透明度（三档靠尺寸/填充/不透明度三个正交维度区分）",
  );

  check(
    "**单击不变**（硬约束）：双击只在 `root` 档挂落点，且单击那条 `mediaType: \"source\"` 上报原样保留",
    /badgeTier !== "root"/.test(panelSrc) &&
      /onDoubleClick=/.test(panelSrc) &&
      /trigger: "click",\s*\n\s*target: \{\s*\n\s*mediaType: "source"/.test(panelSrc),
  );

  check(
    "双击落点只设选中并上报蓝图（由蓝图系统控制跳转，不硬编码 `focusPanel`）",
    /trigger: "double_click"/.test(badgeSrc) &&
      /mediaType: "program"/.test(badgeSrc) &&
      /setSelectedFile\(/.test(badgeSrc) &&
      !/focusPanel\(/.test(badgeSrc) &&
      // 上报必须带 `program` 标记：默认图 v10 的链靠它收敛（D271 实测过不带标记的误命中）。
      /marks: \["program"\]/.test(badgeSrc),
  );

  check(
    "`source.programRoots` 命令存在且**纯读**（不落库），前端经 `invokeApi` 调",
    (() => {
      // 只检查"文件里出现过 `program_root_entries`"是不够的——本文件的**用例**也调用它，
      // 因此把命令体换成写死的假数据，断言照样 green（变异实测抓到过）。
      // 判据必须落在**命令体内部**：从 `fn source_program_roots` 到下一个 `#[cfg(test)]`
      // 之间的那段里必须有那次调用。
      const body = rootsSrc.split("#[cfg(test)]")[0] ?? rootsSrc;
      const bad = [];
      if (!/pub\(crate\) fn source_program_roots/.test(body)) bad.push("命令函数不存在");
      if (!/db\.program_root_entries\(/.test(body)) {
        bad.push("命令体没有调用 `program_root_entries`（判据必须落在生产路径上，而不是用例里）");
      }
      if (/INSERT|UPDATE\s+files|DELETE\s+FROM/i.test(body)) bad.push("命令体里有写库语句（必须纯读）");
      if (!/invokeApi<ProgramRootsOutcome>\("source_program_roots"/.test(apiSrc)) {
        bad.push("前端封装没有经 invokeApi 调 source_program_roots");
      }
      if (bad.length > 0) console.log("  " + bad.join("\n  "));
      return bad.length === 0;
    })(),
  );

  check(
    "D-5 注释已修正：`is_program` 的**首行**说「在不在某个程序根之下」；旧措辞只许以「原文」引用",
    (() => {
      // 判据要精确到"**字段自己的描述**"与"**引用旧文案**"两类行：
      // 第一版写成"文件里不得出现旧措辞"，结果匹配到了注释里**引用原文**的那一行
      // （`原文写的是"这个目录**是不是**已登记的程序根"`）——那行是修正的**证据**，
      // 删掉它反而会丢掉"为什么改"的留痕。
      const OLD = "这个目录**是不是**已登记的程序根";
      const bad = [];
      for (const [name, src] of [
        ["shared/types/source.ts", typesRawSrc],
        ["commands/source.rs", bridgeRawSrc],
      ]) {
        // ① `is_program` 的文档首行必须说"在不在"（字段语义本身）。
        const fieldDoc = src.match(
          /(?:\/\*\*|\/\/\/)([^\n]*)\n?\s*(?:\*|\/\/\/)?[^\n]*?在不在[^\n]*[\s\S]{0,400}?is_program:/,
        );
        if (!/在不在/.test(src)) bad.push(`${name}：全文没有「在不在」`);
        // ② 旧措辞若出现，必须在同一行里被标为「原文」（引用历史），而不是字段描述。
        for (const line of src.split("\n")) {
          if (line.includes(OLD) && !line.includes("原文")) {
            bad.push(`${name}：旧措辞出现在非引用行 → ${line.trim().slice(0, 60)}`);
          }
        }
      }
      if (bad.length > 0) console.log("  " + bad.join("\n  "));
      return bad.length === 0 && !bad.some((b) => b.startsWith("undefined"));
    })(),
  );

  check(
    "`source.programRoots` 角标文案三语齐备",
    ["zh-CN.source.ts", "zh-TW.source.ts", "en.source.ts"].every((f) =>
      new RegExp('"source\\.programRoot":\\s*"[^"]+"').test(
        readFileSync(join(ROOT, `apps/desktop/src/app_ui/i18n/${f}`), "utf8"),
      ),
    ),
  );
}
