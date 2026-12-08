/**
 * 面板门禁分节 · **程序档案**（`programprofile`，D262 / 2026-12-08）。
 *
 * 这个面板的判据几乎全是"**七块内容各自的缺值路径**"与"**tag 与标记是两块**"这两件事，
 * 而它们都写在源码里，所以本分节以源码锚点为主、纯函数行为为辅。
 *
 * 用法：`pnpm check:panels`（由 `tools/check-panels.mjs` 按顺序调用）。
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { check, eqList, stripComments } from "./harness.mjs";
import { ROOT, config, optionValues } from "./shared.mjs";

/** 本面板的 id（与 `BUILTIN_PANEL_IDS` 一致）。 */
const PANEL_ID = "programprofile";

const styleSrc = readFileSync(
  join(ROOT, "apps/desktop/src/app_ui/panels/programprofile/programStyle.ts"),
  "utf8",
);
const panelSrc = stripComments(
  readFileSync(
    join(ROOT, "apps/desktop/src/app_ui/panels/programprofile/ProgramProfilePanel.tsx"),
    "utf8",
  ),
);
const stylesCss = readFileSync(join(ROOT, "apps/desktop/src/app_ui/shared/styles.css"), "utf8");

const style = await import(
  pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/programprofile/programStyle.ts")).href
);

export default async function run() {
  // ============================== 1. 样式槽位（如实登记的过渡态） ==============================

  check(
    "程序档案的纯逻辑模块零依赖（不 import React / Tauri，门禁可直接 import）",
    !/from "react"/.test(styleSrc) && !/@tauri-apps/.test(styleSrc) &&
      typeof style.normalizeProgramStyle === "function",
  );
  check(
    "样式：声明候选 ↔ 实现的取值域逐项相等（当前仅 `poster`——**过渡态**，加样式 2 时零结构改动）",
    eqList(optionValues(PANEL_ID, "style"), [...style.PROGRAM_STYLES]) &&
      style.PROGRAM_STYLES.length >= 1,
    `声明=${optionValues(PANEL_ID, "style").join(",")} 实现=${[...style.PROGRAM_STYLES].join(",")}`,
  );
  check(
    "样式归一化：非法取值回落缺省（失败方向 = 画得出来，不是空白面板）",
    style.normalizeProgramStyle("bogus") === style.DEFAULT_PROGRAM_STYLE &&
      style.normalizeProgramStyle(undefined) === style.DEFAULT_PROGRAM_STYLE &&
      style.normalizeProgramStyle("poster") === "poster",
  );
  check(
    "面板根节点挂 `data-style`（CSS 按 `[data-style=…]` 分流）",
    /data-style=\{style\}/.test(panelSrc),
  );
  check(
    "面板设置 `showStats` 关掉即**整块不渲染**（不是渲染成空）",
    /showStats && stats !== null/.test(panelSrc),
  );

  // ============================== 2. 七块内容（R7） ==============================

  // 块清单是**门禁的对账基准**：用户明确要求"七块"，块数变了必须同时改文档与本断言。
  check(
    "七块内容齐备（封面 / 程序名 / 版本 / 简介 / tag / 标记 / 启动 / 运行统计）",
    style.PROGRAM_PROFILE_BLOCKS.length === 7 &&
      eqList(
        style.PROGRAM_PROFILE_BLOCKS.map((b) => b.key),
        ["cover", "name", "version", "description", "tags", "launch", "stats"],
      ),
    `实际 ${style.PROGRAM_PROFILE_BLOCKS.length} 块：${style.PROGRAM_PROFILE_BLOCKS.map((b) => b.key).join(",")}`,
  );
  // 每块的缺值形态都是四种之一（`textCover` / `placeholder` / `collapse` / `never`）。
  check(
    "每块的缺值形态都在闭集内（textCover / placeholder / collapse / never）",
    style.PROGRAM_PROFILE_BLOCKS.every((b) =>
      ["textCover", "placeholder", "collapse", "never"].includes(b.fallback),
    ) &&
      style.blockFallback("cover") === "textCover" &&
      style.blockFallback("version") === "placeholder" &&
      style.blockFallback("tags") === "collapse" &&
      style.blockFallback("launch") === "never",
  );
  check(
    "缺值一律渲染 `—`（**不省略该行**）：程序名 / 版本 / 简介三处直接走 `orPlaceholder`，统计三处走 `runStatsParts`",
    // 三处直接占位。
    (panelSrc.match(/orPlaceholder\(/g) ?? []).length >= 3 &&
      // 统计那三处（启动次数 / 累计时长 / 最近启动）由 `runStatsParts` 统一给，
      // 它内部对缺值给 `—`、对估值给 `≈`（见下一条）。
      /runStatsParts\(/.test(panelSrc) &&
      /stats\.last/.test(panelSrc) &&
      /stats\.duration/.test(panelSrc) &&
      /stats\.launches/.test(panelSrc),
  );
  check(
    "封面是唯一**不存在空态**的一块：拿不到图标时画文字封面（不是空白/灰块）",
    /TextCover/.test(panelSrc) && !/cover-empty|封面缺失/.test(panelSrc),
  );
  check(
    "启动按钮**永远显示**（未设主 exe 时仍可点，并就地展开候选列表）",
    /pf-launch-btn/.test(panelSrc) &&
      /launchCandidates !== null/.test(panelSrc) &&
      /launchCandidates\.length > 0/.test(panelSrc),
  );
  check(
    "统计含估值项时以 `≈` 前缀区分（裁决 6 的附带要求）",
    // 面板把 `estimatedRunSeconds` 交给 `runStatsParts`，后者按它决定要不要加 `≈`。
    (() => {
      const viewSrc = readFileSync(
        join(ROOT, "apps/desktop/src/app_ui/panels/programpreview/programView.ts"),
        "utf8",
      );
      return (
        /runStatsParts\(detail\.stats\)/.test(panelSrc) &&
        // `runStatsParts` 里 `estimated` 由 `estimatedRunSeconds > 0` 判定，
        // 再传给 `formatRunDuration` 决定前缀。
        /estimatedRunSeconds > 0/.test(viewSrc) &&
        /formatRunDuration\(stats\.totalRunSeconds, estimated\)/.test(viewSrc) &&
        /estimated \? `≈\$\{text\}` : text/.test(viewSrc)
      );
    })(),
  );

  // ============================== 3. tag 与标记是两块（裁决 2 的重点） ==============================

  check(
    "tag 与标记是**两个独立区块**（各自 data-block，各自整块收起，不是合成一块）",
    /data-block="tags"/.test(panelSrc) &&
      /data-block="marks"/.test(panelSrc) &&
      /detail\.tags\.length === 0/.test(panelSrc) &&
      /detail\.marks\.length === 0/.test(panelSrc),
  );
  check(
    "两套**独立读写**：标记走 `file.setMarks`（`file_marks`），不在标记入口里写 tag 表",
    /fileSetMarks\(/.test(panelSrc) &&
      // 反向：标记的增删路径里不出现 tag 的写入命令。
      !/tagAddFile|addTagToFile|fileSetTags/.test(panelSrc),
  );
  check(
    "两套**独立配色**（.pf-chip-tag / .pf-chip-mark 不同）：它们不是同一样东西",
    /\.pf-chip-tag\s*\{/.test(stylesCss) && /\.pf-chip-mark\s*\{/.test(stylesCss),
  );
  check(
    "标记候选**由清单渲染**（`program` / `game` / `tool`），不是手写一串字符串",
    /MARK_CHOICES/.test(panelSrc) &&
      /blueprint\.mark\.\$\{mark\}/.test(panelSrc) &&
      /"program",\s*"game",\s*"tool"/.test(panelSrc),
  );

  // ============================== 4. 窄面板用容器查询 ==============================

  check(
    "窄面板改竖排的判据是**容器查询**（不是面板最小宽度、不是窗口宽度）——D224 / D226 的口径",
    /\.pf-panel\s*\{[^}]*container-type:\s*inline-size/.test(stylesCss) &&
      /@container \(max-width: 520px\)/.test(stylesCss) &&
      // 窄面板段里封面与信息改单列。
      /@container \(max-width: 520px\)[\s\S]{0,400}\.pf-hero\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/.test(
        stylesCss,
      ),
  );
  check(
    "宽面板仍并排（修窄面板不能反过来毁掉宽面板）",
    /\.pf-hero\s*\{[^}]*grid-template-columns:\s*180px minmax\(0, 1fr\)/.test(stylesCss),
  );

  // ============================== 5. 布局与 i18n ==============================

  check(
    "程序档案按职责拆分（主面板 + 零依赖的样式 / 七块表）",
    existsSync(join(ROOT, "apps/desktop/src/app_ui/panels/programprofile/ProgramProfilePanel.tsx")) &&
      existsSync(join(ROOT, "apps/desktop/src/app_ui/panels/programprofile/programStyle.ts")),
  );
  check(
    "程序档案**不自己接 dockview 事件**，也不在面板里直接 `convertFileSrc`",
    !/onDidActiveChange|onDidVisibilityChange/.test(panelSrc) && !/convertFileSrc/.test(panelSrc),
  );
  check(
    "面板标题与全部文案三语齐备（`panel.programprofile` 与 `program.profile.*` / `program.settings.*`）",
    (() => {
      const dicts = ["zh-CN.ts", "zh-TW.ts", "en.ts"].map((f) =>
        readFileSync(join(ROOT, `apps/desktop/src/app_ui/i18n/${f}`), "utf8"),
      );
      const needed = [
        "panel.programprofile",
        "program.profile.noSelection",
        "program.profile.launch",
        "program.profile.running",
        "program.profile.noExe",
        "program.profile.version",
        "program.profile.description",
        "program.profile.tags",
        "program.profile.marks",
        "program.profile.tagsEmpty",
        "program.profile.marksEmpty",
        "program.profile.addMark",
        "program.profile.launchCount",
        "program.profile.totalRun",
        "program.profile.lastLaunched",
        "program.profile.refresh",
        "program.settings.style",
        "program.settings.style.poster",
        "program.settings.showStats",
      ];
      const missing = [];
      for (const [i, src] of dicts.entries()) {
        const lang = ["zh-CN", "zh-TW", "en"][i];
        for (const key of needed) {
          if (!new RegExp(`"${key.replace(/\./g, "\\.")}":`).test(src)) missing.push(`${lang}:${key}`);
        }
      }
      if (missing.length > 0) console.log(`  缺失键: ${missing.join(", ")}`);
      return missing.length === 0;
    })(),
  );

  // ============================== 6. 注册声明 ==============================

  check(
    "程序档案 `has_class = false`（只「看一个程序」，挑程序在程序预览里做——与 bookreader 同一分工）",
    config.panelSpec(PANEL_ID)?.hasClass === false,
  );
}
