/**
 * 面板门禁分节 · **程序档案**（`programprofile`，D262 / 2026-12-08）。
 *
 * 这个面板的判据几乎全是"**七块内容各自的缺值路径**"与"**tag 与标记是两块**"这两件事，
 * 而它们都写在源码里，所以本分节以源码锚点为主、纯函数行为为辅。
 *
 * ## 拆分说明（阶段 6：tag 块可增删）
 *
 * tag 块的交互搬进了 `ProgramTagBlock.tsx`，两条写路径搬进了零依赖的
 * `programProfileOps.ts`。因此本节**读三个文件**：
 * - `ProgramProfilePanel.tsx`：主面板（标记块、封面 / 名 / 版本 / 简介 / 启动 / 统计）；
 * - `ProgramTagBlock.tsx`：tag 块（chips + ✕ 摘除 + 候选菜单）；
 * - `programProfileOps.ts`：**纯逻辑**，门禁直接 import 并**驱动**它。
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

const PANEL_DIR = join(ROOT, "apps/desktop/src/app_ui/panels/programprofile");
const styleSrc = readFileSync(join(PANEL_DIR, "programStyle.ts"), "utf8");
const panelSrc = [
  "ProgramProfilePanel.tsx",
  "ProgramHero.tsx",
  "ProgramLaunchSection.tsx",
  "ProgramMetaSection.tsx",
  "ProgramStatsSection.tsx",
]
  .map((f) => stripComments(readFileSync(join(PANEL_DIR, f), "utf8")))
  .join("\n");
const tagBlockSrc = stripComments(
  readFileSync(join(PANEL_DIR, "ProgramTagBlock.tsx"), "utf8"),
);
const opsSrc = readFileSync(join(PANEL_DIR, "programProfileOps.ts"), "utf8");
const stylesCss = readFileSync(join(ROOT, "apps/desktop/src/app_ui/shared/styles.css"), "utf8");

const style = await import(pathToFileURL(join(PANEL_DIR, "programStyle.ts")).href);
const ops = await import(pathToFileURL(join(PANEL_DIR, "programProfileOps.ts")).href);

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
    /showStats && <ProgramStatsSection/.test(panelSrc),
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
      /parts\.last/.test(panelSrc) &&
      /parts\.duration/.test(panelSrc) &&
      /parts\.launches/.test(panelSrc),
  );
  check(
    "封面是唯一**不存在空态**的一块：拿不到图标时画文字封面（不是空白/灰块）",
    /TextCover/.test(panelSrc) && !/cover-empty|封面缺失/.test(panelSrc),
  );
  check(
    "启动按钮**永远显示**（未设主 exe 时仍可点，并就地展开候选列表）",
    /pf-launch/.test(panelSrc) &&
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
        /runStatsParts\(stats\)/.test(panelSrc) &&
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
    /data-block="tags"/.test(tagBlockSrc) &&
      /data-block="marks"/.test(panelSrc) &&
      // 各自的空态判据也各在自己的文件里（tag 块看 `tags`，标记块看 `effectiveMarks`）。
      /tags\.length === 0/.test(tagBlockSrc) &&
      /effectiveMarks\.length === 0/.test(panelSrc),
  );
  check(
    "两套**独立读写**：标记走 `file.setMarks`（`file_marks`），不在标记入口里写 tag 表",
    /fileSetMarks/.test(panelSrc) &&
      // 反向：标记的增删路径里不出现 tag 的写入命令。
      !/tagAddFile|addTagToFile|fileSetTags/.test(panelSrc),
  );
  check(
    "两套**独立配色**（.pf-chip-tag / .pf-chip-mark 不同）：它们不是同一样东西",
    /\.pf-chip-tag\s*\{/.test(stylesCss) && /\.pf-chip-mark\s*\{/.test(stylesCss),
  );
  check(
    "tag chip 与标记 chip **视觉上仍可区分**（tag 用 accent、标记用 warning），且 tag chip 带 ✕",
    // 两者的描边色来源不同（accent vs warning）。
    /\.pf-chip-tag\s*\{[^}]*--accent/.test(stylesCss) &&
      /\.pf-chip-mark\s*\{[^}]*--warning/.test(stylesCss) &&
      // tag chip 里的 ✕ 也走 accent（不借用标记的 warning 色）。
      /\.pf-chip-tag \.tag-pill-x\s*\{/.test(stylesCss),
  );
  check(
    "标记候选**由 `BLUEPRINT_MARK_TREE` 派生**（D268 / F5），不再写死三个串",
    // 真值只有一处：`程序` 节点的 `children`（`game` / `tool` 就在那里）。
    // 旧版写死 `["program","game","tool"]`——加 `game`/`tool` 时那份清单**恰好也要改**，
    // 只改一处就会让标记菜单少一项，而**没有任何门禁会发现**（两边都是合法 TS）。
    /programMarkChoices\(/.test(panelSrc) &&
      /BLUEPRINT_MARK_TREE\.find\(/.test(panelSrc) &&
      // 反向：不得再出现写死三个 id 的数组字面量。
      !/"program",\s*"game",\s*"tool"/.test(panelSrc),
    "写死的清单与树是两个真值源，漂移后菜单会少一项且无人发现",
  );

  // ------------------------------ 3b. tag 块可增删（阶段 6） ------------------------------

  check(
    "tag 块有**加**路径与**去**路径（chips 上的 ✕ 摘除 + 「添加 tag」菜单）",
    // 去：chips 上的 ✕ 按钮绑定 `applyTag("remove", …)`。
    // 断言**绑定**而不只是「源码里出现过」：一个被 `{false ? … : null}` 关掉的按钮
    // 也算「源码里有」——那正是本门禁要挡的退化（用户点不到 ✕）。
    /onClick=\{\([^)]*\)\s*=>\s*(?:\{\s*e\.stopPropagation\(\);\s*)?void applyTag\("remove"/.test(tagBlockSrc) &&
      /className="tag-pill-x"/.test(tagBlockSrc) &&
      // 加：候选菜单里的项绑定 `applyTag("add", …)`。
      /onClick=\{\(\) => void applyTag\("add"/.test(tagBlockSrc) &&
      // 「添加 tag」按钮真的存在（tag 块有独立的入口，不是复用标记块的按钮）。
      /program\.profile\.addTag/.test(tagBlockSrc) &&
      // 反向：不得有关掉整条路径的**硬开关**（`{false ? … }` / `{true ? … : null}`）。
      !/\{false \?/.test(tagBlockSrc) &&
      !/\{true \?[^}]*: null/.test(tagBlockSrc),
  );
  check(
    "tag 块的写路径走 `tagAdd` / `tagRemove`（`file_tags`），**不碰** `fileSetMarks`",
    /writeProgramTag\(/.test(tagBlockSrc) &&
      /tagAdd,\s*tagRemove/.test(tagBlockSrc) &&
      // 反向：tag 块里不得出现标记的写命令（两块不混的第一半）。
      !/fileSetMarks/.test(tagBlockSrc),
  );
  check(
    "标记块的写路径走 `fileSetMarks`，**不碰** `tagAdd` / `tagRemove`（两块不混的第二半）",
    /writeProgramMark\(/.test(panelSrc) &&
      /\{ fileSetMarks \}/.test(panelSrc) &&
      // 反向：主面板里不得直接调用 tag 的写命令（tag 的增删只在 tag 块里）。
      !/\btagAdd\(/.test(panelSrc) &&
      !/\btagRemove\(/.test(panelSrc),
  );
  check(
    "tag 块同时支持**仓库词库候选**（`tagTree`）与**输入框直添**（不碰 `tagCreate*`/`tagRename`/`tagDelete`）",
    /tagTree\(repoId\)/.test(tagBlockSrc) &&
      // 词库由 `api.tagTree` 读；不引 `tagCreate*` / `tagRename` / `tagDelete`。
      !/tagCreateRoot|tagCreateChild|tagCreateSibling|tagRename|tagDelete/.test(tagBlockSrc) &&
      /<input/.test(tagBlockSrc) &&
      /submitInput/.test(tagBlockSrc),
  );
  check(
    "tag 增删成功后**刷新详情**（`reload()`），不做本地乐观更新（失败时不半更新）",
    /await onChanged\(\)/.test(tagBlockSrc) &&
      /onChanged=\{reload\}/.test(panelSrc),
  );
  check(
    "tag 操作的报错走面板既有的 `error` 状态（`.pf-error`），不是自己弹窗",
    /onError\(/.test(tagBlockSrc) &&
      /onError=\{setError\}/.test(panelSrc) &&
      /\.pf-error/.test(stylesCss),
  );

  // ------------------------------ 3c. 两条写路径的**行为**（纯函数驱动） ------------------------------

  check(
    "纯逻辑模块零依赖（不 import React / Tauri / 项目模块，门禁可直接 import）",
    !/from "react"/.test(opsSrc) &&
      !/@tauri-apps/.test(opsSrc) &&
      // 也不 import 任何项目内模块（保持可独立驱动）。
      !/from "\.\.?\//.test(opsSrc) &&
      typeof ops.writeProgramTag === "function" &&
      typeof ops.writeProgramMark === "function",
  );

  // ** spies：三个间谍函数一起喂进去，看每次只有该走的那一个被调用。
  // 这是「两块不混」最硬的判据——不是读源码猜的，是**驱动**出来的。
  const spy = () => {
    const calls = [];
    return {
      calls,
      tagAdd: async (args) => {
        calls.push(["tagAdd", args]);
      },
      tagRemove: async (args) => {
        calls.push(["tagRemove", args]);
      },
      fileSetMarks: async (args) => {
        calls.push(["fileSetMarks", args]);
        return 1;
      },
    };
  };
  const target = { repoId: "repo-1", fileId: "file-1" };

  const addSpy = spy();
  await ops.writeProgramTag("add", addSpy, target, "游戏");
  check(
    "**加 tag 只调 `tagAdd`**（不调 `tagRemove`、更不调 `fileSetMarks`）",
    addSpy.calls.length === 1 &&
      addSpy.calls[0][0] === "tagAdd" &&
      addSpy.calls[0][1].tagName === "游戏" &&
      addSpy.calls[0][1].fileIds.length === 1 &&
      addSpy.calls[0][1].fileIds[0] === "file-1",
    JSON.stringify(addSpy.calls.map((c) => c[0])),
  );

  const removeSpy = spy();
  await ops.writeProgramTag("remove", removeSpy, target, "游戏");
  check(
    "**去 tag 只调 `tagRemove`**（**绝不调 `fileSetMarks`** —— 删 tag 不动标记）",
    removeSpy.calls.length === 1 &&
      removeSpy.calls[0][0] === "tagRemove" &&
      removeSpy.calls[0][1].tagName === "游戏",
    JSON.stringify(removeSpy.calls.map((c) => c[0])),
  );

  const markSpy = spy();
  await ops.writeProgramMark(markSpy, target, "game", true);
  check(
    "**加标记只调 `fileSetMarks`**（**绝不调 `tagAdd`** —— 打标记不写 tag 表）",
    markSpy.calls.length === 1 &&
      markSpy.calls[0][0] === "fileSetMarks" &&
      markSpy.calls[0][1].add.length === 1 &&
      markSpy.calls[0][1].add[0] === "game" &&
      // 两半互斥：一次只动一个方向。
      markSpy.calls[0][1].remove === undefined,
    JSON.stringify(markSpy.calls.map((c) => c[0])),
  );

  const unmarkSpy = spy();
  await ops.writeProgramMark(unmarkSpy, target, "game", false);
  check(
    "**去标记只调 `fileSetMarks`**（且走 `remove` 半，不动 `add`）",
    unmarkSpy.calls.length === 1 &&
      unmarkSpy.calls[0][0] === "fileSetMarks" &&
      unmarkSpy.calls[0][1].remove.length === 1 &&
      unmarkSpy.calls[0][1].remove[0] === "game" &&
      unmarkSpy.calls[0][1].add === undefined,
    JSON.stringify(unmarkSpy.calls.map((c) => c[0])),
  );

  // 词库扁平化：交叉 tag 只出现一次、深度取最浅、按名字排序。
  const tree = [
    {
      id: "t1",
      name: "游戏",
      color: null,
      count: 3,
      is_cross: false,
      children: [
        {
          id: "t2",
          name: "射击",
          color: null,
          count: 2,
          is_cross: true,
          children: [],
        },
      ],
    },
    {
      id: "t3",
      name: "射击",
      color: null,
      count: 2,
      is_cross: true,
      children: [],
    },
    { id: "t4", name: "工具", color: null, count: 1, is_cross: false, children: [] },
  ];
  const flat = ops.flattenProgramTagTree(tree);
  check(
    "tag 词库扁平化：**交叉 tag 只出现一次**（多上级不重复列）、深度取最浅、按名字排序",
    flat.length === 3 &&
      flat.map((o) => o.name).join(",") === "射击,工具,游戏" &&
      // 「射击」既是根又是子级 ⇒ 取更浅的那次（深度 0）。
      flat.find((o) => o.name === "射击").depth === 0 &&
      flat.find((o) => o.name === "游戏").depth === 0,
    flat.map((o) => `${o.name}@${o.depth}`).join(","),
  );
  check(
    "tag 候选 = 词库里**已有**的 tag − 这个程序**已带**的 tag（已带的不再列）",
    ops
      .programTagCandidates(tree, ["游戏"])
      .map((o) => o.name)
      .join(",") === "射击,工具",
  );
  check(
    "tag 块**没有 tag 时整块收起**（与标记块同款：`collapse`，不是显示「暂无」）",
    // tag 块的缺值形态在七块表里登记为 `collapse`（标记块同款，不显示「暂无」）。
    style.blockFallback("tags") === "collapse" &&
      // 收起的是**内容**；「添加 tag」按钮永远在（否则空状态下再也加不上）。
      /tags\.length === 0/.test(tagBlockSrc) &&
      /program\.profile\.tagsEmpty/.test(tagBlockSrc) &&
      /program\.profile\.addTag/.test(tagBlockSrc),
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
    "程序档案按职责拆分（主面板 + 零依赖的样式 / 七块表 / 两条写路径 + tag 块）",
    existsSync(join(PANEL_DIR, "ProgramProfilePanel.tsx")) &&
      existsSync(join(PANEL_DIR, "programStyle.ts")) &&
      existsSync(join(PANEL_DIR, "programProfileOps.ts")) &&
      existsSync(join(PANEL_DIR, "ProgramTagBlock.tsx")),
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
        "program.profile.addTag",
        "program.profile.pickTag",
        "program.profile.noTagCandidates",
        "program.profile.tagListFailed",
        "program.profile.tagAddFailed",
        "program.profile.tagRemoveFailed",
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

  // ============================== 7. D268 阶段 3：F1–F8 ==============================

  // ---- F1 真封面（修 D-3）----
  check(
    "F1 封面用 `program.cover` 的**原图**，与 `program.icon` 的图标**分开取**（D-3 的形态是两个分支同值）",
    /programCover\(/.test(panelSrc) &&
      /setCoverPath\(/.test(panelSrc) &&
      // 反向：不得再出现"三元两个分支都返回 iconPath"的写法。
      !/cover_file_name !== null && iconPath !== null/.test(panelSrc),
    "那条三元表达式两个分支返回同一个值 ⇒ 设了封面也看不出区别（D-3）",
  );

  // ---- F2 主 exe 可设（修 D-1）----
  check(
    "F2 主 exe 是**常驻下拉**（候选来自 `program.exeCandidates`），不是靠启动失败来补",
    /programExeCandidates\(/.test(panelSrc) &&
      /setExeCandidates\(/.test(panelSrc) &&
      /onSetMainExe\(/.test(panelSrc) &&
      // 下拉里必须有"当前没设"的空值项，否则看不出当前是未设置。
      /program\.profile\.noExeSet/.test(panelSrc),
    "旧版只能靠「未设时点启动」补，而那条路是死代码（needs_setup 恒空，D-1）",
  );
  check(
    "F2 设主 exe 走 `program.update`；**清空**走 `clear` 而不是空串（三态不混）",
    /setMainExe = useCallback\(/.test(panelSrc) &&
      /\{ clear: \["exeRelativePath"\] \}/.test(panelSrc),
  );

  // ---- F3 备用启动项（修 D-2）----
  check(
    "F3 备用启动项有**写入口**（`altLaunches` 整体替换；这一列此前从没被写进过，D-2）",
    /altLaunches:/.test(panelSrc) &&
      /addAltLaunch\(/.test(panelSrc) &&
      /onRemoveAltLaunch\(/.test(panelSrc) &&
      // 整体替换：两次写都传的是**整组**，不是单条。
      /altLaunches: nextAlts/.test(panelSrc),
    "`alt_launches_json` 建了列、`ProgramPatch` 也有字段，但入参没暴露 ⇒ 用户改不了",
  );
  check(
    "F3 备用项与主 exe **不重复**（主 exe 在 `exe_relative_path`，备用项只放其余那些）",
    /item\.path !== detail\.item\.exe_relative_path/.test(panelSrc),
  );

  // ---- F4 简介可折叠 + 点击行内直编 ----
  check(
    "F4 简介支持点击直编与长文本「展开 / 收起」",
    /pf-desc-actions/.test(panelSrc) &&
      /expanded/.test(panelSrc) &&
      /program\.profile\.expandDesc/.test(panelSrc) &&
      /program\.profile\.collapseDesc/.test(panelSrc) &&
      /pf-editable/.test(panelSrc) &&
      !/className="pf-desc"[\s\S]{0,200}onDoubleClick/.test(panelSrc),
  );

  // ---- F5 标记块从树派生 ----
  check(
    "F5 标记候选由 `BLUEPRINT_MARK_TREE` 派生（`programMarkChoices`），不写死三个串",
    /BLUEPRINT_MARK_TREE/.test(panelSrc) &&
      /export function programMarkChoices\(/.test(panelSrc) &&
      !/"program",\s*"game",\s*"tool"/.test(panelSrc),
  );
  check(
    "F5 `programMarkChoices` 的**行为**：取 `程序` 分支自己 + 它的 children（顺序与树一致）",
    (() => {
      // 不 import .tsx（Node 的 TS 剥离不处理 JSX），因此按源码锚点断言派生写法，
      // 并以 TS 侧的树作为真值核对它确实含 game / tool。
      const tree = config.BLUEPRINT_MARK_TREE;
      const branch = tree.find((n) => n.id === "program");
      return (
        branch !== undefined &&
        Array.isArray(branch.children) &&
        branch.children.map((c) => c.id).join(",") === "game,tool" &&
        /\[branch\.id, \.\.\.\(branch\.children \?\? \[\]\)\.map\(/.test(panelSrc)
      );
    })(),
  );

  // ---- F6 设为封面 ----
  check(
    "F6 封面右键/按钮给「设为封面 / 清除封面」，候选是 `program.cover` 返回的目录内图片",
    /onOpenCoverMenu/.test(panelSrc) &&
      /coverCandidates\.map\(/.test(panelSrc) &&
      /applyCover\(/.test(panelSrc) &&
      /programSetCover\(/.test(panelSrc) &&
      /program\.profile\.clearCover/.test(panelSrc),
  );
  check(
    "F6 清除封面传**空串**（后端据此走 `Some(None)` 清空那一列，而不是写一个空名字）",
    /applyCover\(""\)/.test(panelSrc),
  );
  check(
    "封面为图标时显示为**正方形**（`.pf-cover-square`），支持选择文件与拖入图像设置自定义封面",
    /pf-cover-square/.test(panelSrc) &&
      /\.pf-cover\.pf-cover-square\s*\{[^}]*aspect-ratio:\s*1\s*\/\s*1/.test(stylesCss) &&
      /programSetCustomCover/.test(panelSrc) &&
      /pickCoverFile/.test(panelSrc) &&
      /isExternalFileDrag/.test(panelSrc) &&
      /resolveDroppedFilePaths/.test(panelSrc) &&
      /onDropCustomCover/.test(panelSrc),
  );
  check(
    "程序档案展示识别出的游戏引擎徽标（`.pf-engine-badge`）",
    /pf-engine-badge/.test(panelSrc) && /\.pf-engine-badge\s*\{/.test(stylesCss),
  );

  // ---- F7 取消登记入口 ----
  check(
    "F7 档案工具条有「取消登记」（此前只在程序预览的右键里）",
    /programUnregister\(/.test(panelSrc) &&
      /pf-btn danger/.test(panelSrc) &&
      // 取消登记之后要清掉全局选中（那一行已经不在了），否则面板停在一个空壳上。
      /app\.setSelectedFile\(null\)/.test(panelSrc),
  );

  // ---- F8 样式 2 真的变样 ----
  check(
    "F8 样式 2（列表式）**共用同一棵 DOM**、只换排布（每一条取值都有消费点）",
    // 面板根节点仍按 `data-style` 分流；CSS 侧的两条选择器已在阶段 1 落地
    // （`program-link.mjs` 断言它们存在），这里钉住"面板确实按样式渲染"。
    /data-style=\{style\}/.test(panelSrc) &&
      /\.pf-panel\[data-style="list"\]\s*\.pf-hero\s*\{/.test(stylesCss),
  );

  // ---- i18n：阶段 3 的新文案三语齐备 ----
  check(
    "阶段 3 的新文案三语齐备（封面 / 主 exe / 备用项 / 简介折叠）",
    (() => {
      const dicts = ["zh-CN.ts", "zh-TW.ts", "en.ts"].map((f) =>
        readFileSync(join(ROOT, `apps/desktop/src/app_ui/i18n/${f}`), "utf8"),
      );
      const needed = [
        "program.profile.coverHint",
        "program.profile.noCoverCandidates",
        "program.profile.clearCover",
        "program.profile.exe",
        "program.profile.exeHint",
        "program.profile.noExeSet",
        "program.profile.addAlt",
        "program.profile.addAltHint",
        "program.profile.removeAlt",
        "program.profile.expandDesc",
        "program.profile.collapseDesc",
        "program.profile.edit",
      ];
      const missing = [];
      for (const [i, src] of dicts.entries()) {
        const lang = ["zh-CN", "zh-TW", "en"][i];
        for (const key of needed) {
          if (!new RegExp(`"${key.replace(/\./g, "\\.")}":`).test(src)) {
            missing.push(`${lang}:${key}`);
          }
        }
      }
      if (missing.length > 0) console.log(`  缺失键: ${missing.join(", ")}`);
      return missing.length === 0;
    })(),
  );

  // ---- D-8：范围提示不再写死层数 ----
  check(
    "D-8 候选范围提示**不写死层数**（原写「及其下三层」，而 `CANDIDATE_MAX_DEPTH` 实测已是 6）",
    (() => {
      const dicts = ["zh-CN.ts", "zh-TW.ts", "en.ts"].map((f) =>
        readFileSync(join(ROOT, `apps/desktop/src/app_ui/i18n/${f}`), "utf8"),
      );
      // 正向：三语都在说"及其子目录"这一层意思（不绑定具体数字）。
      const ok = dicts.every((src) => /scopeHint\.(dir|source)":\s*"[^"]*[子sub]/i.test(src));
      // 反向：任何一语的 scopeHint 都不得再出现具体层数。
      const hardcoded = dicts.some((src) =>
        /scopeHint\.(dir|source)":\s*"[^"]*(三层|三層|three levels|three)/i.test(src),
      );
      return ok && !hardcoded;
    })(),
    "写死层数 ⇒ 那个常量一改文案就撒谎，而没有任何门禁比对它",
  );
}
