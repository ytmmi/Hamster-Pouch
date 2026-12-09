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
  readFileSync(join(ROOT, "apps/desktop/src/app_ui/panels/SourcePanel.tsx"), "utf8"),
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
const typesSrc = readFileSync(
  join(ROOT, "apps/desktop/src/app_ui/shared/types/source.ts"),
  "utf8",
);

/** 分档逻辑的**纯逻辑**模块（零依赖，门禁可直接 import）。 */
const menu = await import(
  pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/sourceMenu.ts")).href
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
      /is_program: boolean/.test(typesSrc) &&
      /program_file_id: string \| null/.test(typesSrc),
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
}
