/**
 * 面板门禁分节 · **程序面板的联动判据**（D266 阶段 1，2026-12-10）。
 *
 * 规划 §15.13 的阶段 1 是**纯判据层**：`programLink.ts`（跟随源 + 三态角标）、
 * `programSelection.ts`（选中集与显示顺序）、`programView.ts` 扩取值域、
 * `programStyle.ts` 加样式 2。本分节只断言这一层，**不**断言面板接线
 * （那是阶段 2/3 的 `program-preview.mjs` / `program-profile.mjs`）。
 *
 * ## 本分节的核心手法：**驱动纯函数**，不是对源码写正则
 *
 * 这一层最容易漂移的两个判据恰好都是"看起来对、实际错"的形态：
 *
 * 1. **前缀比对写成 `startsWith(prefix)`** —— `a/bc` 会被当成 `a/b` 的后代；
 * 2. **Shift 范围用原始顺序** —— 屏幕上的两格之间选出一段**别处**的条目。
 *
 * 这两条只能靠**跑它**发现（正则看得出来 `startsWith` 存在，看不出它少了 `/`）。
 * 因此本分节的断言全部是"喂夹具、看结果"，并配了两条**变异实测**的说明。
 *
 * 用法：`pnpm check:panels`（由 `tools/check-panels.mjs` 按顺序调用）。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { check, eqList } from "./harness.mjs";
import { ROOT, config, optionValues } from "./shared.mjs";

const PANEL_DIR = join(ROOT, "apps/desktop/src/app_ui/panels/programpreview");
const linkSrc = readFileSync(join(PANEL_DIR, "programLink.ts"), "utf8");
const selectionSrc = readFileSync(join(PANEL_DIR, "programSelection.ts"), "utf8");
const viewSrc = readFileSync(join(PANEL_DIR, "programView.ts"), "utf8");
const styleSrc = readFileSync(
  join(ROOT, "apps/desktop/src/app_ui/panels/programprofile/programStyle.ts"),
  "utf8",
);
const stylesCss = readFileSync(join(ROOT, "apps/desktop/src/app_ui/shared/styles.css"), "utf8");

const link = await import(pathToFileURL(join(PANEL_DIR, "programLink.ts")).href);
const selection = await import(
  pathToFileURL(join(PANEL_DIR, "programSelection.ts")).href
);
const view = await import(pathToFileURL(join(PANEL_DIR, "programView.ts")).href);
const style = await import(
  pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/programprofile/programStyle.ts"))
    .href
);

export default async function run() {
  // ============================== 1. 零依赖（可被门禁直接驱动） ==============================

  check(
    "联动判据模块零依赖（不 import React / Tauri / 项目内模块，门禁可直接 import 并驱动它）",
    !/from "react"/.test(linkSrc) &&
      !/@tauri-apps/.test(linkSrc) &&
      !/from "\.\.?\/.*"/.test(linkSrc) &&
      typeof link.partitionByLink === "function",
  );
  check(
    "选中判据模块零依赖（同上；判据与 React 钩子分离，与 `mediaPreviewSelection.ts` 同一拆法）",
    !/from "react"/.test(selectionSrc) &&
      !/@tauri-apps/.test(selectionSrc) &&
      !/from "\.\.?\/.*"/.test(selectionSrc) &&
      typeof selection.selectProgramIds === "function",
  );

  // ============================== 2. 相对路径的归一 ==============================

  // 归一的三条口径各自都会在真机上出错（反斜杠 / 尾斜杠 / 重复分隔符），
  // 而错了之后的症状是"角标不出现"或"角标出现在无关目录上"，都不报错。
  check(
    "相对路径归一：反斜杠转 `/`、去首尾空白与斜杠、折叠重复分隔符；空串 = 源根（合法值）",
    link.normalizeRelativePath("SLG\\多娜多娜") === "SLG/多娜多娜" &&
      link.normalizeRelativePath("/a/b/") === "a/b" &&
      link.normalizeRelativePath("  a//b  ") === "a/b" &&
      link.normalizeRelativePath("") === "" &&
      link.normalizeRelativePath(null) === "",
  );

  // ============================== 3. 前缀判据（**变异实测点 ①**） ==============================

  // **变异实测**：把 `isSameOrUnderPrefix` 里的 `${base}/` 改成 `base`（即退化成
  // 裸 `startsWith`）⇒ 下面第一条立刻红（`a/bc` 会被判成 `a/b` 的后代）。
  check(
    "前缀判据**不是**裸 `startsWith`：`a/bc` 不属于 `a/b`（同级目录不得被当成后代）",
    link.isSameOrUnderPrefix("a/bc", "a/b") === false &&
      link.isSameOrUnderPrefix("a/b/c", "a/b") === true &&
      // 相等也算（"就是程序根本身"必须命中）。
      link.isSameOrUnderPrefix("a/b", "a/b") === true &&
      // 空前缀 = 源根，命中一切（与 `source.tree` 的 `is_under_any_prefix` 同口径）。
      link.isSameOrUnderPrefix("any/path", "") === true &&
      // 反斜杠两侧混着给也认（真机上两种来源都存在）。
      link.isSameOrUnderPrefix("SLG\\多娜多娜\\x", "SLG/多娜多娜") === true,
  );

  check(
    "程序根的**相等**判据与源过滤：相对路径只在源内唯一，跨源同名目录不得互相冒充",
    (() => {
      const roots = [
        { sourceId: "s1", relativePath: "SLG/多娜多娜" },
        { sourceId: "s2", relativePath: "SLG/多娜多娜" },
        { sourceId: "s1", relativePath: "demo/犬公主" },
      ];
      const s1 = link.programRootsOf(roots, "s1");
      return (
        eqList(s1, ["SLG/多娜多娜", "demo/犬公主"]) &&
        link.programRootsOf(roots, "s2").length === 1 &&
        link.programRootsOf(roots, null).length === 0 &&
        link.isProgramRoot("SLG/多娜多娜", s1) === true &&
        link.isProgramRoot("/SLG/多娜多娜/", s1) === true &&
        // 后代**不是**根（这是三态里 `root` 与 `inner` 的分界）。
        link.isProgramRoot("SLG/多娜多娜/sub", s1) === false &&
        // 空路径（源根）永远不是程序根。
        link.isProgramRoot("", s1) === false
      );
    })(),
  );

  check(
    "嵌套程序根取**最长命中**（先登记 `demo` 又登记 `demo/犬公主` 时，内层那个才是它的归属）",
    (() => {
      const roots = ["demo", "demo/犬公主"];
      return (
        link.programRootOf("demo/犬公主/game_Data", roots) === "demo/犬公主" &&
        link.programRootOf("demo/别的/x", roots) === "demo" &&
        link.programRootOf("RPG/x", roots) === null
      );
    })(),
  );

  // ============================== 4. 角标三态 ==============================

  check(
    "角标取值域是闭集三档（`root` 实心 / `inner` 半透明 / `none` 不画）",
    eqList([...link.PROGRAM_BADGE_TIERS], ["root", "inner", "none"]),
    `实际=${[...link.PROGRAM_BADGE_TIERS].join(",")}`,
  );
  check(
    "三态判据：根 → `root`、后代 → `inner`、别处 → `none`；**源根恒不画**（它是源本身，不是某个程序）",
    (() => {
      const roots = [{ sourceId: "s1", relativePath: "demo/犬公主" }];
      const tier = (relativePath, isProgram) =>
        link.programBadgeTier({ sourceId: "s1", relativePath, isProgram, roots });
      return (
        tier("demo/犬公主", true) === "root" &&
        tier("demo/犬公主/game_Data", true) === "inner" &&
        tier("demo/别的", false) === "none" &&
        // 源根（`null` 与空串都算）恒 `none`。
        tier(null, false) === "none" &&
        tier("", false) === "none"
      );
    })(),
  );
  check(
    "`inner` 是两条来源的**并集**：`isProgram` 说「在子树内」**或** 前缀命中都算（来源快照过期时不丢角标）",
    (() => {
      // 情形 A：后端说在程序根之下，但 roots 快照里没有那一条（快照过期）。
      const a = link.programBadgeTier({
        sourceId: "s1",
        relativePath: "demo/犬公主/game_Data",
        isProgram: true,
        roots: [],
      });
      // 情形 B：媒体预览的目录卡片没有 `isProgram`，只能靠前缀。
      const b = link.programBadgeTier({
        sourceId: "s1",
        relativePath: "demo/犬公主/game_Data",
        isProgram: undefined,
        roots: [{ sourceId: "s1", relativePath: "demo/犬公主" }],
      });
      return a === "inner" && b === "inner";
    })(),
  );

  // ============================== 5. 「跟随源」三档 ==============================

  check(
    "「跟随源」取值域三档（off / source / dir），缺省 `dir`（用户此刻指的是**那一个目录**）",
    eqList([...link.PROGRAM_LINK_MODES], ["off", "source", "dir"]) &&
      link.DEFAULT_PROGRAM_LINK_MODE === "dir",
  );
  check(
    "档位归一：非法取值回落缺省（失败方向 = 仍在跟随，不是静默失效）",
    link.normalizeProgramLinkMode("bogus") === link.DEFAULT_PROGRAM_LINK_MODE &&
      link.normalizeProgramLinkMode(undefined) === link.DEFAULT_PROGRAM_LINK_MODE &&
      link.normalizeProgramLinkMode("off") === "off" &&
      link.normalizeProgramLinkMode("source") === "source",
  );
  check(
    "范围降级：**有范围时不许偷偷放宽**；缺目录退成源档、缺源退成不跟随（不装作在跟随）",
    (() => {
      const full = { sourceId: "s1", dirPath: "SLG/多娜多娜" };
      return (
        link.resolveProgramLinkMode("dir", full) === "dir" &&
        link.resolveProgramLinkMode("source", full) === "source" &&
        link.resolveProgramLinkMode("off", full) === "off" &&
        // 缺目录 → 目录档退成源档。
        link.resolveProgramLinkMode("dir", { sourceId: "s1", dirPath: null }) === "source" &&
        // 缺源 → 退成不跟随（源档与目录档都退）。
        link.resolveProgramLinkMode("dir", { sourceId: null, dirPath: "a" }) === "off" &&
        link.resolveProgramLinkMode("source", { sourceId: null, dirPath: null }) === "off"
      );
    })(),
  );

  check(
    "命中判据：`dir` 档要求**源相同且程序根落在当前目录之下**（含「就是当前目录本身」）",
    (() => {
      const ctx = { sourceId: "s1", dirPath: "demo" };
      const hit = (row, mode) => link.matchesProgramLink(row, mode, ctx);
      return (
        // 程序根就是当前目录：必须命中（用户在源树上点着的正是它）。
        hit({ source_id: "s1", dir_relative_path: "demo" }, "dir") === true &&
        // 在其之下：命中。
        hit({ source_id: "s1", dir_relative_path: "demo/犬公主" }, "dir") === true &&
        // 同级但前缀是 `demo` 的前缀串：**不得**命中（这正是裸 startsWith 会错的地方）。
        hit({ source_id: "s1", dir_relative_path: "demo2/别的" }, "dir") === false &&
        // 别的源里同名目录：不得命中（相对路径只在源内唯一）。
        hit({ source_id: "s2", dir_relative_path: "demo/犬公主" }, "dir") === false &&
        // `source` 档只看源，与目录无关。
        hit({ source_id: "s1", dir_relative_path: "SLG/x" }, "source") === true &&
        // `off` 档恒不命中。
        hit({ source_id: "s1", dir_relative_path: "demo" }, "off") === false
      );
    })(),
  );

  check(
    "置顶切分：命中项在前、其余在后，**各自保持传入顺序**（只分组、不重排——不覆盖用户的排序键）",
    (() => {
      const rows = [
        { id: "a", source_id: "s1", dir_relative_path: "SLG/x" },
        { id: "b", source_id: "s1", dir_relative_path: "demo/犬公主" },
        { id: "c", source_id: "s1", dir_relative_path: "ACT/y" },
        { id: "d", source_id: "s1", dir_relative_path: "demo" },
      ];
      const out = link.partitionByLink(rows, "dir", { sourceId: "s1", dirPath: "demo" });
      return (
        // 置顶段：b、d 在传入顺序里的相对次序保持（b 在 d 前），**不**按名字重排。
        eqList(out.pinned.map((r) => r.id), ["b", "d"]) &&
        eqList(out.rest.map((r) => r.id), ["a", "c"]) &&
        out.headingKey === "program.preview.section.dir"
      );
    })(),
  );
  check(
    "**空分组不配标题**：没有命中项时 `headingKey` 为 `null`（否则是一条标题下面是空的）",
    (() => {
      const rows = [{ id: "a", source_id: "s1", dir_relative_path: "SLG/x" }];
      const out = link.partitionByLink(rows, "dir", { sourceId: "s1", dirPath: "demo" });
      const off = link.partitionByLink(rows, "off", { sourceId: "s1", dirPath: "demo" });
      return (
        out.pinned.length === 0 &&
        out.headingKey === null &&
        // 不跟随时整表都进 `rest`（一个都不置顶）。
        off.pinned.length === 0 &&
        off.rest.length === 1 &&
        off.headingKey === null
      );
    })(),
  );

  // ============================== 6. 选中集与**显示顺序**（变异实测点 ②） ==============================

  check(
    "单选：无修饰键清空其余（与媒体预览 / 图书预览同一口径）",
    (() => {
      const next = selection.selectProgramIds(
        new Set(["x", "y"]),
        "p1",
        ["p1", "p2"],
        "y",
        { shift: false, ctrl: false },
      );
      return next.size === 1 && next.has("p1");
    })(),
  );
  check(
    "Ctrl 切换单项：新增与移除都对，且**不动**其余项",
    (() => {
      const added = selection.selectProgramIds(
        new Set(["p1"]),
        "p2",
        ["p1", "p2"],
        "p1",
        { shift: false, ctrl: true },
      );
      const removed = selection.selectProgramIds(
        new Set(["p1", "p2"]),
        "p1",
        ["p1", "p2"],
        "p1",
        { shift: false, ctrl: true },
      );
      return (
        added.size === 2 &&
        added.has("p1") &&
        added.has("p2") &&
        removed.size === 1 &&
        removed.has("p2")
      );
    })(),
  );

  // **变异实测点 ②**：把 `selectProgramIds` 里的 `order` 换成 `program.list` 的原始顺序
  // （或 `sortPrograms` 的未置顶顺序）⇒ 下面这条立刻红：屏幕上 `p1..p4` 之间的一段
  // 在原始顺序里可能是 `p1, p9, p3, p4`，于是 `p9` 被选中、`p2` 漏掉。
  check(
    "Shift 范围**按当前显示顺序**（不是 `program.list` 的原始序、也不是未置顶的排序序）",
    (() => {
      // 显示顺序：置顶之后的 `["d","b","a","c"]`。
      const order = ["d", "b", "a", "c"];
      // 原始序里同名条目在别处——若实现用原始序，范围就会跨到别处。
      const raw = ["a", "c", "b", "d", "z"];
      const next = selection.selectProgramIds(new Set(), "c", order, "d", {
        shift: true,
        ctrl: false,
      });
      const wrong = selection.rangeIds(raw, "d", "c");
      return (
        // 正确：按 order 取出 d,b,a,c 四段。
        eqList([...next], ["d", "b", "a", "c"]) &&
        // 反向：原始序给出的结果是**不同**的（证明这条断言真的在分辨顺序）。
        !eqList(wrong, ["d", "b", "a", "c"])
      );
    })(),
  );
  check(
    "Shift 反向（从下往上点）取的是**同一段**（方向不影响范围）",
    (() => {
      const order = ["a", "b", "c", "d"];
      const down = [...selection.rangeIds(order, "a", "c")];
      const up = [...selection.rangeIds(order, "c", "a")];
      return eqList(down, ["a", "b", "c"]) && eqList(up, ["a", "b", "c"]);
    })(),
  );
  check(
    "Shift 但锚点**不可用**（被筛选 / 跟随源换序 / 已取消登记）⇒ 退化**单选**，不猜范围、不整表全选",
    (() => {
      const order = ["a", "b"];
      const gone = selection.selectProgramIds(new Set(["a"]), "b", order, "zzz", {
        shift: true,
        ctrl: false,
      });
      const self = selection.selectProgramIds(new Set(["a"]), "b", order, "b", {
        shift: true,
        ctrl: false,
      });
      return gone.size === 1 && gone.has("b") && self.size === 1 && self.has("b");
    })(),
  );
  check(
    "锚点：无修饰与 `Ctrl` 移到被点项，`Shift` **保持不动**（否则第二次 Shift 范围越来越窄）",
    (() => {
      const plain = selection.selectionAnchorAfter("a", "c", { shift: false, ctrl: false });
      const ctrl = selection.selectionAnchorAfter("a", "c", { shift: false, ctrl: true });
      const shift = selection.selectionAnchorAfter("a", "c", { shift: true, ctrl: false });
      // 锚点本来就丢时，Shift 落在被点项上（下一次 Shift 才有起点）。
      const shiftNoAnchor = selection.selectionAnchorAfter(null, "c", {
        shift: true,
        ctrl: false,
      });
      return plain === "c" && ctrl === "c" && shift === "a" && shiftNoAnchor === "c";
    })(),
  );
  check(
    "方向键：左右/上下前后移动，`Home`/`End` 到首尾，**越界停在原地**（不环绕）",
    (() => {
      const order = ["a", "b", "c"];
      return (
        selection.stepProgramFocus(order, "b", "ArrowRight") === "c" &&
        selection.stepProgramFocus(order, "b", "ArrowLeft") === "a" &&
        selection.stepProgramFocus(order, "b", "ArrowDown") === "c" &&
        selection.stepProgramFocus(order, "b", "ArrowUp") === "a" &&
        // 到头就停（资源管理器口径）。
        selection.stepProgramFocus(order, "c", "ArrowRight") === "c" &&
        selection.stepProgramFocus(order, "a", "ArrowLeft") === "a" &&
        selection.stepProgramFocus(order, "b", "Home") === "a" &&
        selection.stepProgramFocus(order, "b", "End") === "c" &&
        // 空列表恒 `null`（不是抛错）。
        selection.stepProgramFocus([], "a", "ArrowRight") === null
      );
    })(),
  );

  // ============================== 7. 取值域扩展（`size` 排序键） ==============================

  check(
    "排序键声明候选 ↔ 实现的取值域逐项相等（name / lastLaunched / runTime / launchCount / **size**）",
    eqList(optionValues("programpreview", "sortKey"), [...view.PROGRAM_SORT_KEYS]),
    `声明=${optionValues("programpreview", "sortKey").join(",")} 实现=${[...view.PROGRAM_SORT_KEYS].join(",")}`,
  );
  check(
    "`size` 排序真的按字节数排（且同值按名称兜底——排序稳定、网格不抖）",
    (() => {
      const rows = [
        { file_id: "b", name: "Beta", last_launched_at: null, total_run_seconds: 0, launch_count: 0, size: 20 },
        { file_id: "a", name: "Alpha", last_launched_at: null, total_run_seconds: 0, launch_count: 0, size: 60 },
        { file_id: "c", name: "Gamma", last_launched_at: null, total_run_seconds: 0, launch_count: 0, size: 20 },
      ];
      const asc = view.sortPrograms(rows, "size", "asc");
      const desc = view.sortPrograms(rows, "size", "desc");
      return (
        // 升序：20(同值按名 Beta < Gamma) → 20 → 60。
        eqList(asc.map((r) => r.file_id), ["b", "c", "a"]) &&
        eqList(desc.map((r) => r.file_id), ["a", "b", "c"])
      );
    })(),
  );
  check(
    "`ProgramItem` 带 `size` 字段（排序键必须**有数据来源**，否则那个键只能排出「全都相等」）",
    (() => {
      const dtoSrc = readFileSync(join(ROOT, "crates/hp-dto/src/program.rs"), "utf8");
      const tsSrc = readFileSync(join(ROOT, "packages/shared-types/src/ProgramItem.ts"), "utf8");
      const regSrc = readFileSync(
        join(ROOT, "apps/desktop/src-tauri/src/commands/program/register.rs"),
        "utf8",
      );
      return (
        /pub size: i64/.test(dtoSrc) &&
        /size: number,/.test(tsSrc) &&
        // 来源必须是 `files.size`（`row.size`），不是某个聚合计。
        /size: row\.size,/.test(regSrc)
      );
    })(),
    "把 size 接到聚合值上不会报错，只会让排序与磁盘无关",
  );

  // ============================== 8. 样式 2（programprofile） ==============================

  check(
    "样式取值域从一项扩到两项（poster / list），声明 ↔ 实现逐项相等",
    eqList(optionValues("programprofile", "style"), [...style.PROGRAM_STYLES]) &&
      eqList([...style.PROGRAM_STYLES], ["poster", "list"]),
    `声明=${optionValues("programprofile", "style").join(",")} 实现=${[...style.PROGRAM_STYLES].join(",")}`,
  );
  check(
    "缺省样式仍是 `poster`（样式 1 是用户点名要的那一套，缺省不该在没被要求时换观感）",
    style.DEFAULT_PROGRAM_STYLE === "poster" &&
      /default: "poster"/.test(
        readFileSync(join(ROOT, "packages/config/src/panels.ts"), "utf8"),
      ),
  );
  check(
    "样式 2 的**每一条取值都有消费点**：`data-style` + 一段 `[data-style=\"list\"]` 的 CSS（选了真变样）",
    // 面板根节点按设置分流（既有断言已在 program-profile.mjs 钉住 `data-style`）。
    // 这里钉住"新取值有它自己的样式段"——否则用户选到「列表式」而界面毫无变化，
    // 那正是 panel-standard 反复点名的"改了设置没反应"。
    /\.pf-panel\[data-style="list"\]\s*\.pf-hero\s*\{/.test(stylesCss) &&
      /\.pf-panel\[data-style="list"\]\s*\.pf-cover\s*\{/.test(stylesCss),
  );
  check(
    "样式 2 **共用同一棵 DOM**（只换排布、不换骨架）：海报式的核心选择器一条都没被削掉",
    // 宽面板并排（海报式）与窄面板竖排（容器查询）都还在——样式 2 不得把它们删掉。
    /\.pf-hero\s*\{[^}]*grid-template-columns:\s*180px minmax\(0, 1fr\)/.test(stylesCss) &&
      /@container \(max-width: 520px\)[\s\S]{0,400}\.pf-hero\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/.test(
        stylesCss,
      ),
  );
  check(
    "样式 2 的过渡态说明已按它自己写下的条件删除（`programStyle.ts` 不再声称「只有一项」）",
    !/只有\*\*一个\*\*候选|当前\*\*只有\s*`poster`\s*一项|待样式 2 定了/.test(styleSrc),
    "留着会变成「文档说一项、代码有两项」的腐坏",
  );

  // ============================== 9. i18n（新增键三语齐备） ==============================

  check(
    "D266 新增文案三语齐备（置顶分节标题 + 样式 2 + size 排序键）",
    (() => {
      const dicts = ["zh-CN.ts", "zh-TW.ts", "en.ts"].map((f) =>
        readFileSync(join(ROOT, `apps/desktop/src/app_ui/i18n/${f}`), "utf8"),
      );
      const needed = [
        "program.preview.section.dir",
        "program.preview.section.source",
        "program.settings.style.list",
        "program.settings.sortKey.size",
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

  // ============================== 10. 阶段边界（不越界） ==============================

  // 阶段 1 是**纯判据层**。面板接线（工具条下拉 / 磁贴置顶渲染 / 蓝图上报）
  // 属于阶段 2，后端新命令属于阶段 3/4。这条断言把"越界"变成红色而不是
  // "顺手做进去了但没人知道"。
  check(
    "阶段 1 **只碰判据层**：`programLink.ts` / `programSelection.ts` 不被任何面板 import 之外的东西引用",
    // 反过来说：这两个文件**不得** import 面板（否则判据与渲染又粘在一起了）。
    !/ProgramPreviewPanel|ProgramCell|ProgramIcon/.test(linkSrc) &&
      !/ProgramPreviewPanel|ProgramCell|ProgramIcon/.test(selectionSrc),
  );
  check(
    "封面 / exe 候选 / 设为封面三条命令**只有契约允许的来源**（D268 阶段 3 已接）",
    (() => {
      const apiSrc = readFileSync(
        join(ROOT, "apps/desktop/src/app_ui/shared/api/program.ts"),
        "utf8",
      );
      // 阶段 3 加的这三条：必须走 `invokeApi`（check:commands 的同一口径），
      // 且**前端不传路径**——`programSetCover` 只传文件名。
      return (
        /export function programCover\(/.test(apiSrc) &&
        /export function programSetCover\(/.test(apiSrc) &&
        /export function programExeCandidates\(/.test(apiSrc) &&
        /invokeApi<[^>]*>\("program_cover"/.test(apiSrc) &&
        /invokeApi<[^>]*>\("program_set_cover"/.test(apiSrc) &&
        /invokeApi<[^>]*>\("program_exe_candidates"/.test(apiSrc) &&
        // 安全边界：setCover 的签名里**没有** path / exe 这类参数。
        (() => {
          const fn = /export function programSetCover\(([\s\S]*?)\):/.exec(apiSrc);
          return fn !== null && /fileName/.test(fn[1]) && !/\bpath\b/.test(fn[1]);
        })()
      );
    })(),
    "命令面与契约文档 / 安全边界对不上",
  );
  check(
    "程序预览的**设置项**未在阶段 1 抢先声明（「跟随源」下拉属于阶段 2，声明了却没人消费 = 改了没反应）",
    config.panelSpec("programpreview")?.settings?.every((s) => s.key !== "follow") === true,
  );
}
