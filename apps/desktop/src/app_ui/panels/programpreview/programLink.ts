/**
 * 程序面板与「源」的**联动判据**（D266 / 规划 §15.3 P1 + §15.8.3）。
 *
 * ## 本文件是**零依赖纯逻辑**
 *
 * 不 import React、不 import Tauri、不 import 任何项目内模块。理由与
 * `programView.ts` / `programDrag.ts` 同一条：这里的判据**能被人眼验证错**
 * （前缀比对写成 `===`、范围选择用原始序），因此它必须能被门禁**直接 import 并驱动**——
 * 而门禁 import 不了带 JSX 的文件。
 *
 * ## 它回答两个问题，且只回答这两个
 *
 * 1. **「跟随源」该把哪些条目置顶**（[`partitionByLink`]）——只改**展示顺序**，
 *    不改取数（`programData.ts` 的"翻完再排序"是排序正确性的前提，不能动）。
 * 2. **目录树上这个节点该画哪一档角标**（[`programBadgeTier`]）。
 *
 * ## 一条不许越的纪律（§15.11 第 3 条）
 *
 * "这是不是程序"的**唯一真值**在库里：后端 `source.tree` 的 `is_program`、
 * `program.list` 的 `media_type = 'program'`、相册的 `member_flags`。
 * 本文件只做**前缀比对**与**是否等于某个已登记根**，**不重新判定"像不像程序"**
 * ——那种启发式一旦与库里的登记状态分叉，界面就会给一个"其实没登记"的目录
 * 画上程序角标（`sourceMenu.ts` 的头注释已写死这条纪律）。
 */

// ============================== 相对路径的归一与前缀判据 ==============================

/**
 * 归一一条**相对源根**的路径。
 *
 * 三条口径（缺一条就会让前缀比对在真机上出错）：
 *
 * 1. **反斜杠一律转 `/`**：`files.relative_path` 是 `/` 分隔的，但用户在源面板里
 *    看到的、以及某些命令回传的可能是 `\`。不统一就永远比不上。
 * 2. **去首尾空白与首尾斜杠**：`/a/b/` 与 `a/b` 是同一条路径（否则"这是程序根"
 *    的**相等**判据会在带尾斜杠时静默失效——那正是"角标不出现"的成因）。
 * 3. **折叠重复分隔符**：`a//b` → `a/b`（Windows 上 `read_dir` 与用户输入都能造出它）。
 *
 * 空串与 `null` 都归一成 `""`——它代表**源根本身**，是一个合法值，不是"没有路径"。
 */
export function normalizeRelativePath(raw: string | null | undefined): string {
  const text = (raw ?? "").replace(/\\/g, "/").trim();
  if (text.length === 0) return "";
  const collapsed = text.replace(/\/{2,}/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
  return collapsed;
}

/**
 * `path` 是否**等于** `prefix` 或**在它之下**（前缀判据的唯一实现）。
 *
 * ## 为什么不能直接 `path.startsWith(prefix)`
 *
 * 那会让 `a/bc` 命中前缀 `a/b`——于是**同级的另一个目录**会被当成程序目录的后代
 * （角标刷到不该刷的节点上、置顶把无关条目拎上来）。判据必须是
 * "相等 **或** 以 `prefix + "/"` 开头"。
 *
 * ## 空前缀 = 命中一切
 *
 * `""` 代表源根：源根之下的一切都在它之下。这与 `source.tree` 的
 * `is_under_any_prefix` 逐字同口径。
 *
 * ## 大小写
 *
 * **不折叠大小写**：`files.relative_path` 的大小写由扫描器按磁盘实际名字写入，
 * 两条只在大小写上不同的路径在 NTFS 上通常是同一个目录——但那是"磁盘事实"，
 * 判据这边**不猜**。真要折叠得先确认两侧都来自同一次 `read_dir`，
 * 而这里的一侧来自用户上下文、另一侧来自库。
 */
export function isSameOrUnderPrefix(path: string, prefix: string): boolean {
  const p = normalizeRelativePath(path);
  const base = normalizeRelativePath(prefix);
  if (base.length === 0) return true;
  return p === base || p.startsWith(`${base}/`);
}

/** 已登记程序根的最小形状（`source.programRoots` 的响应元素）。 */
export interface ProgramRootRef {
  sourceId: string;
  relativePath: string;
}

/**
 * 取出**某个源**的已登记程序根（归一后的相对路径）。
 *
 * 为什么按源过滤：相对路径**只在源内唯一**。`SLG/多娜多娜` 在两个源里是两条不同的
 * 事实，跨源比对会让另一个源的同名目录凭空长出角标。
 */
export function programRootsOf(
  roots: readonly ProgramRootRef[],
  sourceId: string | null,
): string[] {
  if (sourceId === null) return [];
  return roots
    .filter((r) => r.sourceId === sourceId)
    .map((r) => normalizeRelativePath(r.relativePath));
}

/** 这条路径**是不是**某个已登记的程序根（相等判据，不是前缀判据）。 */
export function isProgramRoot(
  relativePath: string | null | undefined,
  roots: readonly string[],
): boolean {
  const p = normalizeRelativePath(relativePath);
  if (p.length === 0) return false;
  return roots.some((r) => r.length > 0 && normalizeRelativePath(r) === p);
}

/**
 * 这条路径落在**哪一个**已登记程序根之下（**最长命中**），没有则 `null`。
 *
 * 为什么要"最长"：程序根可以嵌套（用户先登记了 `demo`，后来又登记了
 * `demo/犬公主`）。此时 `demo/犬公主/game_Data` 属于**内层**那个程序，
 * 取最短命中会把它算到外层，界面就会说"它在 demo 里"——而用户问的是"它是谁的"。
 */
export function programRootOf(
  relativePath: string | null | undefined,
  roots: readonly string[],
): string | null {
  const p = normalizeRelativePath(relativePath);
  if (p.length === 0) return null;
  let best: string | null = null;
  for (const root of roots) {
    const r = normalizeRelativePath(root);
    if (r.length === 0) continue;
    if (isSameOrUnderPrefix(p, r) && (best === null || r.length > best.length)) {
      best = r;
    }
  }
  return best;
}

// ============================== 程序角标的**三态**（§15.8.3） ==============================

/**
 * 角标的三档。
 *
 * | 档 | 含义 | 渲染 |
 * | --- | --- | --- |
 * | `root` | 这个节点**自己就是**某个已登记程序根 | 实心角标 |
 * | `inner` | 在某个程序根之下、但自己不是根 | 半透明、略小 |
 * | `none` | 不在任何程序根之下 | 不画 |
 *
 * **为什么必须分三档**：后端 `is_program` 是**前缀语义**（"在不在某个根之下"），
 * 直接拿它上角标，`demo/犬公主/game_Data/...` 的**每一个后代目录**都会带角标——
 * 它们说的虽然是真话，但视觉上等于"整个程序目录的子树刷满标记"，
 * 而用户要找的恰恰是"**这一棵的根在哪**"。
 */
export type ProgramBadgeTier = "root" | "inner" | "none";

/** 三档的闭集（门禁按它断言取值域）。 */
export const PROGRAM_BADGE_TIERS: readonly ProgramBadgeTier[] = ["root", "inner", "none"];

/**
 * 算出某个目录节点该画哪一档角标。
 *
 * ## 判据来源是**两条**，缺一不可
 *
 * - `isProgram`：后端 `source.tree` 给的"在不在程序根之下"。**源树**有它。
 * - `roots`：`source.programRoots` 给的"哪些路径是根"。**媒体预览的目录卡片**
 *   只有 `dirPath` + 前缀，拿不到 `source.tree` 的节点，只能靠这一条。
 *
 * ⇒ 两处共用**同一个函数**，判据只有一处（§15.12 裁决 1 的连带项：
 * "若判据只长在 `source.tree` 上，两个面板就要各写一份'这是不是根'，
 * 两处真值必然漂移"）。
 *
 * ## `inner` 为什么是**并集**
 *
 * `isProgram === true` **或** 落在某个根之下，都算 `inner`。理由：`roots` 是一份
 * **快照**（阶段 4 才接线），它过期时不该让"后端说这里是程序"的节点**丢掉**角标；
 * 反过来，媒体预览目录卡片没有 `isProgram`，只靠前缀也认得出 `inner`。
 * 两条来源任一成立即成立——`none` 只在**两条都不成立**时给出。
 *
 * ## 源根恒不画
 *
 * `relativePath` 为 `null` / `""` 即源根：它是**源本身**，不是某个程序
 * （与 `sourceMenu.ts` 的"源根恒不是程序目录"逐字一致）。
 */
export function programBadgeTier(input: {
  /** 节点所属源；`null` = 不知道（此时只能靠 `isProgram`）。 */
  sourceId: string | null;
  /** 节点相对源根的路径；`null` / `""` = 源根。 */
  relativePath: string | null;
  /** 后端 `source.tree` 的"在不在程序根之下"；媒体预览的目录卡片没有这一位。 */
  isProgram?: boolean;
  /** 已登记程序根（跨源；函数内部按 `sourceId` 过滤）。 */
  roots: readonly ProgramRootRef[];
}): ProgramBadgeTier {
  const path = normalizeRelativePath(input.relativePath);
  // 源根恒不画：它是源本身，不是某个程序。
  if (path.length === 0) return "none";
  const roots = programRootsOf(input.roots, input.sourceId);
  if (isProgramRoot(path, roots)) return "root";
  if (input.isProgram === true) return "inner";
  return programRootOf(path, roots) !== null ? "inner" : "none";
}

// ============================== 「跟随源」三档（§15.3 P1） ==============================

/**
 * 「跟随源」的取值域（工具条下拉 / 面板设置）。
 *
 * - `off`：不跟随，纯按排序展示（旧行为）；
 * - `source`：把**当前源**里的程序置顶；
 * - `dir`：把**当前目录**（含其下）的程序置顶。
 */
export const PROGRAM_LINK_MODES = ["off", "source", "dir"] as const;
export type ProgramLinkMode = (typeof PROGRAM_LINK_MODES)[number];

/**
 * 缺省档位 = **当前目录**。
 *
 * 为什么不是 `off`：用户点着源树上的某个游戏目录再切到程序预览，最想看到的就是
 * "我刚点的那个"。为什么不默认 `source`：源可能很大（`F:\YX` 一个源 90+ 个程序），
 * 而目录才是用户此刻指的**那一件事**。
 */
export const DEFAULT_PROGRAM_LINK_MODE: ProgramLinkMode = "dir";

/** 归一档位（非法值回落缺省，与 `normalizeProgramView` / `normalizeCandidateScope` 同口径）。 */
export function normalizeProgramLinkMode(raw: unknown): ProgramLinkMode {
  return typeof raw === "string" && (PROGRAM_LINK_MODES as readonly string[]).includes(raw)
    ? (raw as ProgramLinkMode)
    : DEFAULT_PROGRAM_LINK_MODE;
}

/** 当前上下文：源面板选中的源与目录（`AppContext` 的 `sourceId` / `dirPath`）。 */
export interface ProgramLinkContext {
  sourceId: string | null;
  dirPath: string | null;
}

/**
 * 角标 / 联动判据需要的**完整上下文**（= 选中源与目录 + 已登记程序根快照）。
 *
 * 两者打包成一个类型，是为了让工具条、网格、角标三个消费点**传同一份东西**
 * ——分开传会让某一处忘记传 `roots`，而"忘记"的表现是角标静默不出现。
 */
export interface ProgramBadgeContext extends ProgramLinkContext {
  /** 已登记程序根（跨源；判据内部按 `sourceId` 过滤）。 */
  roots: readonly ProgramRootRef[];
}

/**
 * 把档位解析成**这一轮真的能生效的档位**（缺什么就退一档，与
 * `programView.candidateScopeArgs` 的降级口径同构）。
 *
 * - `dir` 缺目录 → 退成 `source`；缺源 → 退成 `off`；
 * - `source` 缺源 → 退成 `off`。
 *
 * **有范围时不许偷偷放宽**：给了目录就只看那一段，退档只发生在"根本没有上下文"时。
 * 反过来也成立——**没有上下文时不该装作在跟随**（那会让"置顶"永远为空，
 * 而用户以为这个功能坏了）。
 */
export function resolveProgramLinkMode(
  mode: ProgramLinkMode,
  context: ProgramLinkContext,
): ProgramLinkMode {
  const sourceId = (context.sourceId ?? "").trim();
  const dirPath = normalizeRelativePath(context.dirPath);
  switch (normalizeProgramLinkMode(mode)) {
    case "off":
      return "off";
    case "dir":
      if (sourceId.length > 0 && dirPath.length > 0) return "dir";
      return sourceId.length > 0 ? "source" : "off";
    case "source":
    default:
      return sourceId.length > 0 ? "source" : "off";
  }
}

/** 联动判据要读的最小字段集（`ProgramItem` 的子集，便于门禁构造夹具）。 */
export interface ProgramLinkable {
  source_id: string;
  dir_relative_path: string;
}

/**
 * 某一档在当前上下文下**是否可用**（不可用的档位不该出现在下拉框里）。
 *
 * - `off`：永远可用；
 * - `source`：要有当前源；
 * - `dir`：要**同时**有当前源与当前目录。
 *
 * 与 `programView.isCandidateScopeAvailable` 同一口径：下拉框里不该出现一个
 * 点下去必然退化成别的档位的选项（那是噪声，用户会以为它坏了）。
 */
export function isProgramLinkAvailable(
  mode: ProgramLinkMode,
  context: ProgramLinkContext,
): boolean {
  const sourceId = (context.sourceId ?? "").trim();
  const dirPath = normalizeRelativePath(context.dirPath);
  switch (normalizeProgramLinkMode(mode)) {
    case "off":
      return true;
    case "source":
      return sourceId.length > 0;
    case "dir":
      return sourceId.length > 0 && dirPath.length > 0;
    default:
      return false;
  }
}

/**
 * 这一条程序**是否命中**当前联动范围。
 *
 * 两档的语义不同，不要合并：
 * - `source`：**只要源相同**（目录无关）；
 * - `dir`：源相同 **且** 程序根落在当前目录之下（含"就是当前目录本身"——
 *   用户在源树上点着的正是程序根时，那个程序必须置顶）。
 */
export function matchesProgramLink(
  row: ProgramLinkable,
  mode: ProgramLinkMode,
  context: ProgramLinkContext,
): boolean {
  const resolved = resolveProgramLinkMode(mode, context);
  if (resolved === "off") return false;
  if (row.source_id !== (context.sourceId ?? "").trim()) return false;
  if (resolved === "source") return true;
  return isSameOrUnderPrefix(row.dir_relative_path, normalizeRelativePath(context.dirPath));
}

/**
 * 置顶段的分节标题键。
 *
 * 类型是**模板字面量**而不是裸 `string`：这样调用方 `t(headingKey)` 能通过
 * `TranslationKey` 的编译期检查（裸 `string` 会被 tsc 挡下），而键的拼法与
 * `PROGRAM_LINK_MODES` 的取值域在类型上就绑死了——改一个档位名忘了改键，
 * 编译期就红，不必等门禁。
 */
export type ProgramSectionHeadingKey = `program.preview.section.${Exclude<ProgramLinkMode, "off">}`;

/**
 * 置顶切分：命中项在前、其余在后，**各自保持传入顺序**。
 *
 * 传入顺序 = `sortPrograms` 的输出（面板的排序是前端的，见 `programData.ts`）。
 * 本函数**只重新分组、不重新排序**——一旦在这里排序，用户选的排序键就被
 * "跟随源"悄悄覆盖了，而那两个控件在工具条上是并列的。
 *
 * `headingKey` 非 `null` 时面板在置顶段之前渲染一条分节标题
 * （`program.preview.section.dir` / `.source`）；没有命中项时它是 `null`
 * ——**空分组不配标题**（否则用户会看到一条标题下面是空的）。
 */
export function partitionByLink<T extends ProgramLinkable>(
  rows: readonly T[],
  mode: ProgramLinkMode,
  context: ProgramLinkContext,
): { pinned: T[]; rest: T[]; headingKey: ProgramSectionHeadingKey | null } {
  const resolved = resolveProgramLinkMode(mode, context);
  if (resolved === "off") {
    return { pinned: [], rest: [...rows], headingKey: null };
  }
  const pinned: T[] = [];
  const rest: T[] = [];
  for (const row of rows) {
    if (matchesProgramLink(row, resolved, context)) pinned.push(row);
    else rest.push(row);
  }
  return {
    pinned,
    rest,
    // `resolved` 已排除 `off`，此处拼出的键在模板字面量类型之内。
    headingKey: pinned.length > 0 ? `program.preview.section.${resolved}` : null,
  };
}

/**
 * 严格作用域过滤：仅保留命中当前源 / 当前目录的程序（`off` 返回全部）。
 */
export function filterByLink<T extends ProgramLinkable>(
  rows: readonly T[],
  mode: ProgramLinkMode,
  context: ProgramLinkContext,
): T[] {
  const resolved = resolveProgramLinkMode(mode, context);
  if (resolved === "off") return [...rows];
  return rows.filter((row) => matchesProgramLink(row, resolved, context));
}
