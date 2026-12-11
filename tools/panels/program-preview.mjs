/**
 * 面板门禁分节 · **程序预览**（`programpreview`，D262 / 2026-12-08）。
 *
 * 断言按三层分：
 *
 * 1. **能 import 的纯函数**（`programView.ts`）按**行为**断言——取值域、夹紧、排序、
 *    列数。这层是最容易漂移的部分（"排了个序但顺序不稳定"这类问题只能靠跑它发现）。
 * 2. **互相对账**：面板设置声明的候选 ↔ 面板实现的取值域**逐项相等**（声明能选、
 *    面板认不出 = "改了设置没反应"）。
 * 3. **源码锚点**：三条**不许越**的边界（禁删除 / 禁重命名 / 启动只传 fileId）与
 *    前端封装口径（一律经 `invokeApi`）。
 *
 * 用法：`pnpm check:panels`（由 `tools/check-panels.mjs` 按顺序调用）。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { existsSync } from "node:fs";
import { check, eqList, stripComments } from "./harness.mjs";
import { ROOT, config, optionValues } from "./shared.mjs";

/** 本面板的 id（与 `BUILTIN_PANEL_IDS` 一致）。 */
const PANEL_ID = "programpreview";

const viewSrc = readFileSync(
  join(ROOT, "apps/desktop/src/app_ui/panels/programpreview/programView.ts"),
  "utf8",
);
const panelSrc = stripComments(
  readFileSync(
    join(ROOT, "apps/desktop/src/app_ui/panels/programpreview/ProgramPreviewPanel.tsx"),
    "utf8",
  ),
);
const sessionSrc = stripComments(
  readFileSync(
    join(ROOT, "apps/desktop/src/app_ui/panels/programpreview/programSession.ts"),
    "utf8",
  ),
);
const iconSrc = stripComments(
  readFileSync(
    join(ROOT, "apps/desktop/src/app_ui/panels/programpreview/ProgramIcon.tsx"),
    "utf8",
  ),
);
const cellSrc = stripComments(
  readFileSync(
    join(ROOT, "apps/desktop/src/app_ui/panels/programpreview/ProgramCell.tsx"),
    "utf8",
  ),
);
/**
 * 候选抽屉（D266 阶段 2 / P7 从主面板拆出）。
 *
 * 探测状态（`useCandidateProbe`）与抽屉渲染（`ProgramCandidateDrawer`）都在这里，
 * 因此"按范围探测 / 进度 / 取消 / 不留转圈"那几条断言读它。
 */
const candidatesSrc = stripComments(
  readFileSync(
    join(ROOT, "apps/desktop/src/app_ui/panels/programpreview/programCandidates.tsx"),
    "utf8",
  ),
);
/** 工具条（D266 阶段 2 / P6 从主面板拆出）：跟随源 / 只显示 / 排序 / 视图下拉。 */
const toolbarSrc = stripComments(
  readFileSync(
    join(ROOT, "apps/desktop/src/app_ui/panels/programpreview/programToolbar.tsx"),
    "utf8",
  ),
);
const dragSrc = readFileSync(
  join(ROOT, "apps/desktop/src/app_ui/panels/programpreview/programDrag.ts"),
  "utf8",
);
const apiSrc = readFileSync(join(ROOT, "apps/desktop/src/app_ui/shared/api/program.ts"), "utf8");

/**
 * 共享样式表：抽屉的定位上下文不在 tsx 里，而在 `.pp-panel` 的 CSS 上
 * （`position: relative` 缺了它，脚注会被顶出窗口）。
 */
const stylesSrc = readFileSync(join(ROOT, "apps/desktop/src/app_ui/shared/styles.css"), "utf8");

/** 纯逻辑模块（门禁直接 import —— 这是"按行为断言"的前提）。 */
const view = await import(
  pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/programpreview/programView.ts")).href
);
/** 拖拽载荷的纯逻辑模块（同上：零依赖，门禁可直接 import）。 */
const drag = await import(
  pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/programpreview/programDrag.ts")).href
);
/** 相册的包含关系判据（前端那份"第二副本"，用于与后端对账）。 */
const albumTree = await import(
  pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/album/tree.ts")).href
);

export default async function run() {
  // ============================== 1. 纯逻辑（按行为断言） ==============================

  check(
    "程序预览的纯逻辑模块零依赖（不 import React / Tauri，门禁可直接 import）",
    !/from "react"/.test(viewSrc) && !/@tauri-apps/.test(viewSrc) && typeof view.sortPrograms === "function",
  );

  check(
    "拖拽载荷的纯逻辑模块零依赖（不 import React / Tauri，门禁可直接 import）",
    !/from "react"/.test(dragSrc) && !/@tauri-apps/.test(dragSrc) && typeof drag.buildProgramDragPayload === "function",
  );

  // 面板设置声明的候选 ↔ 面板实现的取值域：**逐项相等**（声明能选、面板认不出 =
  // "改了设置没反应"，这类漂移只能靠对账发现）。
  check(
    "视图模式：声明候选 ↔ 实现的取值域逐项相等（tile / adaptive）",
    eqList(optionValues(PANEL_ID, "view"), [...view.PROGRAM_VIEW_MODES]),
    `声明=${optionValues(PANEL_ID, "view").join(",")} 实现=${[...view.PROGRAM_VIEW_MODES].join(",")}`,
  );
  check(
    "排序键：声明候选 ↔ 实现的取值域逐项相等（name / lastLaunched / runTime / launchCount）",
    eqList(optionValues(PANEL_ID, "sortKey"), [...view.PROGRAM_SORT_KEYS]),
  );
  check(
    "排序方向：声明候选 ↔ 实现的取值域逐项相等（asc / desc）",
    eqList(optionValues(PANEL_ID, "sortDir"), [...view.PROGRAM_SORT_DIRS]),
  );
  check(
    "图标尺寸：声明的 numberInput 缺省落在实现夹紧范围内（且没有 min/max——范围由面板夹紧）",
    (() => {
      const decl = config
        .panelSpec(PANEL_ID)
        ?.settings?.find((s) => s.key === "iconSize");
      return (
        decl?.kind === "numberInput" &&
        typeof decl.default === "number" &&
        decl.default >= view.ICON_SIZE_MIN &&
        decl.default <= view.ICON_SIZE_MAX
      );
    })(),
  );

  // 夹紧：0 / 负数 / NaN 一律**回落缺省**，不是夹到 MIN。
  // 一个"没设过"的值不该被悄悄解释成"最小的那个"（那是把"未知"渲染成"确定的小图标"）。
  check(
    "图标尺寸夹紧：0 / 负数 / NaN 回落缺省，越界值夹进 [MIN, MAX]（不是硬夹）",
    view.clampIconSize(0) === view.ICON_SIZE_FALLBACK &&
      view.clampIconSize(-50) === view.ICON_SIZE_FALLBACK &&
      view.clampIconSize(Number.NaN) === view.ICON_SIZE_FALLBACK &&
      view.clampIconSize(1) === view.ICON_SIZE_MIN &&
      view.clampIconSize(100000) === view.ICON_SIZE_MAX &&
      view.clampIconSize(120) === 120,
  );

  // 归一化：非法值回落缺省（失败方向 = 画得出来，不是空白面板）。
  check(
    "视图 / 排序的归一化：非法取值回落缺省（不是抛错、不是空白）",
    view.normalizeProgramView("bogus") === view.DEFAULT_PROGRAM_VIEW &&
      view.normalizeProgramView(undefined) === view.DEFAULT_PROGRAM_VIEW &&
      view.normalizeSortKey("bogus") === view.DEFAULT_PROGRAM_SORT_KEY &&
      view.normalizeSortDir("sideways") === "asc" &&
      view.normalizeSortDir("desc") === "desc",
  );

  // 排序：**稳定** + `null` 恒在末尾 + 同值按 name 兜底。
  const rows = [
    { file_id: "b", name: "Beta", last_launched_at: "2026-12-01T00:00:00Z", total_run_seconds: 100, launch_count: 2 },
    { file_id: "a", name: "Alpha", last_launched_at: null, total_run_seconds: 500, launch_count: 1 },
    { file_id: "c", name: "Gamma", last_launched_at: "2026-12-02T00:00:00Z", total_run_seconds: 0, launch_count: 0 },
    // 与 `b` 同名同值：靠 `file_id` 兜底，保证排序**稳定**（不抖）。
    { file_id: "a2", name: "Alpha", last_launched_at: null, total_run_seconds: 500, launch_count: 1 },
  ];
  check(
    "排序：升序按名称（zh 排序）且同值时按 file_id 兜底——排序**稳定**，网格不会每次刷新抖动",
    (() => {
      const asc = view.sortPrograms(rows, "name", "asc").map((r) => r.file_id);
      const asc2 = view.sortPrograms([...rows].reverse(), "name", "asc").map((r) => r.file_id);
      return eqList(asc, ["a", "a2", "b", "c"]) && eqList(asc, asc2);
    })(),
  );
  check(
    "排序：`lastLaunchedAt` 为 null（从未启动）**恒排在末尾**，不参与方向翻转",
    (() => {
      const asc = view.sortPrograms(rows, "lastLaunched", "asc").map((r) => r.file_id);
      const desc = view.sortPrograms(rows, "lastLaunched", "desc").map((r) => r.file_id);
      // 两个从未启动的恒在最后两位（顺序按 name/file_id 兜底）。
      return (
        asc.slice(-2).join(",") === "a,a2" &&
        desc.slice(-2).join(",") === "a,a2" &&
        asc[0] === "b" &&
        desc[0] === "c"
      );
    })(),
  );
  check(
    "排序：时长 / 启动次数的方向真的反过来了（不是只有名称那条生效）",
    (() => {
      const byTimeAsc = view.sortPrograms(rows, "runTime", "asc").map((r) => r.total_run_seconds);
      const byTimeDesc = view.sortPrograms(rows, "runTime", "desc").map((r) => r.total_run_seconds);
      return byTimeAsc[0] === 0 && byTimeDesc[0] === 500;
    })(),
  );

  // 列数：至少 1 列、不超容器、图标变大则列数不增。
  check(
    "自适应列数：恒 ≥ 1 列、随图标变大致单调不增、容器为 0 时仍给 1 列",
    view.programColumnCount(0, 128) === 1 &&
      view.programColumnCount(300, 128) >= 1 &&
      view.programColumnCount(3000, 64) >= view.programColumnCount(3000, 256),
  );

  // 缺值 / 时长文案：`—` 而不是空串；`≈` 只在估值时出现。
  check(
    "缺值一律 `—`（不是空串：空串会让「没填」与「面板坏了」外观一致）",
    view.orPlaceholder(null) === "—" &&
      view.orPlaceholder("   ") === "—" &&
      view.orPlaceholder("1.03") === "1.03",
  );
  check(
    "时长文案：未结算（null）渲染 `—` 而**不是** `0 秒`；估值时前缀 `≈`",
    view.formatRunDuration(null) === "—" &&
      view.formatRunDuration(undefined) === "—" &&
      view.formatRunDuration(0) === "0 秒" &&
      view.formatRunDuration(90) === "1 分钟" &&
      view.formatRunDuration(12600) === "3.5 小时" &&
      view.formatRunDuration(12600, true) === "≈3.5 小时",
  );
  check(
    "统计三段互不连坐：启动了 3 次但一次都没跑完时，次数照显示、时长是估算值（不是整行消失）",
    (() => {
      const parts = view.runStatsParts({
        launchCount: 3,
        totalRunSeconds: 0,
        estimatedRunSeconds: 0,
        lastLaunchedAt: null,
      });
      return parts.launches === "3" && parts.duration === "0 秒" && parts.last === "—";
    })(),
  );

  // 候选与登记的视图模型。
  check(
    "候选勾选：只把**勾了的**交给登记（未勾的一律不登记）",
    (() => {
      const candidates = [
        { dirRelativePath: "a" },
        { dirRelativePath: "b" },
      ];
      const picked = view.selectedCandidates(candidates, { a: true });
      return picked.length === 1 && picked[0].dirRelativePath === "a";
    })(),
  );
  check(
    "候选证据：无引擎指纹但有 exe 时回落到「N 个可执行文件」，**不显示空白**",
    view.evidenceSummary([], 3) === "3 个可执行文件" &&
      view.evidenceSummary([], 0) === "—" &&
      view.evidenceSummary(["UnityPlayer.dll"], 0) === "UnityPlayer.dll",
  );
  check(
    "主 exe 建议值取候选第一项（后端已按「像启动器 + 体积」排过序）；空候选返回 undefined（不猜）",
    view.suggestedExe([{ path: "Game.exe" }, { path: "zz.exe" }]) === "Game.exe" &&
      view.suggestedExe([]) === undefined,
  );
  check(
    "目录末段：取路径最后一段并去空白；空串回落 `—`",
    view.dirTail("SLG/多娜多娜") === "多娜多娜" &&
      view.dirTail("a/b/c/") === "c" &&
      view.dirTail("") === "—",
  );

  // ============================== 2. 文件布局（出生即拆分） ==============================

  check(
    "程序预览按职责拆分（主面板 / 纯逻辑 / 取数 / 会话 / 单元格 / 图标 / 视图类型各一个文件）",
    [
      "ProgramPreviewPanel.tsx",
      "programView.ts",
      "programDrag.ts",
      "programData.ts",
      "programSession.ts",
      "ProgramCell.tsx",
      "ProgramIcon.tsx",
      "programTypes.ts",
    ].every((name) =>
      readFileExists(join(ROOT, "apps/desktop/src/app_ui/panels/programpreview", name)),
    ),
  );
  check(
    "游标翻页复用 `mediaPreviewPaging.drainPages`（不另写一套翻页循环）",
    /drainPages/.test(
      readFileSync(
        join(ROOT, "apps/desktop/src/app_ui/panels/programpreview/programData.ts"),
        "utf8",
      ),
    ),
  );

  // ============================== 2.5 拖拽载荷（Stage 5） ==============================
  //
  // 立论：程序行在方案 C 下**就是一个 `files` 行**（`media_type = 'program'`），
  // 它的 `file_id` 与媒体行的 `id` 同一种东西。因此程序磁贴**必须**产出与媒体磁贴
  // **同一份**载荷（`application/x-hp-files` + `JSON.stringify(string[])`）——
  // tag 表（`TagTablePanel`）与相册（`AlbumPanel`）已经会说这套协议，落点两侧
  // **零改动**即可工作。自造第二套 MIME 只会让落点认不出来。
  //
  // 这组断言钉住四个落点：① 载荷 MIME 与媒体预览**逐字相同**；② 载荷是"文件 id 数组"
  // （落点用 `JSON.parse` + 过滤非字符串来读）；③ 多选拖拽带**整个选中集**、未选中时
  // 只带被拖的那一个（媒体预览同一口径）；④ 恒不产生空载荷。

  check(
    "程序预览的拖拽载荷 MIME 与媒体预览**逐字相同**（`application/x-hp-files`：tag 表与相册已经会说这套协议）",
    drag.PROGRAM_DRAG_MIME === "application/x-hp-files" &&
      // 媒体预览那一侧的字面量（`mediaPreviewSelection.ts`）——两处必须一致。
      /dataTransfer\.setData\("application\/x-hp-files", JSON\.stringify\(payload\)\)/.test(
        readFileSync(
          join(ROOT, "apps/desktop/src/app_ui/panels/mediaPreviewSelection.ts"),
          "utf8",
        ),
      ),
    "自造第二套 MIME ⇒ tag 表 / 相册的落点认不出来，拖拽静默失效",
  );

  check(
    "程序磁贴**真的可拖**且写的是 `application/x-hp-files` 载荷（不是自造 MIME）",
    /\bdraggable\b/.test(cellSrc) &&
      /onDragStart=\{\(e\) => onDragStart\(fileId, e\)\}/.test(cellSrc) &&
      /dataTransfer\.setData\(PROGRAM_DRAG_MIME, payload\)/.test(panelSrc) &&
      /dataTransfer\.effectAllowed = "copy"/.test(panelSrc) &&
      // 载荷取自**纯逻辑**模块（判据要能被门禁直接 import 断言）。
      /buildProgramDragPayload\(/.test(panelSrc),
    "磁贴必须 draggable，且载荷必须经 `programDrag.ts` 的纯函数产出",
  );

  check(
    "拖拽载荷是**文件 id 数组**（`JSON.stringify(string[])`）：落点用 `JSON.parse` + 过滤非字符串来读",
    (() => {
      const parsed = JSON.parse(drag.buildProgramDragPayload("p1", new Set(["p1"])));
      return (
        Array.isArray(parsed) &&
        parsed.length === 1 &&
        parsed[0] === "p1" &&
        typeof parsed[0] === "string"
      );
    })(),
    "载荷形状变了 ⇒ 落点的 `JSON.parse` 解析不出来，拖拽静默失效",
  );

  check(
    "多选拖拽带**整个选中集**；拖拽项未选中时只带它自己（与媒体预览 `dragStart` 同一口径）",
    (() => {
      const one = drag.buildProgramDragIds("p1", new Set());
      const many = drag.buildProgramDragIds("p1", new Set(["p1", "p2", "p3"]));
      const other = drag.buildProgramDragIds("p9", new Set(["p1", "p2"]));
      return (
        one.length === 1 &&
        one[0] === "p1" &&
        many.length === 3 &&
        many.includes("p1") &&
        many.includes("p2") &&
        many.includes("p3") &&
        // 被拖的不在选中集里 ⇒ 只带它自己（不把别的捎上）。
        other.length === 1 &&
        other[0] === "p9"
      );
    })(),
  );

  check(
    "拖拽载荷**恒不为空**（空载荷会被落点当成『什么都没拖』，用户以为拖坏了）",
    (() => {
      const empty = drag.buildProgramDragIds("", new Set());
      const emptySelection = drag.buildProgramDragIds("p1", new Set());
      return (
        empty.length >= 1 &&
        emptySelection.length === 1 &&
        emptySelection[0] === "p1" &&
        // 载荷字符串恒是**非空**的可解析数组。
        JSON.parse(drag.buildProgramDragPayload("p1", new Set())).length === 1
      );
    })(),
  );

  // ---- 相册包含关系与后端对齐（D262：`program` 档的收集合）----
  //
  // 后端 `AlbumMediaType::contains`（`crates/hp-core/src/album.rs`）是**唯一真值**：
  // `unlimited` 收全部（含程序）；`multimedia` **只**收 image / video / audio
  // （**不收**程序，D262 裁决）；`program` 只收程序。
  //
  // 前端 `album/tree.ts` 的 `containsMedia` 是为拖拽命中提示写的**第二副本**——它与后端
  // 不一致就会出现"拖进去显示绿色可放、松手后被移出"。因此这里按**行为**断言两者一致。
  check(
    "相册包含判据与后端一致：`unlimited` 收程序、`program` 收程序、`multimedia` **不收**程序（D262）",
    albumTree.containsMedia("unlimited", "program") === true &&
      albumTree.containsMedia("program", "program") === true &&
      albumTree.containsMedia("multimedia", "program") === false &&
      // `multimedia` 仍收那三个媒体档（不能因为 D262 把收窄过头）。
      albumTree.containsMedia("multimedia", "image") === true &&
      albumTree.containsMedia("multimedia", "video") === true &&
      albumTree.containsMedia("multimedia", "audio") === true &&
      // 后端那一侧逐条同口径（`AlbumMediaType::contains` 的 match 臂）。
      /AlbumMediaType::Unlimited\s*=>\s*true/.test(
        readFileSync(join(ROOT, "crates/hp-core/src/album.rs"), "utf8"),
      ) &&
      /AlbumMediaType::Multimedia\s*=>\s*!file_type\.is_book\(\)\s*&&\s*!file_type\.is_program\(\)/.test(
        readFileSync(join(ROOT, "crates/hp-core/src/album.rs"), "utf8"),
      ) &&
      /AlbumMediaType::Program\s*=>\s*file_type\.is_program\(\)/.test(
        readFileSync(join(ROOT, "crates/hp-core/src/album.rs"), "utf8"),
      ),
    "前端 `containsMedia` 与后端 `AlbumMediaType::contains` 漂移 ⇒ 提示说能放、后端却拒绝",
  );

  check(
    "**逐档**对账：程序行落到每一档相册属性上，前端提示与后端判定**完全一致**（含程序这一档）",
    (() => {
      // 后端 `AlbumMediaType::contains(MediaType::Program)` 的逐档真值表
      // （`crates/hp-core/src/album.rs` 的 match 臂，逐条抄下来）：
      //   unlimited  → true（无限制：什么都能放，含程序）
      //   multimedia → false（媒体 = 图像/视频/音频，D262 起不收程序）
      //   program    → true（程序档只收程序）
      //   image / video / audio / document → false（各收各的）
      const backend = {
        unlimited: true,
        multimedia: false,
        program: true,
        image: false,
        video: false,
        audio: false,
        document: false,
      };
      return Object.entries(backend).every(
        ([outer, expected]) =>
          albumTree.containsMedia(outer, "program") === expected,
      );
    })(),
    "任一档漂移 ⇒ 用户看到『可以放』，松手后后端却把成员移出",
  );

  check(
    "落点两侧**仍说同一套协议**（tag 表与相册读的都是 `application/x-hp-files`）——本轮**零改动**落点",
    (() => {
      const tagSrc = readFileSync(
        join(ROOT, "apps/desktop/src/app_ui/panels/TagTablePanel.tsx"),
        "utf8",
      );
      const albumSrc = readFileSync(
        join(ROOT, "apps/desktop/src/app_ui/panels/AlbumPanel.tsx"),
        "utf8",
      );
      return (
        /const FILES_MIME = "application\/x-hp-files"/.test(tagSrc) &&
        /getData\("application\/x-hp-files"\)/.test(albumSrc) &&
        // 两边的落点最终都落到既有命令上（不新增命令、不自造协议）。
        /api\.tagAdd\(\{ repoId: app\.repoId, fileIds, tagName: target\.name \}\)/.test(tagSrc) &&
        /api\.albumAddMember\(\{ repoId: app\.repoId, albumId, fileIds \}\)/.test(albumSrc)
      );
    })(),
    "落点改了协议 ⇒ 程序磁贴的载荷落进去没人认",
  );

  check(
    "程序磁贴的拖拽**不破坏**点击选中与键盘（Enter 打开 / 空格选中仍在）",
    /onKeyDown=\{\(e\) => \{/.test(cellSrc) &&
      /e\.key === "Enter"/.test(cellSrc) &&
      /e\.key === " "/.test(cellSrc) &&
      /onClick=\{\(e\) => onSelect\(/.test(cellSrc) &&
      // 拖拽不得吃掉点击：磁贴的点击处理与拖拽处理是**两个**独立回调。
      /onDragStart=\{\(e\) => onDragStart\(fileId, e\)\}/.test(cellSrc),
  );

  // ============================== 3. 三条不许越的边界 ==============================

  check(
    "**禁止删除与重命名**（裁决 8）：面板与 API 里都不出现 trash / rename 的调用",
    !/fileTrash/.test(panelSrc) &&
      !/fileRename/.test(panelSrc) &&
      !/programTrash|programRename/.test(apiSrc) &&
      !/trash|rename/i.test(stripComments(apiSrc).replace(/\/\*[\s\S]*?\*\//g, "")),
  );
  check(
    "**用「在资源管理器中打开」代替**（裁决 8）：菜单调 `programReveal`，入参只有 repoId + fileId",
    (() => {
      // 封装层：签名与调用都只有 `(repoId, fileId)`，没有路径参数。
      const fn = /export function programReveal\(([^)]*)\)/.exec(apiSrc);
      const call = /programReveal\(([^)]*)\)/.exec(panelSrc);
      return (
        fn !== null &&
        /repoId/.test(fn[1]) &&
        /fileId/.test(fn[1]) &&
        !/path|exe/i.test(fn[1]) &&
        call !== null &&
        /revealInExplorer/.test(panelSrc)
      );
    })(),
    "reveal 不得接受任意路径（否则就成了「打开任意本地路径」的通道）",
  );
  check(
    "**启动只传 fileId + launchIndex**：面板里没有把路径传给 `programLaunch` 的写法（路径由后端从库取）",
    (() => {
      // 面板侧只允许出现 `programLaunch({ repoId, fileId, launchIndex })` 这一种形状。
      const calls = [...panelSrc.matchAll(/programLaunch\(\{[^}]*\}\)/g)].map((m) => m[0]);
      return calls.every(
        (call) => !/exe|path/i.test(call) && /fileId/.test(call) && /repoId/.test(call),
      );
    })(),
    "面板不得把 exe 路径传给启动命令（安全边界 1）",
  );

  // ============================== 4. 取数与封装口径 ==============================

  check(
    "九条命令的前端封装齐备且一律经 `invokeApi`（check:commands 的同一口径）",
    [
      "programCandidates",
      "programRegister",
      "programUnregister",
      "programList",
      "programGet",
      "programUpdate",
      "programIcon",
      "programLaunch",
      "programRunStats",
    ].every((fn) => new RegExp(`export function ${fn}\\(`).test(apiSrc)) &&
      (apiSrc.match(/invokeApi</g) ?? []).length >= 9,
  );
  check(
    "路径 → URL 只在 `shared/assetUrl.ts` 一处转换（面板内不得直接 `convertFileSrc`）",
    !/convertFileSrc/.test(iconSrc) && /assetUrl\(/.test(iconSrc),
  );

  // ============================== 5. 图标的三个档位 ==============================

  check(
    "图标三档回落：① 嵌入图标 → ② 目录图片 → ③ **文字封面**，且加载期不空白（先画文字封面）",
    // ① / ② 在后端（`icon.rs`），③ 在前端：`ProgramIcon` 里文字封面与真图**同时存在**、
    // 用可见性切换；`path === null` 或 `onError` 时立刻看见文字封面。
    /TextCover/.test(iconSrc) &&
      /onError/.test(iconSrc) &&
      /textCoverHue/.test(iconSrc) &&
      !/灰块|placeholder-block/.test(iconSrc),
  );
  check(
    "文字封面的色相由名字派生的 **FNV-1a** 决定（同名恒同色，刷新不换色）",
    // `textCoverHue` 住在 `ProgramIcon.tsx`（它只在渲染文字封面时用），因此这里按源码
    // 锚点断言算法本身，而不是 import 一个 .tsx（Node 的 TS 剥离不处理 JSX）。
    /Math\.imul\(hash, 0x01000193\)/.test(iconSrc) &&
      /export function textCoverHue\(/.test(iconSrc) &&
      /return hash % 360/.test(iconSrc),
  );

  // ============================== 6. 面板设置的四条触发源 ==============================

  check(
    "面板设置热加载走 `shared/panelActivity.ts` 的唯一订阅口（不自己接 dockview 事件）",
    /usePanelActivity\(/.test(sessionSrc) && !/onDidActiveChange|onDidVisibilityChange/.test(sessionSrc),
  );
  check(
    "「全部设置」改动时**放弃**本会话覆盖（「改了设置没反应」的另一半）",
    /subscribeSettingChanged\(/.test(sessionSrc) && /sessionView = null/.test(sessionSrc),
  );

  // ============================== 7. i18n 三语齐备 ==============================

  check(
    "面板标题与全部文案三语齐备（`panel.programpreview` 与 `program.*`）",
    (() => {
      const dicts = ["zh-CN.ts", "zh-TW.ts", "en.ts"].map((f) =>
        readFileSync(join(ROOT, `apps/desktop/src/app_ui/i18n/${f}`), "utf8"),
      );
      const needed = [
        "panel.programpreview",
        "program.preview.add",
        "program.preview.candidates",
        "program.preview.registerSelected",
        "program.menu.openDetail",
        "program.menu.revealInExplorer",
        "program.menu.refreshIcon",
        "program.menu.unregister",
        "program.settings.view",
        "program.settings.iconSize",
        "program.settings.showName",
        "program.settings.sortKey",
        "program.settings.sortDir",
        "program.settings.sortKey.name",
        "program.settings.sortKey.lastLaunched",
        "program.settings.sortKey.runTime",
        "program.settings.sortKey.launchCount",
        "program.settings.sortDir.asc",
        "program.settings.sortDir.desc",
        "program.settings.view.tile",
        "program.settings.view.adaptive",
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

  // ============================== 8. 候选探测：按范围 / 异步 / 可取消 ==============================
  //
  // 这一节钉住 D262 阶段 3 的三件事：
  //
  // ① **范围**：打开抽屉**不扫整库**（旧实现每次都全仓库全深度 → 大库上界面冻住）；
  // ② **异步**：后端在后台线程走文件系统，进度与取消走事件族；
  // ③ **可取消 + 不留转圈**：失败 / 取消都要在抽屉里落地成一句话。
  //
  // 另外钉住 **`rootKind` 的显示**（规划 §4.3 的核心开放点）：程序根在哪一层是
  // **用户有权看到并改判**的，界面必须说得出"为什么是这一层"。

  // ---- ① 范围：档位取值域与降级口径（按**行为**断言）----
  check(
    "候选探测的档位取值域是「当前目录 / 当前源 / 整个仓库」三档",
    eqList([...view.CANDIDATE_SCOPES], ["dir", "source", "repo"]),
    `实际=${[...view.CANDIDATE_SCOPES].join(",")}`,
  );
  check(
    "默认档位是「当前目录」——**整库不是默认**（默认整库 = 旧实现那个卡死界面的成因）",
    view.DEFAULT_CANDIDATE_SCOPE === "dir",
    `实际=${view.DEFAULT_CANDIDATE_SCOPE}`,
  );
  check(
    "范围降级：**有范围时不许偷偷放宽**；缺什么退一档（目录→源→整库）",
    (() => {
      const ctx = { sourceId: "s1", dirPath: "SLG/多娜多娜" };
      // 目录档：源 + 目录都给出。
      const dir = view.candidateScopeArgs("dir", ctx);
      // 源档：只给源。
      const src = view.candidateScopeArgs("source", ctx);
      // 整库档：两个都不给。
      const repo = view.candidateScopeArgs("repo", ctx);
      // 没有目录 → 目录档退成源档。
      const noDir = view.candidateScopeArgs("dir", { sourceId: "s1", dirPath: null });
      // 连源都没有 → 退成整库。
      const noCtx = view.candidateScopeArgs("source", { sourceId: null, dirPath: null });
      return (
        dir.sourceId === "s1" &&
        dir.dirPrefix === "SLG/多娜多娜" &&
        src.sourceId === "s1" &&
        src.dirPrefix === null &&
        repo.sourceId === null &&
        repo.dirPrefix === null &&
        noDir.sourceId === "s1" &&
        noDir.dirPrefix === null &&
        noCtx.sourceId === null &&
        noCtx.dirPrefix === null
      );
    })(),
  );
  check(
    "不可用的档位**不出现**在下拉框里（没有目录就别给「当前目录」，没有源就别给「当前源」）",
    view.isCandidateScopeAvailable("dir", { sourceId: "s1", dirPath: null }) === false &&
      view.isCandidateScopeAvailable("dir", { sourceId: "s1", dirPath: "SLG" }) === true &&
      view.isCandidateScopeAvailable("source", { sourceId: null, dirPath: null }) === false &&
      view.isCandidateScopeAvailable("source", { sourceId: "s1", dirPath: null }) === true &&
      view.isCandidateScopeAvailable("repo", { sourceId: null, dirPath: null }) === true,
  );

  // ---- ② rootKind：程序根的判定依据要显示出来 ----
  check(
    "`rootKind` 是闭集三档（fingerprint / direct / wrapped），未知值回落 `direct`",
    eqList([...view.CANDIDATE_ROOT_KINDS], ["fingerprint", "direct", "wrapped"]) &&
      view.normalizeRootKind("fingerprint") === "fingerprint" &&
      view.normalizeRootKind("direct") === "direct" &&
      view.normalizeRootKind("wrapped") === "wrapped" &&
      view.normalizeRootKind("bogus") === "direct" &&
      view.normalizeRootKind(undefined) === "direct",
  );
  check(
    "候选行**显示程序根的判定依据**（用户有权看到「为什么是这一层」并改判）",
    /pp-candidate-rootkind/.test(candidatesSrc) &&
      /normalizeRootKind\(/.test(candidatesSrc) &&
      /program\.candidates\.rootKind\./.test(candidatesSrc),
  );

  // ---- ③ 面板真的按范围调命令（而不是无范围地全库扫）----
  //
  // **D266 阶段 2 / P7**：候选抽屉与探测状态从 687 行的面板里拆进了
  // `programCandidates.tsx`（含 `useCandidateProbe` 钩子）。这一段断言因此改读
  // **拆出后的那个文件**——判据一字未改，只是它们现在住在那里。
  // 拆文件时最容易发生的事是"断言读老文件、于是永远绿"，所以下面每一条
  // 仍然要求**具体锚点**（不只是"文件里出现过"）。
  check(
    "面板调用 `programCandidates` 时**带上范围**（sourceId / dirPrefix），且范围由档位算出",
    /programCandidates\(\{/.test(candidatesSrc) &&
      /sourceId:/.test(candidatesSrc) &&
      /dirPrefix:/.test(candidatesSrc) &&
      /candidateScopeArgs\(/.test(candidatesSrc),
    "只传 repoId = 每次都全仓库全深度（旧实现卡死界面的成因）",
  );
  check(
    "抽屉里的**范围档位**由 `CANDIDATE_SCOPES` 渲染（不是手写一串选项）",
    /CANDIDATE_SCOPES\.filter\(/.test(candidatesSrc) &&
      /program\.candidates\.scope\./.test(candidatesSrc),
  );

  // ---- ④ 异步 / 进度 / 取消 / 不留转圈 ----
  check(
    "候选探测是**异步任务**：面板订阅 `program.candidates.progress` 拿进度",
    /program\.candidates\.progress/.test(candidatesSrc) &&
      /listenHp/.test(candidatesSrc),
  );
  check(
    "用户**能取消**正在跑的探测（走既有 `task.cancel` 通道，按 taskId 定位）",
    /taskCancel\(/.test(candidatesSrc) && /taskStatus\(/.test(candidatesSrc) &&
      /program\.candidates\.cancel/.test(candidatesSrc),
  );
  check(
    "**失败不留转圈**：探测出错时清掉进度并把错误显示在抽屉里（不是永远转下去）",
    // 状态在钩子里，因此落点从 `setDrawerError` 变成 `setError`（同一个状态，
    // 只是不再叫"抽屉的"——它由钩子持有，抽屉只是渲染）。
    /setError\(errorTextOf\(t, e\)\)/.test(candidatesSrc) &&
      /errorTextOf\(/.test(candidatesSrc) &&
      // `finally` 里无条件收掉进度指示（先关 `probingRef`，再清 `probe`）。
      /finally\s*\{[\s\S]{0,200}?setProbe\(null\);\s*\}/.test(candidatesSrc),
  );
  check(
    "**迟到的进度事件不复活转圈**（否则脚注按钮永远 `disabled`：能勾选、点不动添加）",
    // 收口时先置 `probingRef.current = false`，监听器据此丢弃迟到的进度事件。
    /probingRef\.current = false;/.test(candidatesSrc) &&
      /probingRef\.current = true;/.test(candidatesSrc) &&
      /!probingRef\.current/.test(candidatesSrc),
  );
  check(
    "探测中**不显示「没有找到候选」**（那会把「还在扫」说成「扫过了没有」）",
    /probe === null && error === null && candidates\.length === 0/.test(candidatesSrc),
  );
  check(
    "候选抽屉**已从主面板拆出**（P7：主面板降压），且主面板仍从它取用同一份状态",
    // 拆出后的两个硬条件：① 抽屉组件与钩子都在新文件里；
    // ② 主面板**不再自己**订阅进度 / 调探测命令（否则就是两份真值）。
    /export function ProgramCandidateDrawer\(/.test(candidatesSrc) &&
      /export function useCandidateProbe\(/.test(candidatesSrc) &&
      /useCandidateProbe\(\)/.test(panelSrc) &&
      !/program\.candidates\.progress/.test(panelSrc) &&
      !/CANDIDATE_SCOPES\.filter\(/.test(panelSrc),
  );

  // ---- ⑤ i18n：三语齐备（`program.candidates.*` 全族）----
  check(
    "候选探测的新文案三语齐备（`program.candidates.*`：范围 / 进度 / 取消 / 失败 / rootKind）",
    (() => {
      const dicts = ["zh-CN.ts", "zh-TW.ts", "en.ts"].map((f) =>
        readFileSync(join(ROOT, `apps/desktop/src/app_ui/i18n/${f}`), "utf8"),
      );
      const needed = [
        "program.candidates.scope",
        "program.candidates.scope.dir",
        "program.candidates.scope.source",
        "program.candidates.scope.repo",
        "program.candidates.scopeHint.dir",
        "program.candidates.scopeHint.source",
        "program.candidates.scopeHint.repo",
        "program.candidates.scanning",
        "program.candidates.scannedDirs",
        "program.candidates.cancel",
        "program.candidates.cancelled",
        "program.candidates.failed",
        "program.candidates.rootKind.fingerprint",
        "program.candidates.rootKind.direct",
        "program.candidates.rootKind.wrapped",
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

  // ---- ⑥ 后端：异步 / 可取消 / 有范围（三条源码锚点）----
  check(
    "后端 `program.candidates` 是**异步命令**（ApiAsync）且走长任务外壳（登记 → 后台线程 → 终止事件）",
    (() => {
      const scanSrc = readFileSync(
        join(ROOT, "apps/desktop/src-tauri/src/commands/program/scan.rs"),
        "utf8",
      );
      return (
        /pub\(crate\) async fn program_candidates\(/.test(scanSrc) &&
        /ApiAsync<ProgramCandidatesResult>/.test(scanSrc) &&
        /spawn_repo_task_join\(/.test(scanSrc) &&
        /TaskKind::ProgramCandidates/.test(scanSrc) &&
        // 独立连接：不持有主仓库锁（走查可能很长，不能把界面别的命令堵住）。
        /RepoDb::open\(repo_path\)/.test(scanSrc)
      );
    })(),
    "同步命令 = 大库上界面冻住（旧实现的成因）",
  );
  check(
    "后端**必定发一条终止事件**（completed / error，含 panic 收敛）——否则界面永远转圈",
    (() => {
      const scanSrc = readFileSync(
        join(ROOT, "apps/desktop/src-tauri/src/commands/program/scan.rs"),
        "utf8",
      );
      return (
        /emit_hp\(\s*"program\.candidates\.completed"/.test(scanSrc) &&
        /emit_hp\(\s*"program\.candidates\.error"/.test(scanSrc) &&
        /emit_hp\(\s*"program\.candidates\.progress"/.test(scanSrc)
      );
    })(),
  );
  check(
    "后端**尊重范围**：`sourceId` 给了就只探那一个源，`dirPrefix` 给了就只探那棵子树",
    (() => {
      const scanSrc = readFileSync(
        join(ROOT, "apps/desktop/src-tauri/src/commands/program/scan.rs"),
        "utf8",
      );
      // 判据按**语义**写（不看缩进 / 换行）：给了 sourceId 就走 `get_source` 那一条，
      // 没给才 `list_mounted_sources`；前缀先归一再传给发现侧。
      return (
        /Some\(id\)\s*=>\s*vec!\[/.test(scanSrc) &&
        /db\.get_source\(id\)/.test(scanSrc) &&
        /None\s*=>\s*db\.list_mounted_sources\(repo_id\)/.test(scanSrc) &&
        /normalize_dir_prefix\(raw\)/.test(scanSrc) &&
        /discover_candidates_with\(/.test(scanSrc)
      );
    })(),
  );
  check(
    "候选探测**可取消但不可暂停**（`TaskKind::ProgramCandidates` 的两个口径都钉住）",
    (() => {
      const tasksSrc = readFileSync(
        join(ROOT, "apps/desktop/src-tauri/src/tasks.rs"),
        "utf8",
      );
      return (
        /TaskKind::ProgramCandidates => "programCandidates"/.test(tasksSrc) &&
        /fn is_pausable\(self\) -> bool \{\s*matches!\(self, TaskKind::Scan\)/.test(tasksSrc)
      );
    })(),
    "假暂停 = 一个按了没反应的按钮",
  );

  // ---- 登记 / 取消登记后**源面板要重读目录树**（D265 真机实测补上的联动）----
  //
  // 登记一个程序会在源面板的目录树里**多出一个程序目录节点**（程序根要建成
  // **目录**节点，见 `hp-repo` 的 `source_tree` 模块文档），而那棵树的
  // "这是不是程序"标记正是右键菜单分档的**唯一依据**（D264）。
  //
  // 不刷新的话：用户在源面板右键那个目录会拿到**普通目录**的菜单
  // （「登记为程序」）——而它其实已经是程序了，用户会以为"登记没生效"。
  //
  // 刷新走 `app.refresh()`（递增 `refreshKey`，源面板据此重取 `source.tree`）。
  check(
    "登记 / 取消登记后**触发全局刷新**（源面板的目录树要跟着重读，否则右键菜单分档用的是旧状态）",
    (() => {
      const register = /await programRegister\(\{[\s\S]*?\}\);[\s\S]*?app\.refresh\(\)/.test(
        panelSrc,
      );
      const unregister = /await programUnregister\([^)]*\);[\s\S]*?app\.refresh\(\)/.test(
        panelSrc,
      );
      return register && unregister;
    })(),
    "登记后源面板不知情 ⇒ 用户右键拿到的还是普通目录菜单",
  );

  // ============================== 9. D266 阶段 2：面板接线（P1–P6 + §15.4） ==============================
  //
  // 这一段钉住阶段 2 的七项。每条都按**行为**或**具体锚点**断言——不是"源码里
  // 出现过某个词"（那种断言在重构后极易变成"永远绿"）。

  // ---- P1：跟随源（判据在 programLink.ts，本段只钉"面板真的用它"）----
  check(
    "P1 跟随源：面板真的走 `partitionByLink` 置顶，且**只改展示顺序、不改取数**",
    /partitionByLink\(/.test(panelSrc) &&
      /linked\.pinned/.test(panelSrc) &&
      // 置顶段与其余段**分别**渲染（合成一坨就分不出"置顶"这件事）。
      /linked\.rest/.test(panelSrc) &&
      // 分节标题由判据产出（空分组不配标题）。
      /linked\.headingKey/.test(panelSrc),
  );
  check(
    "P1 跟随源的**上下文**取自 `app.sourceId` / `app.dirPath`（不是面板自己维护一份）",
    /sourceId: app\.sourceId/.test(panelSrc) && /dirPath: app\.dirPath/.test(panelSrc),
  );

  // ---- P2：随全局刷新重读 ----
  check(
    "P2 随全局刷新重读：`reload` 的 effect 依赖含 `app.refreshKey`（别的面板登记后本面板立刻见）",
    /const refreshKey = app\.refreshKey/.test(panelSrc) &&
      /\}, \[reload, refreshKey\]\)/.test(panelSrc),
    "不读 refreshKey ⇒ 别的面板登记完要等重开面板才见",
  );

  // ---- P3：运行态联动 ----
  check(
    "P3 运行态联动：面板级订阅 `program.launched` / `program.exited`（此前只有档案面板订阅）",
    /"program\.launched"/.test(panelSrc) &&
      /"program\.exited"/.test(panelSrc) &&
      /listenHp/.test(panelSrc),
  );
  check(
    "P3 `exited` 之后**只替换这一行**（不整表重载——重载会让正在滚动的网格跳回顶部）",
    /programRunStats\(repoId, id\)/.test(panelSrc) &&
      /row\.file_id === id/.test(panelSrc) &&
      // 反向：不得用 `reload()` 处理退出事件。
      !/onExited[\s\S]{0,600}void reload\(\)/.test(panelSrc),
  );

  // ---- P4：per-file 图标刷新种子 ----
  check(
    "P4 刷新图标是 **per-file 种子**（`Record<fileId, number>`），不是全局 token",
    /refreshSeed/.test(panelSrc) &&
      /setRefreshSeed\(\(prev\) => \(\{ \.\.\.prev, \[fileId\]:/.test(panelSrc) &&
      // 反向：不得再出现"一个数字管所有格子"的旧形状。
      !/const \[iconRefresh, setIconRefresh\]/.test(panelSrc) &&
      /refreshSeed=\{refreshSeed\[row\.file_id\] \?\? 0\}/.test(panelSrc),
    "全局 token ⇒ 右键刷新一格会让所有格子重取一遍图标",
  );
  // **这一条是本轮变异实测抓到真缺陷之后补的**：只断言"面板侧的种子是 per-file"
  // 不够——`ProgramIcon` 把 token 折成布尔（`(refreshToken ?? 0) > 0`）时，
  // 第 2 次以后的刷新**全部静默失效**，而面板侧的写法完全正确、上面那条照样绿。
  //
  // 症状："第一次点有效、后面点都没反应"，且恰好落在"图标生成失败
  // （`icon_status = -1`）之后再试一次"这个最需要它的场景。
  check(
    "P4 图标的 `refreshToken` 是**计数**：依赖数组用 token 本身，**不得**先折成布尔",
    // 依赖数组里必须有 `token`（或 `refreshToken`）这个**变量**。
    /\[repoId, fileId, status, token(, refresh)?\]/.test(iconSrc) &&
      // 反向：不得把 token 折成布尔再进依赖（那正是失效的形态）。
      !/\}, \[repoId, fileId, status, refresh\]\)/.test(iconSrc) &&
      // 也钉住"布尔只用于后端参数"这句话的落点。
      /const refresh = token > 0/.test(iconSrc),
    "token 折成布尔进依赖 ⇒ 第 2 次起刷新全部静默失效（第一次有效、后面按不动）",
  );

  // ---- P5：磁贴信息密度 ----
  check(
    "P5 磁贴补三样：标记点（`row.marks` 此前零使用）、运行中指示、`cellStatsText`（此前零调用方）",
    /pp-cell-mark/.test(cellSrc) &&
      /pp-cell-running/.test(cellSrc) &&
      /cellStatsText\(/.test(cellSrc) &&
      // 标记点只画 `game` / `tool`：`program` 是身份标记，每格都有 = 没有信息量。
      /CELL_MARK_DOTS = \["game", "tool"\]/.test(cellSrc),
  );

  // ---- P6：工具条 ----
  check(
    "P6 工具条含「跟随源」与「只显示」两个下拉（取值域来自纯逻辑模块，不是手写选项）",
    /PROGRAM_LINK_MODES\.filter\(/.test(toolbarSrc) &&
      /PROGRAM_FILTERS\.map\(/.test(toolbarSrc) &&
      /program\.link\.\$\{mode\}/.test(toolbarSrc) &&
      /program\.filter\.\$\{f\}/.test(toolbarSrc),
  );
  check(
    "P6 排序键下拉由 `PROGRAM_SORT_KEYS` 渲染（含新增的 `size`，不是手写四项）",
    /PROGRAM_SORT_KEYS\.map\(/.test(toolbarSrc),
  );
  check(
    "P6 「跟随源」与「只显示」**不落库**（本会话覆盖，与媒体预览的后缀筛选同一处置）",
    // 它们不进 `panels.ts` 的设置项：声明了却没人持久化 = "改了设置下次就没了"。
    !(config.panelSpec(PANEL_ID)?.settings ?? []).some(
      (s) => s.key === "follow" || s.key === "filter" || s.key === "linkMode",
    ) &&
      // 面板侧的取值来自会话覆盖（`useProgramViewState`），不是设置读取。
      /linkMode: sessionLinkMode \?\? DEFAULT_PROGRAM_LINK_MODE/.test(sessionSrc) &&
      /filter: sessionFilter \?\? DEFAULT_PROGRAM_FILTER/.test(sessionSrc),
  );

  // ---- §15.4：向蓝图上报三处 ----
  check(
    "§15.4 单击上报 `click`、双击上报 `double_click`、选中变化上报 `selection_change`（三处都带 `mediaType: \"program\"`）",
    /trigger: "click"/.test(panelSrc) &&
      /trigger: "double_click"/.test(panelSrc) &&
      /trigger: "selection_change"/.test(panelSrc) &&
      (panelSrc.match(/mediaType: "program"/g) ?? []).length >= 3,
  );
  check(
    "§15.4 三处上报都带 `marks`（v3 起「标记挂在对象之下」，缺它时那条分支恒不命中）",
    // 三处各自都要有 marks：不是"文件里出现过一次 marks"就算数。
    /trigger: "click",\s*target: \{ mediaType: "program", fileId, marks: \[\.\.\.marks\] \}/.test(
      panelSrc,
    ) &&
      /trigger: "double_click",\s*target: \{ mediaType: "program", fileId, marks: \[\.\.\.\(row\?\.marks \?\? \[\]\)\] \}/.test(
        panelSrc,
      ) &&
      /trigger: "selection_change",\s*target: \{ mediaType: "program", fileId, marks: \[\.\.\.marks\] \}/.test(
        panelSrc,
      ),
    "缺 marks ⇒ 经标记节点的链永不命中（`[engine] dispatch … 命中事件=[无]` 的直接病因）",
  );
  check(
    "§15.4 `selection_change` 带 `rating` / `tags` 的运行时 context，且用令牌丢弃过期响应",
    /context: \{ rating, tags \}/.test(panelSrc) &&
      /selectionTokenRef/.test(panelSrc) &&
      /token !== selectionTokenRef\.current/.test(panelSrc),
  );
  check(
    "§15.4 **单击不再写 `app.selectedFile`**（那是档案的载入开关；拖一下就把档案换掉是用户没要的副作用）",
    (() => {
      // 单击处理（`onSelect`）里不得出现 `setSelectedFile`；双击（`onOpen`）里必须有。
      const selectFn = /const onSelect = useCallback\(([\s\S]*?)\n  \);/.exec(panelSrc)?.[1] ?? "";
      const openFn = /const onOpen = useCallback\(([\s\S]*?)\n  \);/.exec(panelSrc)?.[1] ?? "";
      return (
        selectFn.length > 0 &&
        openFn.length > 0 &&
        !/setSelectedFile/.test(selectFn) &&
        /setSelectedFile/.test(openFn) &&
        /focusPanel\("programprofile"\)/.test(openFn)
      );
    })(),
    "单击写 selectedFile ⇒ 拖拽 / 多选都会把档案面板换掉",
  );
  check(
    "§15.4 方向键在**显示顺序**上移动焦点并上报选中变化（`stepProgramFocus` + `onKeyNav`）",
    /stepProgramFocus\(displayOrder, fileId, key\)/.test(panelSrc) &&
      /onKeyNav/.test(cellSrc) &&
      // 格子把六个键交给 `onKeyNav`（不是自己算下标）。
      /e\.key === "ArrowLeft"/.test(cellSrc) &&
      /e\.key === "Home"/.test(cellSrc) &&
      /onKeyNav\(fileId, e\.key\)/.test(cellSrc),
  );

  // ---- P7：拆分 ----
  check(
    "P7 候选抽屉的定位上下文是面板本身（`.pp-panel { position: relative }`）",
    (() => {
      const block = /\.pp-panel\s*\{([\s\S]*?)\}/.exec(stylesSrc)?.[1] ?? "";
      return /position:\s*relative/.test(block);
    })(),
    "少了它，抽屉会锚到更高的祖先（dockview 内容容器）；候选一多、抽屉被撑到祖先底部时，" +
      "脚注里的「添加选中的程序」就被顶到窗口外——用户看到的是「只能勾选、没有确定按钮」",
  );
  check(
    "P7 候选抽屉的提交按钮**看得见**（`.pp-btn.primary` 实心底色，不靠白色的 `--accent` 文字）",
    (() => {
      // 浅色主题的 `--accent` 是 #ffffff；`color: var(--accent)` + transparent 背景
      // = 白字白底，按钮等于隐形。提交键必须有实心背景。
      const primary = /\.pp-btn\.primary\s*\{([\s\S]*?)\}/.exec(stylesSrc)?.[1] ?? "";
      const base = /\.pp-btn\s*\{([\s\S]*?)\}/.exec(stylesSrc)?.[1] ?? "";
      return (
        /background:\s*var\(--focus-ring\)/.test(primary) &&
        !/color:\s*var\(--accent\)/.test(primary) &&
        /border:\s*1px solid var\(--border\)/.test(base)
      );
    })(),
    "抽屉脚注曾把确认键画成白字白底（`--accent` 在浅色主题就是白色），" +
      "用户勾了候选也找不到「添加选中的程序」；按钮基线还引用了不存在的 `--line` / `--bg-control`",
  );
  check(
    "P7 面板按职责拆分（主面板 / 工具条 / 候选抽屉 / 纯逻辑 / 取数 / 会话 / 单元格 / 图标）",
    [
      "ProgramPreviewPanel.tsx",
      "programToolbar.tsx",
      "programCandidates.tsx",
      "programView.ts",
      "programLink.ts",
      "programSelection.ts",
      "programDrag.ts",
      "programData.ts",
      "programSession.ts",
      "ProgramCell.tsx",
      "ProgramIcon.tsx",
      "programTypes.ts",
    ].every((name) =>
      readFileExists(join(ROOT, "apps/desktop/src/app_ui/panels/programpreview", name)),
    ),
  );
}

/** `existsSync` 的薄包装（本文件只用来做文件布局断言）。 */
function readFileExists(path) {
  return existsSync(path);
}
