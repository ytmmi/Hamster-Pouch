/**
 * 真机验证：程序预览 / 程序档案（D262–D264 六次提交的真机落地验证）。
 *
 * ## 为什么需要这份脚本
 *
 * 前六次提交（`program.*` 九条命令 → 候选 exe 优先发现 → 候选探测异步化 →
 * 程序预览 / 程序档案两个面板 → 扫描器三档策略 → 源面板右键菜单与按需扫描）
 * 全部只有**单元测试**与**门禁**把关。门禁跑的是纯函数与源码锚点，
 * **没有任何一条命令在真机上被驱动过**——而这一轮改的恰恰是"命令 + 事件 +
 * 数据库 + 界面"四层咬合的地方：
 *
 * - 扫描器新增的 `program_candidate` 档会不会真的**少建行**（少建多少）；
 * - 候选探测会不会真的**找到程序**、程序根落在哪一层；
 * - 登记之后 `source.tree` 会不会真的带上 `is_program`（这是右键菜单分档的唯一依据）；
 * - 按需扫描**会不会误删**被范围过滤掉的行（这是需求里点名要守住的底线）；
 * - 右键菜单三档（源根 / 普通目录 / 程序目录）是不是真的分对了；
 * - 候选探测会不会**冻住界面**、终止事件是不是**恰好一条**。
 *
 * 这些事单元测试答不了——它们需要一个**真的文件系统**、**真的库**、**真的窗口**。
 *
 * ## 设施
 *
 * 完全复用 `tools/real-backfill-verify.mjs` 的那一套（WebView2 CDP 端点 +
 * Node 自带 fetch/WebSocket，零新增依赖）：
 *
 * - `spawn(EXE, …)` 起开发包，`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` 打开 CDP 端口；
 * - 轮询 `http://127.0.0.1:<port>/json/list` 找 `page` 目标，连上 `webSocketDebuggerUrl`；
 * - 后端命令一律 `window.__TAURI_INTERNALS__.invoke("<cmd>", {...})`；
 * - 事件一律 `plugin:event|listen`，**线上名用冒号**（`emit_hp` 把 `.` 换成 `:`），
 *   `transformCallback(cb, false)` 的第二个参数**必须是 false**（once=false），
 *   否则只收得到第一条。
 *
 * ## 语料
 *
 * `F:\YX`（**只读**：本脚本只列目录、不写不删不改）。
 * `F:\YX\demo` 是最合适的子集：5 个游戏目录，既有"exe 在根"（犬公主）、
 * 也有"exe 在引擎子目录"（爱丽丝的摇篮 / 棘罪修女 / 夜幕之花）、
 * 还有"exe 在 python runtime 里"（电子羊女仆梦）。
 *
 * ## 用法
 *
 * ```bash
 * node tools/real-program-verify.mjs [--port=9243] [--app=<dev 包>] [--keep-open]
 * ```
 *
 * 退出码：有 FAIL 则 1（报告**始终**写盘到 `apps/desktop/src-tauri/target/tmp/`）。
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TMP = join(ROOT, "apps/desktop/src-tauri/target/tmp");
const DEV_ROOT = join(ROOT, "apps/desktop/src-tauri/target/release/dev");

const args = new Map();
for (const raw of process.argv.slice(2)) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(raw);
  if (m) args.set(m[1], m[2] ?? "true");
}

const CDP_PORT = Number(args.get("port") ?? 9243);
const KEEP_OPEN = args.get("keep-open") === "true";
const STAMP = new Date()
  .toISOString()
  .replace(/[-:]/g, "")
  .replace(/\..+$/, "")
  .replace("T", "-");
const OUT = resolve(ROOT, args.get("out") ?? join(TMP, `program-verify-${STAMP}.json`));

/** 只读语料根：真机上用来挂源、用来数"盘上到底有多少文件"。 */
const MATERIAL_ROOT = process.env.HP_PROGRAM_MATERIAL ?? "F:\\YX";
/** 用来做"程序目录"与"普通目录"两类右键菜单目标的两个目录（相对语料根）。 */
const PROGRAM_DIR = "demo/犬公主_alpha2.0_original";
const ORDINARY_DIR = "demo/爱丽丝的摇篮";
/**
 * 「普通目录」在 **DOM 上的名字**（目录树的最后一层）。
 *
 * 为什么单独写一个常量：树节点在 DOM 上只有**名字**（没有路径），
 * 右键助手是按名字精确匹配的（`===`），因此必须与 `ORDINARY_DIR` 的末段一致。
 */
const ORDINARY_DIR_NAME = ORDINARY_DIR.split("/").pop();

/**
 * 「程序目录」在 **DOM 上的名字**（同样只取末段，见 {@link ORDINARY_DIR_NAME}）。
 */
const PROGRAM_DIR_NAME = PROGRAM_DIR.split("/").pop();

/**
 * 第二个"真正普通"的目录：既**有索引行**、又**自己与后代都不像程序**。
 *
 * 选它的理由（三条都要成立）：
 * ① 它**自己不是程序候选**（自己没有 exe、也没有引擎指纹）；
 * ② 它**有索引行**（否则树里没有节点，"普通目录仍被完整索引"这句话无从谈起）；
 * ③ 它的**名字在树里唯一**（`ACT/SiNiSistar2` 没有索引行 ⇒ 树里只有这一个节点）。
 *
 * `ACT/SiNiSistar`：自己只有 `howtoplay.jpg` + `readme.txt` 两个媒体文件；
 * 它的 `win` 子目录里有 Unity 指纹与 exe（第 3 层 ⇒ 被剪枝），但**它自己不是候选**。
 */
const ORDINARY_DIR_2 = "ACT/SiNiSistar";

/**
 * 候选探测 / 扫描剪枝的**深度预算**（源码里的常量）。
 *
 * 现在**只有一份**（判据 crate `crates/hp-core/src/program_probe.rs`）：
 * - `hp_core::program_probe::CANDIDATE_MAX_DEPTH`（**唯一定义**）
 * - `apps/desktop/src-tauri/src/commands/program/candidates.rs` → `pub(crate) use …`
 * - `crates/hp-scanner/src/scan_strategy.rs` → `pub use …`
 *
 * 这里的值是**读源码抄下来的**，用来在报告里说清"哪些目录因为超预算而够不到"。
 *
 * ⚠️ 2026-12-10 真机实测修正：原先是 **3**，太浅——`F:\YX` 上含 exe 的目录
 * 有一半在第 4 层及以下之外，漏掉的那些目录按普通目录处理，其内部素材被逐张索引
 * （实测 `demo\爱丽丝的摇篮` 一处 752 行垃圾）。现在是 **6**。
 */
const CANDIDATE_MAX_DEPTH = 6;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...parts) => console.log(...parts);

function latestDevPackage() {
  if (args.get("app")) return resolve(ROOT, args.get("app"));
  const names = readdirSync(DEV_ROOT, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith("dev-"))
    .map((e) => e.name)
    .sort();
  if (!names.length) throw new Error(`没有开发包：${DEV_ROOT}`);
  return join(DEV_ROOT, names[names.length - 1]);
}

const APP_DIR = latestDevPackage();
const EXE = join(APP_DIR, "hamster-pouch-desktop.exe");
const GLOBAL_DB = join(APP_DIR, "data/system/hamster-pouch-global.sqlite3");

// ───────────────────────────── 数据库真值 ─────────────────────────────

function firstRepo() {
  const db = new DatabaseSync(GLOBAL_DB, { readOnly: true });
  try {
    const row = db.prepare("select id, name, repo_db_path from repos order by rowid limit 1").get();
    return row ? { id: row.id, name: row.name, dbPath: row.repo_db_path } : null;
  } finally {
    db.close();
  }
}

/**
 * 把界面语言设成 `zh-CN`（菜单文案因此是中文）。
 *
 * 与 `real-backfill-verify.mjs` 同一口径：设置落在**全局库**的 `app_settings` 表。
 * 必须在**起 app 之前**写——界面启动时读一次就定下了。
 */
function setLanguage() {
  const db = new DatabaseSync(GLOBAL_DB);
  try {
    db.prepare(
      "insert into app_settings(key, value) values(?, ?) on conflict(key) do update set value = excluded.value",
    ).run("ui.language", "zh-CN");
  } finally {
    db.close();
  }
}

/** 仓库库（只读）。WAL 模式下读是安全的（读连接看得到已提交的 WAL 内容）。 */
function repoDb(repoDbPath) {
  return new DatabaseSync(repoDbPath, { readOnly: true });
}

/** 某源下的索引行数（按媒体类型分档）。 */
function fileStatsByType(repoDbPath, sourceId) {
  const db = repoDb(repoDbPath);
  try {
    const rows = db
      .prepare(
        "select media_type, count(*) as c from files where source_id = ?1 and missing_status = 0 group by media_type",
      )
      .all(sourceId);
    const out = { total: 0 };
    for (const r of rows) {
      out[r.media_type] = r.c;
      out.total += r.c;
    }
    return out;
  } finally {
    db.close();
  }
}

/** 某源下落在某个相对路径前缀里的行数（按媒体类型分档）。 */
function fileStatsUnder(repoDbPath, sourceId, prefix) {
  const db = repoDb(repoDbPath);
  try {
    const like = `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`;
    const rows = db
      .prepare(
        "select media_type, count(*) as c from files where source_id = ?1 and missing_status = 0 and (relative_path = ?2 or relative_path like ?3 escape '\\') group by media_type",
      )
      .all(sourceId, prefix, like);
    const out = { total: 0 };
    for (const r of rows) {
      out[r.media_type] = r.c;
      out.total += r.c;
    }
    return out;
  } finally {
    db.close();
  }
}

/** 某源下落在某个相对路径前缀里的**全部**行（含 missing）。 */
function rowsUnder(repoDbPath, sourceId, prefix) {
  const db = repoDb(repoDbPath);
  try {
    const like = `${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}/%`;
    return db
      .prepare(
        "select id, relative_path, media_type, missing_status from files where source_id = ?1 and (relative_path = ?2 or relative_path like ?3 escape '\\')",
      )
      .all(sourceId, prefix, like);
  } finally {
    db.close();
  }
}

/** 已登记的程序（`files.media_type = 'program'` 的行 + `programs` 扩展行）。 */
function programRows(repoDbPath, sourceId) {
  const db = repoDb(repoDbPath);
  try {
    const exists = db
      .prepare("select count(*) as c from sqlite_master where type = 'table' and name = 'programs'")
      .get();
    if (!exists || exists.c === 0) return [];
    return db
      .prepare(
        `select f.id, f.relative_path, p.exe_relative_path, p.scan_scope, p.display_name
           from files f left join programs p on p.file_id = f.id
          where f.source_id = ?1 and f.media_type = 'program'`,
      )
      .all(sourceId);
  } finally {
    db.close();
  }
}

// ───────────────────────────── 独立数盘上的文件 ─────────────────────────────
//
// 判据"建了多少行 vs 盘上有多少文件"里的**盘上那一半必须独立数**——
// 用 app 自己的库去数自己建的行，判据就成了同义反复。

/** 递归数一个目录下的文件数（只读；`F:\YX` 全程只读）。 */
function countFilesOnDisk(dir) {
  let total = 0;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    if (e.isDirectory()) total += countFilesOnDisk(join(dir, e.name));
    else if (e.isFile()) total += 1;
  }
  return total;
}

/** 某个目录下的**媒体文件**数（按 app 的扩展名口径，见 `hp-scanner/src/media_type.rs`）。 */
const MEDIA_EXTS = {
  image: new Set([
    "jpg", "jpeg", "jfif", "png", "apng", "gif", "bmp", "webp", "tiff", "tif", "avif", "heic",
    "heif", "ico", "svg", "svgz", "tga", "dds", "exr", "hdr", "qoi", "ff", "pnm", "pam", "ppm",
    "pgm", "pbm", "jp2", "j2k", "jpf", "jpx", "jxl", "psd", "pcx", "sgi", "ras", "dpx", "fits",
    "wbmp", "xbm", "xpm", "jls", "pfm", "dib",
  ]),
  video: new Set(["mp4", "mkv", "avi", "mov", "wmv", "flv", "webm", "m4v", "mpg", "mpeg", "ts", "3gp"]),
  audio: new Set(["mp3", "wav", "flac", "aac", "ogg", "m4a", "wma", "opus", "ape"]),
  document: new Set(["txt", "md", "markdown", "epub", "pdf"]),
};

function mediaKindOf(fileName) {
  const ext = extname(fileName).replace(/^\./, "").toLowerCase();
  for (const [kind, set] of Object.entries(MEDIA_EXTS)) {
    if (set.has(ext)) return kind;
  }
  return null;
}

/** 某个目录下的媒体文件按类别计数（独立于 app）。 */
function countMediaOnDisk(dir) {
  const out = { image: 0, video: 0, audio: 0, document: 0, total: 0 };
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      const sub = countMediaOnDisk(join(dir, e.name));
      for (const k of Object.keys(out)) out[k] += sub[k];
      continue;
    }
    if (!e.isFile()) continue;
    const kind = mediaKindOf(e.name);
    if (!kind) continue;
    out[kind] += 1;
    out.total += 1;
  }
  return out;
}

// ───────────────────────────── 磁盘布局勘察 ─────────────────────────────

/**
 * **独立**勘察语料根：哪些目录里真的有 exe、它们在**第几层**、有没有引擎指纹。
 *
 * 为什么必须独立做一遍：候选探测与扫描剪枝都受**深度预算**
 * （`CANDIDATE_MAX_DEPTH`）约束，而"某个游戏到底在第几层"是**磁盘事实**——
 * 只有自己走一遍盘才能拿到，app 的返回值反而是被预算**裁剪过**的。
 *
 * 产出：`Map<相对路径, { depth, exes: string[], fingerprints: string[] }>`。
 * `depth` = 相对源根的段数（`demo` 本身是 1，`demo/x` 是 2，……）。
 */
function surveyExeDirs(root, { maxDepth = 12 } = {}) {
  const EXE_BLACKLIST = new Set([
    "unitycrashhandler64.exe",
    "unitycrashhandler32.exe",
    "notification_helper.exe",
    "chromedriver.exe",
    "patchinstaller.exe",
    "补丁安装程序.exe",
    "resetconfig.exe",
    "opensavefolder.exe",
    "config.exe",
    "configtool.exe",
    "エンジン設定.exe",
    "setup.exe",
    "uninst.exe",
    "uninstall.exe",
    "vcredist_x64.exe",
    "vcredist_x86.exe",
    "dxsetup.exe",
    "dotnetfx.exe",
  ]);
  const FINGERPRINTS = [
    "unityplayer.dll",
    "gameassembly.dll",
    "monobleedingedge",
    "nw.dll",
    "package.json",
    "nw_100_percent.pak",
    "manifest_ufsfiles_win64.txt",
    "icudtl.dat",
    "resources.pak",
  ];
  const out = new Map();

  const walk = (dir, rel, depth) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const files = [];
    const subs = [];
    for (const e of entries) {
      if (e.isDirectory()) subs.push(e.name);
      else if (e.isFile()) files.push(e.name);
    }
    const lowerFiles = files.map((f) => f.toLowerCase());
    const lowerSubs = subs.map((s) => s.toLowerCase());
    const exes = files.filter((f) => {
      const l = f.toLowerCase();
      return l.endsWith(".exe") && !EXE_BLACKLIST.has(l);
    });
    const fps = FINGERPRINTS.filter(
      (fp) => lowerFiles.includes(fp) || lowerSubs.includes(fp),
    );
    if (exes.length > 0 || fps.length > 0) {
      out.set(rel, { depth, exes, fingerprints: fps });
    }
    if (depth >= maxDepth) return;
    for (const s of subs) walk(join(dir, s), rel === "" ? s : `${rel}/${s}`, depth + 1);
  };

  walk(root, "", 0);
  return out;
}

/** 相对源根的段数（`demo` = 1，`demo/x` = 2，……）。 */
function relDepth(rel) {
  return rel === "" ? 0 : rel.split("/").length;
}

// ───────────────────────────── 轮询 ─────────────────────────────

async function waitFor(fn, { timeout = 20000, interval = 250, label = "" } = {}) {
  const deadline = Date.now() + timeout;
  let last = null;
  for (;;) {
    try {
      const out = await fn();
      if (out) return { ok: true, value: out };
    } catch (error) {
      last = error;
    }
    if (Date.now() > deadline) return { ok: false, error: last ? String(last) : `超时：${label}` };
    await sleep(interval);
  }
}

// ───────────────────────────── CDP ─────────────────────────────

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id === undefined) return;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)));
      else entry.resolve(msg.result);
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.delete(id)) rej(new Error(`CDP 超时: ${method}`));
      }, 600000);
    });
  }
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "求值失败");
    }
    return r.result.value;
  }
  close() {
    try {
      this.ws.close();
    } catch {
      /* 已关闭 */
    }
  }
}

/**
 * 订阅事件。
 *
 * 两个坑都踩过，写在这里：①线上名是**冒号**（`emit_hp` 把 `.` 换成 `:`）；
 * ②`transformCallback` 的第二个参数是 `once`，**必须传 false**，否则每条事件只到第一次。
 */
const LISTEN_EVAL = `(async () => {
  const internals = window.__TAURI_INTERNALS__;
  window.__HP_EV = [];
  const names = ${JSON.stringify([
    "program:candidates:progress",
    "program:candidates:completed",
    "program:candidates:error",
    "program:scan:progress",
    "program:scan:completed",
    "program:scan:error",
    "scan:progress",
    "scan:completed",
    "scan:error",
  ])};
  const failed = [];
  for (const name of names) {
    try {
      const handler = internals.transformCallback((event) => {
        window.__HP_EV.push({ name, payload: event?.payload ?? event, at: Date.now() });
      }, false);
      await internals.invoke("plugin:event|listen", { event: name, target: { kind: "Any" }, handler });
    } catch (error) {
      failed.push(name + ": " + String(error));
    }
  }
  return { listening: names.filter((n) => !failed.some((f) => f.startsWith(n))), failed };
})()`;

const READ_EVENTS_EVAL = `(window.__HP_EV ?? []).slice()`;

// ───────────────────────────── 真实 DOM 助手 ─────────────────────────────
//
// 右键菜单**只有真实 DOM 才验得到**：「排除」出不出现是在 `SourcePanel.tsx` 里
// 按 `!menu.isProgram` 判的（纯函数 `sourceMenu.ts` 只决定"程序那一组"）。
// 因此下面这一段助手**在页面里**跑：激活源面板 → 展开树 → 找到目标节点 →
// 派发真实的 `contextmenu` → 读 `.context-menu .menu-item` 的文案。
//
// 助手放在页面里（而不是逐段拼进每一步的表达式）是为了让 060 与新增的
// "刚登记、未扫描"那一步**走同一段代码**——两处若各写一份，右键的派发方式
// 就会分叉，"两档菜单都验过"这句话也就不可信了。

/**
 * 页面内的 DOM 助手（**注入一次**，之后用 {@link DOM_HELPERS_READY} 确认已就位）。
 *
 * 为什么把"激活面板"也放进来：dockview 的 tab 只有 **pointerdown + pointerup +
 * click** 三件套才切面板（实测：只发 click 不切）。
 */
const DOM_HELPERS_EVAL = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** 激活「源」面板（dockview 的 tab 要三件套才切）。 */
  const activateSources = async () => {
    const tab = Array.from(document.querySelectorAll('.dv-tab'))
      .find((t) => (t.textContent || '').trim() === '源');
    if (!tab) return false;
    const opts = { bubbles: true, cancelable: true, button: 0, pointerId: 1, pointerType: 'mouse' };
    tab.dispatchEvent(new PointerEvent('pointerdown', opts));
    tab.dispatchEvent(new PointerEvent('pointerup', opts));
    tab.dispatchEvent(new MouseEvent('click', opts));
    await sleep(1500);
    return document.querySelectorAll('.source-list .tree-node').length > 0;
  };

  /**
   * 按**精确名字**找树节点。
   *
   * 源面板的树节点 key 是 \`dir:<sourceId>/<relativePath>\`，但 DOM 上只有名字，
   * 所以按名字精确匹配（用 === 而不是 includes，避免"爱丽丝的摇篮"被
   * "爱丽丝的摇篮XYZ" 误命中）。
   */
  const findNode = (name) => {
    const labels = Array.from(document.querySelectorAll('.source-list .source-name'));
    const label = labels.find((e) => (e.textContent || '').trim() === name);
    if (!label) return null;
    const row = label.closest('.tree-node');
    return row ? { row, label } : null;
  };

  /**
   * 找到节点（必要时先把树里的折叠箭头点开）。
   *
   * 树节点**默认不展开子树**（expandedKeys 初始为空），但目标节点可能藏在某个
   * 还没渲染的层级里——因此逐轮点开"还没展开"的箭头（点箭头 = 展开/收起）。
   */
  const locateNode = async (name) => {
    let hit = findNode(name);
    for (let round = 0; round < 8 && !hit; round++) {
      const arrows = Array.from(document.querySelectorAll('.source-list .tree-arrow:not(.is-empty)'));
      let clicked = 0;
      for (const arrow of arrows) {
        // 只点"还没展开"的箭头（.on = 已展开）。
        if (arrow.classList.contains('on')) continue;
        arrow.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        clicked++;
      }
      if (clicked === 0) break;
      await sleep(400);
      hit = findNode(name);
    }
    return hit;
  };

  /** 在某个节点上派发真实的 \`contextmenu\`，返回渲染出来的菜单元素。 */
  const openMenu = async (name) => {
    const hit = await locateNode(name);
    if (!hit) {
      const visible = Array.from(document.querySelectorAll('.source-list .source-name'))
        .map((e) => (e.textContent || '').trim());
      return { ok: false, reason: 'node not found: ' + name, visible: visible.slice(0, 200) };
    }
    const r = hit.row.getBoundingClientRect();
    hit.row.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true,
      clientX: r.left + Math.min(20, r.width / 2),
      clientY: r.top + r.height / 2,
    }));
    await sleep(700);
    const menu = document.querySelector('.context-menu');
    if (!menu) return { ok: false, reason: 'no menu rendered' };
    return { ok: true, menu };
  };

  /** 读回某个节点的右键菜单文案（并把菜单关掉）。 */
  const readMenu = async (name) => {
    const opened = await openMenu(name);
    if (!opened.ok) return opened;
    const items = Array.from(opened.menu.querySelectorAll('.menu-item'))
      .map((e) => (e.innerText || '').trim());
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(400);
    return { ok: true, items };
  };

  /**
   * 在某个节点的右键菜单上**点掉某一项**（走真实的点击）。
   *
   * 为什么要"真的点"而不是只读文案：登记为程序这一步会**让面板重新取目录树**
   * （\`SourcePanel.tsx\` 的 \`registerProgram\` 里是 \`await load()\` + \`app.refresh()\`），
   * 那是"树里出现程序节点"这件事的**唯一**产品内触发路径——
   * 后端命令 \`program_register\` 本身**不发事件**、前端因此不会自动重读。
   */
  const clickMenuItem = async (name, label) => {
    const opened = await openMenu(name);
    if (!opened.ok) return opened;
    const buttons = Array.from(opened.menu.querySelectorAll('.menu-item'));
    const items = buttons.map((b) => (b.innerText || '').trim());
    const target = buttons.find((b) => (b.innerText || '').trim() === label);
    if (!target) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await sleep(300);
      return { ok: false, reason: 'menu item not found: ' + label, items };
    }
    target.click();
    await sleep(1500);
    return { ok: true, clicked: label, items };
  };

  window.__HP_DOM = { sleep, activateSources, findNode, locateNode, openMenu, readMenu, clickMenuItem };
  return { ok: true };
})()`;

/** 助手是否已注入页面。 */
const DOM_HELPERS_READY = `!!(window.__HP_DOM && window.__HP_DOM.readMenu)`;

// ───────────────────────────── 结果表 ─────────────────────────────

const RESULTS = [];
function record(step, title, status, evidence, notes = []) {
  RESULTS.push({ step, title, status, evidence, notes });
  const icon = { PASS: "✅", FAIL: "❌", INFO: "·" }[status] ?? "?";
  log(`${icon} [${step}] ${title}`);
  for (const n of notes.slice(0, 8)) log(`     · ${n}`);
}

async function step(id, title, fn) {
  const started = Date.now();
  try {
    const out = (await fn()) ?? {};
    const { status = "PASS", evidence = {}, notes = [] } = out;
    record(id, title, status, { ...evidence, ms: Date.now() - started }, notes);
    return out;
  } catch (error) {
    record(id, title, "FAIL", { error: String(error?.stack ?? error) }, ["抛错即判红"]);
    return { status: "FAIL" };
  }
}

// ───────────────────────────── 主流程 ─────────────────────────────

async function main() {
  mkdirSync(TMP, { recursive: true });
  if (!existsSync(EXE)) throw new Error(`找不到可执行文件：${EXE}`);
  if (!existsSync(MATERIAL_ROOT)) {
    throw new Error(`找不到测试语料：${MATERIAL_ROOT}（本脚本只读它，不写不删）`);
  }
  const repo = firstRepo();
  if (!repo) throw new Error("全局库里没有仓库");
  setLanguage();
  log(`开发包：${APP_DIR}`);
  log(`仓库：${repo.id}（${repo.name}）`);
  log(`语料：${MATERIAL_ROOT}（只读）`);

  const app = spawn(EXE, [], {
    cwd: APP_DIR,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${CDP_PORT}` },
  });
  let appLog = "";
  app.stdout.on("data", (d) => (appLog += d.toString()));
  app.stderr.on("data", (d) => (appLog += d.toString()));
  const cleanup = () => {
    if (KEEP_OPEN) return;
    try {
      app.kill();
    } catch {
      /* 已退出 */
    }
  };
  process.on("exit", cleanup);
  process.on("SIGINT", () => {
    cleanup();
    process.exit(130);
  });

  const deadline = Date.now() + 90000;
  let target = null;
  for (;;) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      target = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (target) break;
    } catch {
      /* 还没起 */
    }
    if (Date.now() > deadline) {
      cleanup();
      throw new Error(`WebView2 未就绪。日志尾部：\n${appLog.slice(-2000)}`);
    }
    await sleep(300);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", rej, { once: true });
  });
  const cdp = new Cdp(ws);
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await sleep(6000);

  const ev = (expr) => cdp.eval(expr);
  const invoke = async (cmd, payload = {}) =>
    ev(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)}, ${JSON.stringify(payload)})`);
  /** 后端命令的应答：统一是 `{ ok, data?, error? }`。 */
  const call = async (cmd, payload = {}) => {
    const res = await invoke(cmd, payload);
    if (!res?.ok) {
      throw new Error(`${cmd} 失败：${res?.error?.code ?? "?"} / ${res?.error?.message ?? JSON.stringify(res)}`);
    }
    return res.data;
  };
  /** 等长任务收尾（单任务闸门：一次只允许一条）。 */
  const waitIdle = async (label, timeout = 900000) => {
    const r = await waitFor(async () => {
      const st = await call("task_status");
      return st?.busy === false ? st : null;
    }, { timeout, interval: 500, label });
    if (!r.ok) throw new Error(`任务未收尾：${label}（${r.error}）`);
    return r.value;
  };

  await step("000", "订阅程序/扫描事件族（线上名冒号，once=false）", async () => {
    const out = await ev(LISTEN_EVAL);
    return {
      status: out?.listening?.length === 9 ? "PASS" : "FAIL",
      evidence: out,
      notes: out?.failed ?? [],
    };
  });

  // ── 开仓（触发迁移到 18：programs / programs.scan_scope）────────────────
  let opened = null;
  await step("001", "repo_open：触发仓库库迁移（programs / scan_scope 表）", async () => {
    opened = await call("repo_open", { repoId: repo.id });
    await waitIdle("开仓后的首个任务", 300000);
    const db = repoDb(repo.dbPath);
    let hasPrograms = false;
    let version = null;
    try {
      hasPrograms =
        db.prepare("select count(*) as c from sqlite_master where type='table' and name='programs'").get()
          .c > 0;
      version = db.prepare("PRAGMA user_version").get().user_version;
    } finally {
      db.close();
    }
    return {
      status: opened?.ok !== false && hasPrograms ? "PASS" : "FAIL",
      evidence: { schemaVersion: opened?.schemaVersion ?? null, userVersion: version, hasPrograms },
      notes: [`仓库库 user_version=${version}（迁移 0018 之后应为 18）`, `programs 表存在=${hasPrograms}`],
    };
  });

  // ── 挂载 F:\YX ───────────────────────────────────────────────────────────
  let sourceId = null;
  await step("010", "source_mount：把 F:\\YX 挂成媒体源", async () => {
    const src = await call("source_mount", {
      repoId: repo.id,
      localPath: MATERIAL_ROOT,
      alias: "真机验证-YX",
    });
    sourceId = src.id;
    return {
      status: "PASS",
      evidence: { sourceId: src.id, localPath: src.local_path, alias: src.alias },
      notes: [`源 id=${src.id}`, `路径=${src.local_path}`],
    };
  });

  // ── ① 整源扫描：program_candidate 档必须挡住垃圾行 ────────────────────────
  //
  // 先**独立**数盘上的文件（判据的另一半必须与 app 无关）。
  const diskAll = countFilesOnDisk(MATERIAL_ROOT);
  log(`盘上文件总数（独立计数）：${diskAll}`);

  let scanStats = null;
  await step("020", "source_scan：整源扫描后，program_candidate 档挡住程序目录内部", async () => {
    await ev("window.__HP_EV.length = 0");
    const taskId = await call("source_scan", { repoId: repo.id, sourceId, full: false });
    const done = await waitFor(
      async () => {
        const events = await ev(READ_EVENTS_EVAL);
        return events.find((e) => e.name === "scan:completed" || e.name === "scan:error");
      },
      { timeout: 1800000, interval: 1000, label: "scan:completed" },
    );
    await waitIdle("扫描收尾");
    const events = await ev(READ_EVENTS_EVAL);
    const progress = events.filter((e) => e.name === "scan:progress").length;
    const completed = events.find((e) => e.name === "scan:completed");
    const errored = events.find((e) => e.name === "scan:error");
    scanStats = fileStatsByType(repo.dbPath, sourceId);
    const rows = scanStats.total;
    const ratio = diskAll > 0 ? rows / diskAll : 0;
    return {
      status: done.ok && completed && !errored && rows > 0 && ratio < 0.5 ? "PASS" : "FAIL",
      evidence: {
        taskId,
        rows,
        diskFiles: diskAll,
        ratio: Number(ratio.toFixed(4)),
        byType: scanStats,
        payload: completed?.payload ?? null,
        error: errored?.payload ?? null,
        progressFrames: progress,
      },
      notes: [
        `建行 ${rows} 行 / 盘上 ${diskAll} 个文件 = ${(ratio * 100).toFixed(2)}%`,
        `按类型：${JSON.stringify(scanStats)}`,
        `进度帧 ${progress} 条`,
        errored ? `扫描报错：${JSON.stringify(errored.payload)}` : "扫描无报错",
      ],
    };
  });

  await step("021", "普通目录仍被完整索引（非程序目录不被误剪）", async () => {
    // `demo/爱丽丝的摇篮` 是普通目录（它自己不像程序：里面是子目录，没有 exe）。
    // 它的文本文件必须真的建了行 —— 否则"第三档误伤普通目录"。
    //
    // ⚠️ 2026-12-10（深度预算 3 → 6 之后）：这个目录**不再**是"普通目录"了——
    // 它的第 4 层 `AliceInCradle Win ver028/AliceInCradle_ver028` 带 Unity 指纹，
    // 在预算 6 内被扫描器**剪枝**（那一支内部一行都不建）。
    // 因此这里断言两件事：
    // ① `demo/爱丽丝的摇篮` **自己这一层**的文件仍然建了行（它不是候选 ⇒ 不被剪）；
    // ② 一个**真正普通**的目录（`ACT/SiNiSistar`：自己与 6 层内后代都不像程序）
    //    的文件也建了行 —— 这才是"第三档没有误伤普通目录"的正面证据。
    //
    // ① 之所以仍要留着：它是"**剪枝只剪那一支、不是剪掉整个游戏目录**"的证据。
    const under = fileStatsUnder(repo.dbPath, sourceId, ORDINARY_DIR);
    const disk = countMediaOnDisk(join(MATERIAL_ROOT, ...ORDINARY_DIR.split("/")));
    const indexed = under.total;
    const trulyOrdinary = fileStatsUnder(repo.dbPath, sourceId, ORDINARY_DIR_2);
    const trulyOrdinaryDisk = countMediaOnDisk(
      join(MATERIAL_ROOT, ...ORDINARY_DIR_2.split("/")),
    );
    // 盘上媒体文件远多于建行数是**正常的**（未知类型不索引），因此只断言"有行"。
    return {
      status: indexed > 0 && trulyOrdinary.total > 0 ? "PASS" : "FAIL",
      evidence: {
        dir: ORDINARY_DIR,
        indexed,
        byType: under,
        diskMedia: disk,
        trulyOrdinaryDir: ORDINARY_DIR_2,
        trulyOrdinaryIndexed: trulyOrdinary.total,
        trulyOrdinaryByType: trulyOrdinary,
        trulyOrdinaryDiskMedia: trulyOrdinaryDisk,
      },
      notes: [
        `${ORDINARY_DIR} 建成 ${indexed} 行（${JSON.stringify(under)}）`,
        `盘上媒体文件 ${disk.total} 个（未知类型不索引 ⇒ 建行数少于它是对的）`,
        `真正普通的目录 ${ORDINARY_DIR_2} 建成 ${trulyOrdinary.total} 行（${JSON.stringify(trulyOrdinary)}）`,
        `盘上媒体文件 ${trulyOrdinaryDisk.total} 个`,
      ],
    };
  });

  await step("022", "程序目录内部一行都没建（剪枝真的生效）", async () => {
    // 三个 demo 游戏的**内部**不该有任何索引行（它们是候选档）。
    // 判据是**内部零行**（代表行不算——它是 `program.register` 建的，不是扫描器建的）。
    //
    // 泄漏的证据要**逐条列出来**：泄漏的行是什么类型、在第几层，
    // 这样才能一眼看出"是深度预算不够、剪枝没够到"还是"别的成因"。
    const checks = ["demo/犬公主_alpha2.0_original", "demo/棘罪修女", "demo/夜幕之花_ver0.571_pc"].map(
      (p) => {
        const rows = rowsUnder(repo.dbPath, sourceId, p);
        const internal = rows.filter((r) => r.relative_path !== p);
        const disk = countFilesOnDisk(join(MATERIAL_ROOT, ...p.split("/")));
        // 泄漏行的深度分布（相对源根的段数）——**深的就是预算没够到**。
        const byDepth = {};
        for (const r of internal) {
          const d = r.relative_path.split("/").length;
          byDepth[d] = (byDepth[d] ?? 0) + 1;
        }
        const byType = {};
        for (const r of internal) byType[r.media_type] = (byType[r.media_type] ?? 0) + 1;
        return {
          path: p,
          rows: rows.length,
          internalRows: internal.length,
          diskFiles: disk,
          internalByDepth: byDepth,
          internalByType: byType,
          sample: internal.slice(0, 12).map((r) => r.relative_path),
        };
      },
    );
    const leaked = checks.filter((c) => c.internalRows > 0);
    return {
      status: leaked.length === 0 ? "PASS" : "FAIL",
      evidence: { checks },
      notes: [
        ...checks.map(
          (c) =>
            `${c.path}: 盘上 ${c.diskFiles} 文件 / 内部建行 ${c.internalRows}` +
            (c.internalRows
              ? `（深度分布 ${JSON.stringify(c.internalByDepth)}，类型 ${JSON.stringify(c.internalByType)}）`
              : ""),
        ),
        ...leaked.map((c) => `泄漏样本：${c.sample.slice(0, 5).join(" | ")}`),
      ],
    };
  });

  // ── ② 候选探测 ───────────────────────────────────────────────────────────
  let candidates = null;
  await step("030", "program_candidates：找到程序候选，且**恰好一条**终止事件", async () => {
    await ev("window.__HP_EV.length = 0");
    const t0 = Date.now();
    const data = await call("program_candidates", {
      repoId: repo.id,
      sourceId,
      dirPrefix: null,
    });
    const elapsed = Date.now() - t0;
    candidates = data.candidates;
    const events = await ev(READ_EVENTS_EVAL);
    const progress = events.filter((e) => e.name === "program:candidates:progress");
    const terminal = events.filter(
      (e) => e.name === "program:candidates:completed" || e.name === "program:candidates:error",
    );
    const demoCandidates = candidates.filter((c) => c.dirRelativePath.startsWith("demo/"));
    return {
      status: terminal.length === 1 && candidates.length > 0 ? "PASS" : "FAIL",
      evidence: {
        elapsedMs: elapsed,
        candidateCount: candidates.length,
        demoCandidateCount: demoCandidates.length,
        progressFrames: progress.length,
        terminalEvents: terminal.map((e) => ({ name: e.name, payload: e.payload })),
        demoCandidates: demoCandidates.map((c) => ({
          dir: c.dirRelativePath,
          rootKind: c.rootKind,
          evidence: c.evidence,
          exes: c.exeCandidates.map((e) => e.path),
          nested: c.nestedProgramHint,
        })),
      },
      notes: [
        `耗时 ${elapsed} ms，候选 ${candidates.length} 个（demo 子集 ${demoCandidates.length} 个）`,
        `进度帧 ${progress.length} 条`,
        `终止事件 ${terminal.length} 条：${terminal.map((e) => e.name).join(",")}`,
      ],
    };
  });

  await step("031", "demo 的 5 个游戏都在候选里（Unity / 黑名单 exe 的处理）", async () => {
    const wanted = [
      "demo/【电脑】我的电子羊女仆梦0.89",
      "demo/爱丽丝的摇篮",
      "demo/棘罪修女",
      "demo/犬公主_alpha2.0_original",
      "demo/夜幕之花_ver0.571_pc",
    ];
    const byDir = new Map(candidates.map((c) => [c.dirRelativePath, c]));
    // ── "命中"的**口径**：游戏目录**本身**，**或它的后代** ──
    //
    // 为什么不能只认"游戏目录本身"：程序根是由**磁盘上的 exe 与引擎指纹**决定的，
    // 而用户的心里是"游戏文件夹"。两者差一层是常态：
    //
    // - `demo/犬公主_alpha2.0_original` → exe 与指纹都在**这一层** ⇒ 根 = 游戏目录；
    // - `demo/棘罪修女` → exe 在 `ThornSin0.75`（带 Unity 指纹 ⇒ 指纹自带边界）⇒ 根 = 那一层；
    // - `demo/夜幕之花_ver0.571_pc` → exe 在 `NightBloomCN0571`（nw.js 指纹）⇒ 根 = 那一层；
    // - `demo/爱丽丝的摇篮` → exe 在 `AliceInCradle Win ver028/AliceInCradle_ver028`（Unity 指纹）。
    //
    // ⇒ **只有"整支都没有候选"才算缺**（那才是"程序没被认出来"的真缺陷）；
    // 根落在游戏目录**下面一层**不是缺陷，而是"用户登记的目录"与"引擎层"的天然差。
    // （登记入口是"用户指着哪一层就登记哪一层"，程序档案里还能改主 exe。）
    const matchOf = (game) => {
      if (byDir.has(game)) {
        return { dir: game, kind: "exact" };
      }
      // 后代里取**最浅**的那个（浅 = 更接近"游戏目录"的那一层）。
      const under = candidates
        .filter((c) => c.dirRelativePath.startsWith(`${game}/`))
        .map((c) => c.dirRelativePath)
        .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
      return under.length > 0 ? { dir: under[0], kind: "descendant" } : null;
    };
    const matchedBy = new Map(wanted.map((w) => [w, matchOf(w)]));
    const found = wanted.filter((w) => matchedBy.get(w) !== null);
    // 每个游戏命中它的**全部**候选（本体 + 全部后代）。
    //
    // 为什么全列：有些游戏有**好几条**候选（例如 `demo/棘罪修女` 同时有
    // `ThornSin0.75`（Unity 指纹 ⇒ 真正的游戏）与 `thornsin_cheat v0.75`
    // （破解器，父目录兜底档））——只报一条会让"到底认出了哪个"变成猜测。
    const allCandidatesOf = (game) =>
      candidates
        .filter((c) => c.dirRelativePath === game || c.dirRelativePath.startsWith(`${game}/`))
        .map((c) => ({
          dir: c.dirRelativePath,
          depth: relDepth(c.dirRelativePath),
          rootKind: c.rootKind,
          nested: c.nestedProgramHint,
          exes: c.exeCandidates.map((e) => e.path),
        }))
        .sort((a, b) => a.depth - b.depth || a.dir.localeCompare(b.dir));
    // 黑名单 exe 不得作为建议启动项。
    const blacklisted = new Set([
      "unitycrashhandler64.exe",
      "notification_helper.exe",
      "unitycrashhandler32.exe",
    ]);
    const blacklistedHits = [];
    for (const c of candidates) {
      for (const e of c.exeCandidates) {
        if (blacklisted.has(e.path.toLowerCase().split("/").pop())) {
          blacklistedHits.push(`${c.dirRelativePath} → ${e.path}`);
        }
      }
    }
    // ── 深度诊断 ──
    //
    // "某个游戏没进候选"只是**现象**，根因在"它的 exe 到底在第几层"：
    // 候选探测有**深度预算**（`CANDIDATE_MAX_DEPTH`，见
    // `apps/desktop/src-tauri/src/commands/program/candidates.rs`），
    // 超出预算的目录**根本不会被枚举**——于是既不是候选，扫描时也不被剪枝，
    // 它的内部文件就按普通媒体建了行。
    //
    // 因此对每个 demo 游戏报告：① 盘上 exe 所在目录的**真实深度**；
    // ② app 返回的候选根的**深度**；③ app 有没有给出**别的**（更深的）候选。
    const diskSurvey = surveyExeDirs(MATERIAL_ROOT);
    const demoDiskDirs = [...diskSurvey.entries()]
      .filter(([rel]) => rel.startsWith("demo/"))
      .map(([rel, info]) => ({ rel, ...info }));
    // **全局**深度分布：语料里含 exe 的目录按深度各有多少个。
    // 候选探测的深度预算（`CANDIDATE_MAX_DEPTH`）把它截在哪一层，
    // 这个分布一眼就能看出来（超预算的那部分既不是候选、也不被剪枝）。
    const depthDistribution = {};
    for (const [, info] of diskSurvey) {
      depthDistribution[info.depth] = (depthDistribution[info.depth] ?? 0) + 1;
    }
    const overBudget = [...diskSurvey.entries()].filter(([, info]) => info.depth > CANDIDATE_MAX_DEPTH);
    const depthByGame = wanted.map((w) => {
      const under = demoDiskDirs.filter((d) => d.rel === w || d.rel.startsWith(`${w}/`));
      const shallowest = under.reduce(
        (best, d) => (best === null || d.depth < best.depth ? d : best),
 null,
      );
      const candidate = byDir.get(w);
      const deeper = candidates
        .filter((c) => c.dirRelativePath.startsWith(`${w}/`))
        .map((c) => ({ dir: c.dirRelativePath, depth: relDepth(c.dirRelativePath) }));
      return {
        game: w,
        diskExeDirs: under.map((d) => ({
          dir: d.rel,
          depth: d.depth,
          exes: d.exes,
          fingerprints: d.fingerprints,
        })),
        diskMinDepth: shallowest?.depth ?? null,
        appCandidate: candidate
          ? {
              dir: candidate.dirRelativePath,
              depth: relDepth(candidate.dirRelativePath),
              rootKind: candidate.rootKind,
              nested: candidate.nestedProgramHint,
              exes: candidate.exeCandidates.map((e) => e.path),
            }
          : null,
        appDeeperCandidates: deeper,
      };
    });
    return {
      status: found.length === wanted.length && blacklistedHits.length === 0 ? "PASS" : "FAIL",
      evidence: {
        found,
        missing: wanted.filter((w) => matchedBy.get(w) === null),
        // 每个游戏**由哪一条候选**命中（本体还是后代）与那条候选的判定依据。
        matchedBy: Object.fromEntries(
          wanted.map((w) => {
            const m = matchedBy.get(w);
            if (!m) return [w, null];
            const c = byDir.get(m.dir);
            return [
              w,
              {
                dir: m.dir,
                kind: m.kind,
                depth: relDepth(m.dir),
                rootKind: c?.rootKind ?? null,
                nested: c?.nestedProgramHint ?? null,
                exes: (c?.exeCandidates ?? []).map((e) => e.path),
                // 该游戏名下的**全部**候选（本体 + 全部后代）。
                allCandidates: allCandidatesOf(w),
              },
            ];
          }),
        ),
        blacklistedHits,
        depthByGame,
        depthDistribution,
        candidateMaxDepth: CANDIDATE_MAX_DEPTH,
        overBudgetDirs: overBudget.map(([rel, info]) => ({ dir: rel, depth: info.depth, exes: info.exes })),
        overBudgetCount: overBudget.length,
        demoDiskDirs: demoDiskDirs.map((d) => ({ dir: d.rel, depth: d.depth, exes: d.exes })),
        demoDetail: wanted.map((w) => {
          const c = byDir.get(w);
          return c
            ? {
                dir: c.dirRelativePath,
                rootKind: c.rootKind,
                evidence: c.evidence,
                exes: c.exeCandidates.map((e) => e.path),
                nested: c.nestedProgramHint,
              }
            : { dir: w, missing: true };
        }),
      },
      notes: [
        `命中 ${found.length}/${wanted.length}：${found.join(" | ")}`,
        ...wanted.map((w) => {
          const m = matchedBy.get(w);
          if (!m) return `未命中：${w}（整支都没有候选）`;
          const c = byDir.get(m.dir);
          const all = allCandidatesOf(w);
          return (
            `${w} ⇒ 命中 ${m.dir}` +
            `（${m.kind === "exact" ? "本体" : "后代"}，第 ${relDepth(m.dir)} 层，` +
            `rootKind=${c?.rootKind ?? "?"}` +
            `${c?.nestedProgramHint ? `，引擎层提示=${c.nestedProgramHint}` : ""}）` +
            (all.length > 1
              ? `；该游戏名下共 ${all.length} 条候选：${all
                  .map((x) => `${x.dir}（${x.depth} 层/${x.rootKind}）`)
                  .join("、")}`
              : "")
          );
        }),
        blacklistedHits.length ? `黑名单 exe 泄漏：${blacklistedHits.join(", ")}` : "黑名单 exe 未出现在建议启动项里",
        ...depthByGame.map(
          (d) =>
            `${d.game}: 盘上 exe 最浅在第 ${d.diskMinDepth} 层；app 候选 = ` +
            (d.appCandidate ? `第 ${d.appCandidate.depth} 层（${d.appCandidate.rootKind}）` : "无") +
            (d.appDeeperCandidates.length
              ? `；另有更深候选 ${d.appDeeperCandidates.map((c) => `${c.dir}（${c.depth} 层）`).join(", ")}`
              : ""),
        ),
        `语料里含 exe 的目录按深度分布：${JSON.stringify(depthDistribution)}`,
        `深度 > ${CANDIDATE_MAX_DEPTH}（预算）的有 ${overBudget.length} 个 ⇒ 它们既不是候选、也不被剪枝`,
      ],
    };
  });

  await step("032", "程序根落在哪一层：app 返回的 vs 磁盘实际的（**如实记录**）", async () => {
    // 判据只有一条：**磁盘上 exe 到底在第几层**，以及那一层有没有引擎指纹。
    // app 的规则（`hp-core::program_probe::resolve_program_root`）：
    //   ① exe 所在层带引擎指纹 ⇒ 它自己就是程序根；
    //   ② 父目录是"程序集合"（≥2 个像程序的子目录）⇒ exe 所在层是程序根；
    //   ③ 否则父目录是程序根，exe 那层作为 `nested_program_hint` 下沉。
    //
    // 这里**独立**到盘上找 exe（不信任 app 的枚举），再和 app 的返回逐条对照。
    const byDir = new Map(candidates.map((c) => [c.dirRelativePath, c]));
    const diskSurvey = surveyExeDirs(MATERIAL_ROOT);
    const detail = wanted2DemoDirs().map((rel) => {
      // 盘上这个游戏（含它的子目录）里所有含 exe 的目录。
      const diskDirs = [...diskSurvey.entries()]
        .filter(([r]) => r === rel || r.startsWith(`${rel}/`))
        .map(([r, info]) => ({ dir: r, depth: info.depth, exes: info.exes, fingerprints: info.fingerprints }));
      // app 给这个游戏的**全部**候选（本体 + 后代）。
      //
      // 为什么全看：程序根常常落在游戏目录**下面一层**（exe 与引擎指纹在那儿），
      // 只看本体会把"程序根确实被认出来了"误报成"未命中"。
      const appCandidates = candidates
        .filter((c) => c.dirRelativePath === rel || c.dirRelativePath.startsWith(`${rel}/`))
        .map((c) => ({
          dir: c.dirRelativePath,
          depth: relDepth(c.dirRelativePath),
          rootKind: c.rootKind,
          nested: c.nestedProgramHint,
          exes: c.exeCandidates.map((e) => e.path),
        }))
        .sort((a, b) => a.depth - b.depth || a.dir.localeCompare(b.dir));
      return {
        rel,
        disk: diskDirs,
        app: appCandidates.length > 0 ? appCandidates[0] : null,
        appCandidates,
      };
    });
    // 逐条对照：app 给的程序根必须是"含 exe 的那一层"或"它的父目录"，且与磁盘一致。
    //
    // 对**每一条**候选都查（不只本体那条）：候选的 exe 路径是**相对程序根**的，
    // 拼回去之后必须指向盘上真实存在的目录——否则 app 就是报了一个不存在的 exe。
    const mismatches = [];
    for (const d of detail) {
      if (d.disk.length === 0) continue;
      const diskExeDirs = new Set(d.disk.map((e) => e.dir));
      for (const app of d.appCandidates) {
        const appExeDirs = new Set(
          // `app.exes` 里已经是**字符串**（相对程序根的路径），不是对象。
          app.exes.map((e) => {
            const parts = e.split("/");
            parts.pop();
            return parts.length === 0 ? app.dir : `${app.dir}/${parts.join("/")}`;
          }),
        );
        for (const dir of appExeDirs) {
          if (!diskExeDirs.has(dir)) {
            mismatches.push(`${app.dir}: app 说 exe 在 ${dir}，盘上没有`);
          }
        }
      }
    }
    return {
      status: mismatches.length === 0 ? "PASS" : "FAIL",
      evidence: { detail, mismatches },
      notes: [
        ...detail.map(
          (d) =>
            `${d.rel}: 盘上 exe 目录 = ${d.disk.map((e) => `${e.dir}（${e.depth} 层，${e.exes.join("/")}）`).join(", ") || "（无）"}` +
            `；app = ${
              d.appCandidates.length > 0
                ? d.appCandidates
                    .map(
                      (a) =>
                        `${a.dir}（${a.depth} 层，rootKind=${a.rootKind}${a.nested ? `，引擎层=${a.nested}` : ""}，exe=${a.exes.join(",")}）`,
                    )
                    .join("；")
                : "未命中"
            }`,
        ),
        mismatches.length ? `不一致 ${mismatches.length} 处` : "app 返回与磁盘布局一致",
      ],
    };
  });

  // ── ③ 登记一个程序 ───────────────────────────────────────────────────────
  const programFileId = { value: null };
  await step("040", "program_register：登记一个程序目录", async () => {
    const res = await call("program_register", {
      repoId: repo.id,
      args: {
        sourceId,
        dirRelativePath: PROGRAM_DIR,
        exeRelativePath: null,
        name: null,
      },
    });
    // **应答体是 snake_case**（`hp-dto` 的 `ProgramRegisterResult` 没有
    // `#[serde(rename_all = "camelCase")]` ⇒ 序列化出来就是 `file_id`）。
    // 生成的 TS 类型也是 `file_id`（`packages/shared-types/src/ProgramRegisterResult.ts`）。
    // **只有命令入参是 camelCase**（Tauri v2 自动映射命令参数）。
    programFileId.value = res.file_id;
    const rows = programRows(repo.dbPath, sourceId);
    const mine = rows.find((r) => r.id === res.file_id);
    return {
      status: res.created && mine ? "PASS" : "FAIL",
      evidence: { fileId: res.file_id, created: res.created, programRow: mine ?? null },
      notes: [`fileId=${res.file_id}`, `created=${res.created}`, `库里的程序行：${JSON.stringify(mine ?? null)}`],
    };
  });

  await step("041", "program_list / program_get：登记后查得到", async () => {
    const list = await call("program_list", { repoId: repo.id, cursor: null, limit: 500 });
    const item = list.items.find((i) => i.file_id === programFileId.value);
    const detail = await call("program_get", { repoId: repo.id, fileId: programFileId.value });
    // **诊断**：`program_list` 到底返回了什么？
    //
    // `program_list` 走 `db.query_files(… media_types: &[MediaType::Program] …)`，
    // 而 `query_files` 的 SQL 只有 **image / video / audio / text / pdf** 五个固定旗标
    // （`crates/hp-repo/src/file_repo.rs:650-654`）——**没有 `program` 那一档**。
    // 于是 `media_types = [Program]` 落成"五个旗标全 0" ⇒ 命中 SQL 里
    // `(?2=0 AND ?3=0 AND ?4=0 AND ?5=0 AND ?6=0)` 那一支 ⇒ **不筛媒体类型**，
    // 返回的是**整个仓库的媒体行**（不是程序行）。
    //
    // 因此这里报告：返回条数、里面**真正是程序行的**有几条、
    // 以及前几条的路径（一眼看出"这是媒体文件不是程序"）。
    const programRowsInList = list.items.filter(
      (i) => i.dir_relative_path === PROGRAM_DIR || i.dir_relative_path?.includes("/"),
    );
    const detailOk = detail?.item?.file_id === programFileId.value;
    return {
      status: item && detailOk ? "PASS" : "FAIL",
      evidence: {
        listCount: list.items.length,
        nextCursor: list.nextCursor ?? null,
        itemFound: !!item,
        detailOk,
        samplePaths: list.items.slice(0, 6).map((i) => i.dir_relative_path),
        programRowsInList: programRowsInList.length,
        item,
        detail,
      },
      notes: [
        `program_list 返回 ${list.items.length} 条，nextCursor=${list.nextCursor ?? "null"}`,
        `其中含登记目标的条目：${item ? "有" : "**没有**"}`,
        `前几条路径：${list.items.slice(0, 3).map((i) => i.dir_relative_path).join(" | ")}`,
        `program_get 返回的档案：${detail?.item?.name ?? "（无）"} / ${detail?.item?.dir_relative_path ?? ""}`,
        list.items.length > 0 &&
        !list.items.some((i) => i.dir_relative_path === PROGRAM_DIR) &&
        list.items[0]?.dir_relative_path?.includes(".")
          ? "⚠ 返回的像是**媒体文件**而不是程序行（`query_files` 没有 `program` 旗标）"
          : "",
      ],
    };
  });

  await step("042", "source_tree（**刚登记、内部还没行**）：程序目录节点在不在树里", async () => {
    const tree = await call("source_tree", { repoId: repo.id });
    // `SourceTreeNode` 是**桥接层自己的结构体**（`commands/source.rs`），
    // 没有 `rename_all` ⇒ 字段也是 snake_case（`source_id` / `is_program` / …）。
    const src = tree.find((n) => n.source_id === sourceId);
    const flat = [];
    const walk = (nodes) => {
      for (const n of nodes) {
        flat.push(n);
        walk(n.children ?? []);
      }
    };
    walk(src?.children ?? []);
    const hit = flat.find((n) => n.relative_path === PROGRAM_DIR);
    const ordinary = flat.find((n) => n.relative_path === ORDINARY_DIR);
    // ── 诊断：程序目录**自己**的节点为什么可能不在树里 ──
    //
    // `source_tree` 的树是 `build_source_tree(list_relative_paths_by_source(…))`
    // 建出来的，而 `build_source_tree` 把每一行的**最后一段当文件名**、
    // 前面的段当目录链（`crates/hp-repo/src/source_tree.rs:56-71`）。
    //
    // 程序代表行的 `relative_path` **就是程序根目录本身**
    // （`demo/犬公主_alpha2.0_original`）⇒ 它的"目录链"只有 `[demo]`，
    // 目录节点 `demo/犬公主_alpha2.0_original` **根本不会被建出来**。
    //
    // ⇒ 程序目录**只有在它内部有索引行时**才作为节点出现在树里。
    // 而"程序目录内部一行都不建"正是 D263 的设计（不递归、不建行）——
    // 于是**刚登记、还没按需扫描的程序目录在树里没有节点**，
    // 用户右键它拿不到「取消登记」。
    //
    // 这里因此分两段验（042 在按需扫描**之前**，054 在**之后**）：
    // ① 登记**之后**（内部还没行）：节点**应该**在（用户要能右键它「取消登记」）——
    //    若不在，就是上面那条成因。
    // ② 按需扫描**之后**（内部有行了）：节点在，且 `is_program = true`。
    const programRoots = programRows(repo.dbPath, sourceId).map((r) => r.relative_path);
    const programNodes = flat.filter((n) => n.is_program);
    return {
      status:
        hit?.is_program === true &&
        hit?.program_file_id === programFileId.value &&
        ordinary?.is_program === false
          ? "PASS"
          : "FAIL",
      evidence: {
        programNode: hit ?? null,
        ordinaryNode: ordinary ?? null,
        sourceRootIsProgram: src?.is_program ?? null,
        totalNodes: flat.length,
        registeredProgramRoots: programRoots,
        programNodes: programNodes.map((n) => ({
          rel: n.relative_path,
          fileId: n.program_file_id,
        })),
        registeredButMissingFromTree: programRoots.filter(
          (r) => !programNodes.some((n) => n.relative_path === r),
        ),
      },
      notes: [
        `${PROGRAM_DIR}: is_program=${hit?.is_program} program_file_id=${hit?.program_file_id}`,
        `${ORDINARY_DIR}: is_program=${ordinary?.is_program}`,
        `源根 is_program=${src?.is_program}（恒为 false）`,
        `已登记的程序根：${JSON.stringify(programRoots)}`,
        `树里 is_program=true 的节点：${programNodes.length} 个`,
        programRoots.filter((r) => !programNodes.some((n) => n.relative_path === r)).length
          ? `⚠ 已登记但**树里没有节点**：${programRoots
              .filter((r) => !programNodes.some((n) => n.relative_path === r))
              .join(", ")}`
          : "已登记的程序根都在树里",
      ],
    };
  });

  await step("043", "登记没有给程序目录内部建行（换档不重扫）", async () => {
    const under = fileStatsUnder(repo.dbPath, sourceId, PROGRAM_DIR);
    const rows = rowsUnder(repo.dbPath, sourceId, PROGRAM_DIR);
    // 登记后程序根本身有一条代表行（media_type='program'），它的内部不该有别的行。
    const internal = rows.filter((r) => r.relative_path !== PROGRAM_DIR);
    return {
      status: internal.length === 0 ? "PASS" : "FAIL",
      evidence: { rows: rows.length, internal: internal.length, sample: internal.slice(0, 10) },
      notes: [
        `${PROGRAM_DIR} 下共 ${rows.length} 行（代表行 ${rows.length - internal.length} + 内部 ${internal.length}）`,
        internal.length ? `内部泄漏：${internal.slice(0, 5).map((r) => r.relative_path).join(", ")}` : "内部零行",
      ],
    };
  });

  // ── ④-bis 新加的一步：刚登记、还没按需扫描的那**一段窗口** ───────────────
  //
  // 042 验的是"登记之后 `source_tree` 有没有这个节点"（后端口径），
  // 054 验的是"按需扫描**之后**"（后端口径）。
  // 两者之间那**一段窗口**——"刚登记、内部还没行、也还没扫过"——此前**没有节点**
  // （缺陷 ③：`build_source_tree` 把程序根当文件处理 ⇒ 树里根本没有那个目录节点），
  // 用户右键它拿不到「取消登记」。
  //
  // 这一步因此走**真实 DOM**：登记**之后、任何按需扫描之前**，在源面板上右键
  // 那个程序目录，菜单必须是程序那一档（扫描媒体 / 扫描文档 / 扫描全量 / 取消登记），
  // **且没有**「排除」。
  //
  // ## 为什么"零内部行"是这里的关键证据
  //
  // 程序目录在树里的节点，**只可能**来自"程序根被建成目录节点"这一条修法——
  // 因为树是从 `files.relative_path` 建出来的，而程序目录**自己那一层没有任何索引行**
  // （内部被剪枝，代表行是 `media_type='program'` 的那一条）。
  // 因此这里先断言"内部零行"，再断言"节点在"——两者合起来才是缺陷 ③ 的判决书：
  // 修之前，内部零行 ⇒ 树里**没有**这个节点。
  await step("045", "刚登记、未按需扫描：程序目录在树里是节点 + **真实 DOM** 菜单分档", async () => {
    // 助手（激活面板 / 找节点 / 右键 / 读菜单 / 点菜单项）是页面内共享的那一份。
    if (!(await ev(DOM_HELPERS_READY))) {
      const injected = await ev(DOM_HELPERS_EVAL);
      if (!injected?.ok) {
        return { status: "FAIL", evidence: { injected }, notes: ["DOM 助手注入失败"] };
      }
    }
    // ① 后端口径：这个程序目录**自己那层**没有索引行（内部被剪枝）。
    const internal = rowsUnder(repo.dbPath, sourceId, PROGRAM_DIR).filter(
      (r) => r.relative_path !== PROGRAM_DIR,
    );
    const programRow = programRows(repo.dbPath, sourceId).find(
      (r) => r.id === programFileId.value,
    );
    // ② 后端口径：树里它**成了节点**，且带程序标记。
    const tree = await call("source_tree", { repoId: repo.id });
    const src = tree.find((n) => n.source_id === sourceId);
    const flat = [];
    const walk = (nodes) => {
      for (const n of nodes) {
        flat.push(n);
        walk(n.children ?? []);
      }
    };
    walk(src?.children ?? []);
    const hit = flat.find((n) => n.relative_path === PROGRAM_DIR);
    const nodeOk =
      internal.length === 0 &&
      hit?.is_program === true &&
      typeof hit?.program_file_id === "string" &&
      hit.program_file_id.length > 0 &&
      hit.program_file_id === programFileId.value;
    // ③ 让**前端**重读目录树。
    //
    // 为什么需要这一步：后端命令 `program.register` **不发事件**（它没有 `AppHandle`），
    // 因此 webview 里的源面板**不会**自动重读——它只在 `app.refresh()` 时重读
    // （`SourcePanel.tsx` 的 `useEffect(…, [load, app.refreshKey])`）。
    // 于是"后端已登记、前端还拿着旧树"正是产品里会出现的中间态，
    // 这一步要验的却是**登记之后**的最终态 ⇒ 必须让前端重读一次。
    //
    // 用的���产品自己的 `repo.changed` 事件（`AppUiApp.tsx` 的处理器会 `refresh()`）——
    // 产品的仓库切换 / 新建对话框走的正是这条路径（`emitHp("repo.changed", …)`）。
    const refresh = await ev(`(async () => {
      const internals = window.__TAURI_INTERNALS__;
      try {
        await internals.invoke("plugin:event|emit", {
          event: "repo:changed",
          payload: { repoId: ${JSON.stringify(repo.id)} },
        });
        await new Promise((r) => setTimeout(r, 2500));
        return { ok: true, via: "repo:changed" };
      } catch (error) {
        return { ok: false, error: String(error) };
      }
    })()`);
    // ④ 真实 DOM：激活源面板 → 找到那个节点 → 右键 → 读菜单。
    const dom = await ev(`(async () => {
      const { activateSources, readMenu } = window.__HP_DOM;
      const activated = await activateSources();
      if (!activated) {
        return { ok: false, reason: '源面板未激活', tabs: Array.from(document.querySelectorAll('.dv-tab')).map((t) => (t.textContent || '').trim()) };
      }
      const menu = await readMenu(${JSON.stringify(PROGRAM_DIR_NAME)});
      return { ok: true, menu };
    })()`);
    const items = dom?.menu?.items ?? [];
    const has = (needle) => items.some((t) => t.includes(needle));
    const menuOk =
      dom?.menu?.ok === true &&
      has("扫描媒体") &&
      has("扫描文档") &&
      has("扫描全量") &&
      has("取消登记") &&
      !has("排除");
    return {
      status: nodeOk && menuOk ? "PASS" : "FAIL",
      evidence: {
        internalRows: internal.length,
        programRow: programRow ?? null,
        programNode: hit ?? null,
        refresh,
        menuItems: items,
        menuRaw: dom?.menu ?? null,
        totalNodes: flat.length,
      },
      notes: [
        `${PROGRAM_DIR} 的**内部**索引行 ${internal.length} 条（= 0 ⇒ 它的节点只能来自"程序根建成目录节点"）`,
        `树里的节点：${hit ? `is_program=${hit.is_program} program_file_id=${hit.program_file_id}` : "**没有节点**"}`,
        `程序行的 id=${programRow?.id ?? "（库里没有）"}（期望与节点的 program_file_id 相同）`,
        `前端重读：${refresh?.ok ? `走 ${refresh.via}` : `**失败**（${refresh?.error ?? "?"}）`}`,
        `真实 DOM 菜单：${JSON.stringify(items)}`,
        `分档：${menuOk ? "正确（程序那一档，且没有「排除」）" : "**不符**"}`,
      ],
    };
  });

  // ── ④ 按需扫描：media / document / all ───────────────────────────────────
  await step("050", "program_scoped_scan（media）：媒体行建起来，文档行不建", async () => {
    await ev("window.__HP_EV.length = 0");
    const res = await call("program_scoped_scan", {
      repoId: repo.id,
      sourceId,
      args: { dirRelativePath: PROGRAM_DIR, scope: "media" },
    });
    await waitIdle("按需扫描收尾");
    const events = await ev(READ_EVENTS_EVAL);
    const terminal = events.filter(
      (e) => e.name === "program:scan:completed" || e.name === "program:scan:error",
    );
    const under = fileStatsUnder(repo.dbPath, sourceId, PROGRAM_DIR);
    const internal = rowsUnder(repo.dbPath, sourceId, PROGRAM_DIR).filter(
      (r) => r.relative_path !== PROGRAM_DIR,
    );
    const media = (under.image ?? 0) + (under.video ?? 0) + (under.audio ?? 0);
    const doc = (under.text ?? 0) + (under.pdf ?? 0);
    return {
      status: media > 0 && doc === 0 && terminal.length === 1 ? "PASS" : "FAIL",
      evidence: { result: res, byType: under, media, doc, terminalEvents: terminal.map((e) => e.name) },
      notes: [
        `命令返回：${JSON.stringify(res)}`,
        `媒体行 ${media}（图 ${under.image ?? 0} / 视频 ${under.video ?? 0} / 音频 ${under.audio ?? 0}），文档行 ${doc}`,
        `终止事件 ${terminal.length} 条`,
      ],
    };
  });

  await step("051", "program_scoped_scan（document）：文档行补上，媒体行仍在", async () => {
    const res = await call("program_scoped_scan", {
      repoId: repo.id,
      sourceId,
      args: { dirRelativePath: PROGRAM_DIR, scope: "document" },
    });
    await waitIdle("按需扫描收尾");
    const under = fileStatsUnder(repo.dbPath, sourceId, PROGRAM_DIR);
    const media = (under.image ?? 0) + (under.video ?? 0) + (under.audio ?? 0);
    const doc = (under.text ?? 0) + (under.pdf ?? 0);
    const scope = programRows(repo.dbPath, sourceId).find((r) => r.id === programFileId.value)?.scan_scope;
    return {
      status: doc > 0 && media > 0 && scope === "document" ? "PASS" : "FAIL",
      evidence: { result: res, byType: under, media, doc, scanScope: scope },
      notes: [
        `媒体行 ${media}，文档行 ${doc}（text=${under.text ?? 0} pdf=${under.pdf ?? 0}）`,
        `programs.scan_scope=${scope}（期望 "document"）`,
      ],
    };
  });

  await step("052", "program_scoped_scan（all）：两类都在", async () => {
    const res = await call("program_scoped_scan", {
      repoId: repo.id,
      sourceId,
      args: { dirRelativePath: PROGRAM_DIR, scope: "all" },
    });
    await waitIdle("按需扫描收尾");
    const under = fileStatsUnder(repo.dbPath, sourceId, PROGRAM_DIR);
    const media = (under.image ?? 0) + (under.video ?? 0) + (under.audio ?? 0);
    const doc = (under.text ?? 0) + (under.pdf ?? 0);
    const scope = programRows(repo.dbPath, sourceId).find((r) => r.id === programFileId.value)?.scan_scope;
    return {
      status: media > 0 && doc > 0 && scope === "all" ? "PASS" : "FAIL",
      evidence: { result: res, byType: under, media, doc, scanScope: scope },
      notes: [`媒体行 ${media}，文档行 ${doc}`, `programs.scan_scope=${scope}（期望 "all"）`],
    };
  });

  await step("053", "**安全属性**：按需扫描不得删掉被范围过滤掉的行", async () => {
    // 做法：先「扫描媒体」（只建媒体行），再直接往库里插一条**非媒体**行的
    // 测试行（dev 包数据是一次性的），然后「扫描媒体」再来一遍——
    // 若按需扫描会删行，这条测试行会消失。
    //
    // 插入用**不存在的相对路径**（`__hp_verify_scope_row__.txt`）：
    // 它不在盘上，因此"缺失检测"那一路也不该碰它（按需扫描根本不做缺失检测）。
    const probeRel = `${PROGRAM_DIR}/__hp_verify_scope_row__.txt`;
    const db = new DatabaseSync(repo.dbPath);
    let insertedId = null;
    try {
      db.prepare(
        `insert into files (id, source_id, relative_path, media_type, content_hash,
             content_hash_algo, content_hash_algo_version, perceptual_hash, perceptual_hash_algo,
             perceptual_hash_algo_version, size, mtime, scan_time, verify_status, thumb_status,
             missing_status, media_info_json, subtype, width, height, index_only)
         values (?1, ?2, ?3, 'text', null, null, null, null, null, null, 123, '0',
             '2026-01-01T00:00:00Z', 'ok', 0, 0, null, null, null, null, 0)`,
      ).run(`hp-verify-${Date.now()}`, sourceId, probeRel);
      insertedId = db
        .prepare("select id from files where source_id = ?1 and relative_path = ?2")
        .get(sourceId, probeRel).id;
    } finally {
      db.close();
    }
    const before = rowsUnder(repo.dbPath, sourceId, PROGRAM_DIR).filter(
      (r) => r.relative_path === probeRel,
    ).length;

    // 再扫一次「扫描媒体」——它**不该**动这条非媒体行。
    const res = await call("program_scoped_scan", {
      repoId: repo.id,
      sourceId,
      args: { dirRelativePath: PROGRAM_DIR, scope: "media" },
    });
    await waitIdle("按需扫描收尾");
    const after = rowsUnder(repo.dbPath, sourceId, PROGRAM_DIR).filter(
      (r) => r.relative_path === probeRel,
    ).length;

    // 清理：把测试行删掉（dev 包数据可弃，但别留脏行给后面的步骤）。
    const cleanupDb = new DatabaseSync(repo.dbPath);
    try {
      cleanupDb.prepare("delete from files where id = ?1").run(insertedId);
    } finally {
      cleanupDb.close();
    }

    return {
      status: before === 1 && after === 1 ? "PASS" : "FAIL",
      evidence: { probeRel, before, after, result: res },
      notes: [
        `扫描前测试行在库：${before === 1 ? "是" : "否"}`,
        `扫描后测试行仍在：${after === 1 ? "是" : "否"}（被删了 ⇒ 违反"不删任何行"）`,
      ],
    };
  });

  await step("054", "source_tree（按需扫描**之后**）：程序目录节点带 is_program / program_file_id", async () => {
    // 042 验的是"刚登记、内部还没行"；这里验的是"按需扫描过、内部有行了"。
    //
    // 两者合起来才能说清 `is_program` 这套标记的**真实边界**：
    // 标记本身（`is_program` / `program_file_id`）由 `program_root_entries` 给出，
    // 判据是"已登记程序根的前缀"——**与扫描器剪枝判据逐字一致**；
    // 但**节点本身**要不要出现在树里，取决于该目录下**有没有索引行**
    // （`build_source_tree` 只从 `files.relative_path` 建树）。
    const tree = await call("source_tree", { repoId: repo.id });
    const src = tree.find((n) => n.source_id === sourceId);
    const flat = [];
    const walk = (nodes) => {
      for (const n of nodes) {
        flat.push(n);
        walk(n.children ?? []);
      }
    };
    walk(src?.children ?? []);
    const hit = flat.find((n) => n.relative_path === PROGRAM_DIR);
    const ordinary = flat.find((n) => n.relative_path === ORDINARY_DIR);
    const programNodes = flat.filter((n) => n.is_program);
    // 程序目录的**后代**也应当带同一个 `program_file_id`（前端据此不必再查库）。
    const descendants = flat.filter((n) => n.relative_path?.startsWith(`${PROGRAM_DIR}/`));
    const descendantsOk = descendants.every(
      (n) => n.is_program === true && n.program_file_id === programFileId.value,
    );
    return {
      status:
        hit?.is_program === true &&
        hit?.program_file_id === programFileId.value &&
        ordinary?.is_program === false &&
        descendantsOk
          ? "PASS"
          : "FAIL",
      evidence: {
        programNode: hit ?? null,
        ordinaryNode: ordinary
          ? { relative_path: ordinary.relative_path, is_program: ordinary.is_program }
          : null,
        programNodeCount: programNodes.length,
        descendantCount: descendants.length,
        descendantsOk,
      },
      notes: [
        `${PROGRAM_DIR}: is_program=${hit?.is_program} program_file_id=${hit?.program_file_id}`,
        `${ORDINARY_DIR}: is_program=${ordinary?.is_program}`,
        `程序目录的后代节点 ${descendants.length} 个，全部带同一个 program_file_id：${descendantsOk}`,
      ],
    };
  });

  // ── ⑤ 右键菜单（真实 DOM）─────────────────────────────────────────────────
  await step("060", "源面板右键菜单（**真实 DOM**）：程序目录 vs 普通目录两档", async () => {
    // 走真实 DOM：打开源面板 → 找到目标目录节点 → 派发真实的 `contextmenu`
    // → 读 `.context-menu .menu-item` 的文案。
    //
    // 之所以不只依赖纯函数：纯函数（`sourceMenu.ts`）只决定"程序那一组"，
    // 而**「排除」出不出现**是在 `SourcePanel.tsx` 里按 `!menu.isProgram` 判的——
    // 那一段只有真实 DOM 才验得到。
    //
    // DOM 助手（激活面板 / 找节点 / 右键 / 读菜单）是**页面内共享**的那一份，
    // 与新增的"刚登记、未扫描"那一步走同一段代码。
    const helpersReady = await ev(DOM_HELPERS_READY);
    if (!helpersReady) {
      const injected = await ev(DOM_HELPERS_EVAL);
      if (!injected?.ok) {
        return { status: "FAIL", evidence: { injected }, notes: ["DOM 助手注入失败"] };
      }
    }
    const out = await ev(`(async () => {
      const { activateSources, readMenu } = window.__HP_DOM;
      const activated = await activateSources();
      if (!activated) {
        return { ok: false, reason: '源面板未激活', tabs: Array.from(document.querySelectorAll('.dv-tab')).map((t) => (t.textContent || '').trim()) };
      }
      const programMenu = await readMenu(${JSON.stringify(PROGRAM_DIR_NAME)});
      const ordinaryMenu = await readMenu(${JSON.stringify(ORDINARY_DIR_NAME)});
      return { ok: true, programMenu, ordinaryMenu };
    })()`);

    const programItems = out?.programMenu?.items ?? [];
    const ordinaryItems = out?.ordinaryMenu?.items ?? [];
    const has = (items, needle) => items.some((t) => t.includes(needle));

    const programOk =
      has(programItems, "扫描媒体") &&
      has(programItems, "扫描文档") &&
      has(programItems, "扫描全量") &&
      has(programItems, "取消登记") &&
      !has(programItems, "排除") &&
      !has(programItems, "登记为程序");
    const ordinaryOk =
      has(ordinaryItems, "登记为程序") &&
      has(ordinaryItems, "排除") &&
      !has(ordinaryItems, "扫描媒体") &&
      !has(ordinaryItems, "扫描文档") &&
      !has(ordinaryItems, "扫描全量") &&
      !has(ordinaryItems, "取消登记");

    return {
      status: programOk && ordinaryOk ? "PASS" : "FAIL",
      evidence: { programItems, ordinaryItems, raw: out },
      notes: [
        `程序目录菜单：${JSON.stringify(programItems)}`,
        `普通目录菜单：${JSON.stringify(ordinaryItems)}`,
        `程序目录：${programOk ? "分档正确" : "分档不符"}；普通目录：${ordinaryOk ? "分档正确" : "分档不符"}`,
      ],
    };
  });

  await step("061", "右键菜单的纯函数口径（与真实 DOM 交叉对账）", async () => {
    // 纯函数是**同一套判据的另一半**（`sourceMenu.ts` 决定"程序那一组"）。
    // DOM 验的是"整张菜单"，纯函数验的是"分档判据本身"，两边互为对照。
    const mod = await import(
      pathToFileURL(join(ROOT, "apps/desktop/src/app_ui/panels/sourceMenu.ts")).href
    );
    const programKind = mod.sourceMenuKind({ relativePath: PROGRAM_DIR, isProgram: true });
    const ordinaryKind = mod.sourceMenuKind({ relativePath: ORDINARY_DIR, isProgram: false });
    const rootKind = mod.sourceMenuKind({ relativePath: null, isProgram: false });
    const programItems = mod.programMenuItems(programKind).map((i) => i.key);
    const ordinaryItems = mod.programMenuItems(ordinaryKind).map((i) => i.key);
    const rootItems = mod.programMenuItems(rootKind).map((i) => i.key);
    const ok =
      programKind === "programDir" &&
      ordinaryKind === "ordinaryDir" &&
      rootKind === "sourceRoot" &&
      programItems.join(",") === "source.scanMedia,source.scanDocument,source.scanAll,source.unregisterProgram" &&
      ordinaryItems.join(",") === "source.registerProgram" &&
      rootItems.length === 0;
    return {
      status: ok ? "PASS" : "FAIL",
      evidence: { programKind, ordinaryKind, rootKind, programItems, ordinaryItems, rootItems },
      notes: [
        `程序档 ${programKind} → ${programItems.join(", ")}`,
        `普通档 ${ordinaryKind} → ${ordinaryItems.join(", ")}`,
        `源根档 ${rootKind} → ${rootItems.length} 项`,
      ],
    };
  });

  // ── ⑥ 候选探测的性能与终止事件 ────────────────────────────────────────────
  await step("070", "候选探测不冻界面：耗时 + 进度帧 + **恰好一条**终止事件", async () => {
    await ev("window.__HP_EV.length = 0");
    const t0 = Date.now();
    const data = await call("program_candidates", {
      repoId: repo.id,
      sourceId,
      dirPrefix: null,
    });
    const elapsed = Date.now() - t0;
    const events = await ev(READ_EVENTS_EVAL);
    const progress = events.filter((e) => e.name === "program:candidates:progress");
    const completed = events.filter((e) => e.name === "program:candidates:completed");
    const errored = events.filter((e) => e.name === "program:candidates:error");
    const terminal = completed.length + errored.length;
    const lastProgress = progress[progress.length - 1]?.payload ?? null;
    return {
      status: terminal === 1 && completed.length === 1 && elapsed < 60000 ? "PASS" : "FAIL",
      evidence: {
        elapsedMs: elapsed,
        candidateCount: data.candidates.length,
        progressFrames: progress.length,
        completed: completed.length,
        errored: errored.length,
        lastProgress,
        completedPayload: completed[0]?.payload ?? null,
      },
      notes: [
        `耗时 ${elapsed} ms（${(elapsed / 1000).toFixed(2)} s），候选 ${data.candidates.length} 个`,
        `进度帧 ${progress.length} 条，最后一帧 processed=${lastProgress?.processed ?? "—"}`,
        `终止事件：completed=${completed.length} error=${errored.length}（必须恰好 1）`,
      ],
    };
  });

  await step("071", "候选探测期间界面仍然活着（事件到达即证明 UI 线程没被占死）", async () => {
    // 判据（**只断言能证明的东西**）：
    // ① 探测进行中，页面**仍然响应** `Runtime.evaluate` —— 证明 UI 线程没被占死；
    // ② 探测进行中，**别的命令仍然能应答**（`task_status`）—— 证明后台线程
    //    没有握住主仓库锁（那是"界面冻住"的另一半成因）；
    // ③ 探测期间**收到了终止事件**。
    //
    // **不**断言"进度帧逐步到达"：exe 优先的候选探测在大库上只要几十毫秒，
    // 节流（80 ms）之后本来就可能只有 1 帧 —— 帧数少是**快**，不是"流式"。
    // 真正证明"不冻界面"的是 ①②，而不是帧数。
    await ev("window.__HP_EV.length = 0");
    const samples = [];
    const p = call("program_candidates", { repoId: repo.id, sourceId, dirPrefix: null });
    let responsive = 0;
    let otherCommandOk = 0;
    for (let i = 0; i < 12; i++) {
      const t = Date.now();
      // ① 页面仍然能应答（UI 线程没被占死）。
      const pong = await ev("1 + 1");
      if (pong === 2) responsive += 1;
      // ② 别的命令仍然能应答（主仓库锁没被握住）。
      try {
        const st = await invoke("task_status");
        if (st?.ok) otherCommandOk += 1;
      } catch {
        /* 下面统计 */
      }
      const events = await ev(READ_EVENTS_EVAL);
      const prog = events.filter((e) => e.name === "program:candidates:progress");
      const term = events.filter(
        (e) => e.name === "program:candidates:completed" || e.name === "program:candidates:error",
      );
      samples.push({ at: t, frames: prog.length, terminal: term.length });
      await sleep(150);
    }
    await p;
    const events = await ev(READ_EVENTS_EVAL);
    const terminal = events.filter(
      (e) => e.name === "program:candidates:completed" || e.name === "program:candidates:error",
    );
    return {
      status: responsive === 12 && otherCommandOk === 12 && terminal.length === 1 ? "PASS" : "FAIL",
      evidence: { samples, responsive, otherCommandOk, terminalCount: terminal.length },
      notes: [
        `探测期间页面应答 ${responsive}/12 次（UI 线程没被占死）`,
        `探测期间其它命令应答 ${otherCommandOk}/12 次（主仓库锁没被握住）`,
        `探测期间收到终止事件 ${terminal.length} 条`,
        `进度帧序列 ${samples.map((s) => s.frames).join(",")}（帧少是因为快，不是异常）`,
      ],
    };
  });

  cleanup();
  writeFileSync(
    OUT,
    `${JSON.stringify(
      {
        app: APP_DIR,
        repo,
        material: MATERIAL_ROOT,
        programDir: PROGRAM_DIR,
        ordinaryDir: ORDINARY_DIR,
        steps: RESULTS,
        appLogTail: appLog.slice(-3000),
      },
      null,
      2,
    )}\n`,
  );
  const failed = RESULTS.filter((r) => r.status === "FAIL");
  log(`\n报告：${OUT}`);
  log(`结果：PASS ${RESULTS.length - failed.length} / FAIL ${failed.length}`);
  process.exit(failed.length ? 1 : 0);
}

// ───────────────────────────── 辅助 ─────────────────────────────

/** demo 下 5 个游戏的目录名（相对语料根）。 */
function wanted2DemoDirs() {
  return [
    "demo/【电脑】我的电子羊女仆梦0.89",
    "demo/爱丽丝的摇篮",
    "demo/棘罪修女",
    "demo/犬公主_alpha2.0_original",
    "demo/夜幕之花_ver0.571_pc",
  ];
}

/**
 * 独立到盘上找 exe（**不信任 app 的枚举**）。
 *
 * 返回 `{ dir: 相对语料根的目录, name: 文件名, hasUnityPlayer: 同层有没有 UnityPlayer.dll }`。
 */
main().catch((error) => {
  console.error("验证脚本异常终止：", error);
  try {
    writeFileSync(
      OUT,
      `${JSON.stringify({ app: APP_DIR, steps: RESULTS, fatal: String(error) }, null, 2)}\n`,
    );
  } catch {
    /* 忽略 */
  }
  process.exit(2);
});
