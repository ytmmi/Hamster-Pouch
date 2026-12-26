#!/usr/bin/env node
/**
 * 打包：每次编译后生成「开发包」与「发布包」（按文件夹为单位，类似便携打包）。
 *
 * 结构（都在 `apps/desktop/src-tauri/target/release/` 下）：
 *   dev\dev-<YYYYMMDD-HHMMSS>\   开发包：hamster-pouch-desktop.exe + data\（含用户数据）
 *                                   + external-cli\ + plugins\system\。
 *                                   每次编译新建一个；命名按时间排序，一眼可辨先后。
 *   release\                     发布包：hamster-pouch-desktop.exe + data\system\（**系统数据库**，
 *                                   全局配置库随发布）+ data\plugins\<id>\<version>\（**系统插件**，
 *                                   按**已安装布局**落盘，见下）+ external-cli\ + plugins\system\；
 *                                   **不含用户数据**——user\repos\ 仓库库、
 *                                   非系统插件、thumbnails\ 缓存、debug.log 一律不带，
 *                                   发布全局库的仓库注册表/按仓库授权清空。
 *
 * **系统插件"随包即已安装"（默认安装）**：发布包按 `<id>\<version>\` 落盘而不是按目录名平铺，
 * 并**同步写入 `plugin_registry` 行**（`DELETE` 全表后 `INSERT OR REPLACE`，来源根是仓库
 * `plugins\system\<目录>\`——与 `plugin.installBundled` 同源，**不**反查活动数据注册表，
 * 否则"仓库里已删掉的插件"会被 `data\plugins\<id>` 缓存带回发布包）。
 * 关键点是**目录名不保证等于插件 id**：`plugins/system/python-core/` 的 id 是
 * `dev.hamsterpouch.system.python_core`，而宿主只认 `version_dir(id, version)`；
 * 此前按目录名平铺复制出来的 `data\plugins\python-core\` 宿主永远不读——是死副本，
 * 还和"没有注册行的孤儿目录"长得一样。
 * 注册行里的 `source_ref` 是**编译机绝对路径**（与 dev 包同口径），目标机首次运行播种时
 * 由 `install_or_reuse_registry_row` 复用同版本目录并改写为**本机**包内路径（自愈）。
 *
 * **随包分发的运行时资产（D14 / 契约 §3.11）**：`external-cli\`（ffmpeg 运行时子集）
 * 与 `plugins\system\`（`plugin.installBundled` 的来源）都放在 **exe 同级**，
 * 与仓库内布局同构——这样 `commands/shared/paths.rs` 的 `find_upwards` / `find_upwards_dir`
 * 从 exe 目录起步的第一跳就能命中，**包整夹搬走也仍然可用**（这正是此前"伪捆绑"的缺口：
 * 产物里没有这些资产，只靠包还躺在仓库树里才凑巧向上找到）。
 *
 * **"不入 git 库"与"能否进构建包"是两件事**：本脚本从**本地磁盘**复制，不读 git。
 * `external-cli\ffmpeg\` **已入库**（224 个文件）⇒ 任何完整工作树都有 ⇒ 必需项。
 * （`external-cli\mpv\` 已随之整体移除：D162 移出资产、D163 删除休眠代码、D242 清掉
 *  打包链里最后一圈"可选入包"分支——现在没有第二种"缺失语义"。）
 *
 * 体积与落盘策略：
 *   - `external-cli\ffmpeg\` 只带**运行时子集**（两个 exe + bin\ 下全部 DLL + LICENSE.txt，
 *     约 168 MB）；`ffplay.exe`（交互式播放器，产品从不调用）与 `doc\` / `include\` /
 *     `lib\` / `presets\`（开发期文档与链接库）不带。
 *   - **dev 包用硬链接**（NTFS，零额外占用、瞬时完成；同卷实测可用，跨卷自动回退复制），
 *     **release 包用真实复制**（可分发实体文件）。硬链接只是省盘，包内容完整可搬走。
 *
 * 数据来源：`target\release\data\`（编译目录下的活动数据：system\ 全局库 /
 * user\repos\ 仓库库 / plugins\ 插件 / thumbnails\ 缓存 / debug.log）。
 * 开发包 = exe + 该数据快照，并把包内全局库注册表（repos.repo_db_path、
 * plugin_registry.source_ref）改写为**包内**绝对路径——每个开发包自包含、
 * 可整夹带走；发布包只保留系统数据库，并只带一份由 `layout.default` 指定的
 * 演示布局（重命名为「演示布局」），不携带开发机上的测试预设。
 *
 * ## 反向同步（运行某个开发包后，把包内新数据收回活动数据源）
 *
 * 数据流是**双向**的：本脚本把活动数据源**复制**进 `dev-<时间戳>\`，而用户接着运行
 * 那个包、在里面改数据（蓝图 / 布局 / 批注 / 缩略图缓存），于是**包内数据反过来新于**
 * 活动数据源。下一次编译又从活动数据源复制 —— 不先收回就会被旧数据覆盖。
 * 用户口径："以 `<包>\data\` 内的数据为最新开发数据"。
 *
 * 步骤（`dev-<时间戳>` 替换为实际包名）：
 *
 * 1. **先退出应用**（WAL 模式下运行中复制会拿到不一致的 <db>/<db>-wal/<db>-shm 组合）；
 * 2. **备份**现有活动数据源到 `backups/appdata/appdata-devdata-before-<时间戳>-<备份时间戳>\`（可回退）；
 * 3. 把包内两个库**复制到临时目录**后 `PRAGMA wal_checkpoint(TRUNCATE)` + `integrity_check`
 *    （不就地 checkpoint：`dev\` 下的包是历史证据，保持原样）；
 * 4. **反向改写**第 37 行那两处包内路径（`repos.repo_db_path`、`plugin_registry.source_ref`）
 *    回活动数据源路径，并**全库扫描**确认无 `dev-2026` 残留；
 * 5. 装回活动数据源（清掉旧 `-wal`/`-shm`，避免旧 WAL 与新主库配对），
 *    `thumbnails\` 与 `debug.log` 同口径覆盖；
 * 6. 复核：非库文件**逐文件哈希**与包内一致、两个库 `integrity_check` 均 ok；
 * 7. 按项目流程快照：`pnpm data:sync`。
 *
 * **判据是"包内确实新于活动数据源"，不是"包比源新"**（时间戳只说明构建先后）：
 * 逐项比 `repo_meta.schema_version` / `PRAGMA user_version`、蓝图字节数与节点数、
 * 缩略图文件集包含关系、布局 `updated_at`。实测记录见 `docs/issues/README.md` 第 33 轮状态段
 * （`dev-20261110-133941`：schema 13→14（迁移 0014）、蓝图 51→60 节点、布局 2273→2195 字节）。
 *
 * 用法（`--pipeline` **必填**，一次只产一条管线的包，D230）：
 *   node tools/package-build.mjs --pipeline dev       # 或 pnpm app:package
 *   node tools/package-build.mjs --pipeline release   # 或 pnpm app:package:release
 *   （`pnpm app:build` / `pnpm app:release` 成功后都会带着管线名执行本脚本，
 *     即「每次编译新建一个」；两条管线的落点分别是 `dev/dev-<时间戳>/` 与 `release/`）
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { cp, link, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { assetsRevOf } from "./assets-rev.mjs";
import { compareBlueprintWithLayout } from "./blueprint-pair.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = join(ROOT, "apps", "desktop", "src-tauri", "target", "release");
const EXE = join(BASE, "hamster-pouch-desktop.exe");
const DATA = join(BASE, "data");

/** 本地时间戳：YYYYMMDD-HHMMSS，字典序即先后顺序。 */
function stampLocal() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/** 递归统计目录字节数（不存在返回 0）。 */
async function dirSize(p) {
  let total = 0;
  try {
    const entries = await readdir(p, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(p, entry.name);
      total += entry.isDirectory() ? await dirSize(full) : (await stat(full)).size;
    }
  } catch {
    return 0;
  }
  return total;
}

const fmtMB = (b) => `${(b / 1024 / 1024).toFixed(2)} MB`;

const BASE_DICT = join(ROOT, "tools", "tagdict", "output", "tag_lib_base.sqlite3");

/** 随包分发的外部 CLI 目录（仓库内）与其在包内的相对位置。 */
const EXTERNAL_CLI = join(ROOT, "external-cli");
/** 随包分发的系统插件目录（仓库内）与其在包内的相对位置。 */
const BUNDLED_PLUGINS = join(ROOT, "plugins", "system");
/**
 * `external-cli\ffmpeg\` 里**产品运行时不需要**的条目（相对 `ffmpeg\` 的路径）。
 *
 * 判据（每条都实测过，不是猜的）：
 *   - `bin\ffplay.exe`：交互式播放器，全仓无任何调用方（播放器面板走 DOM `<video>`）；
 *     去掉后 ffmpeg/ffprobe 的 `-version`、抽帧、libwebp 编码、
 *     AVIF 编解码全部正常。
 *   - `doc\` / `include\` / `lib\` / `presets\`：开发期文档、C 头文件、导入库与
 *     预设文件。全仓无 `-fpre` / `-vpre` 调用，运行时不读它们。
 *
 * **`bin\` 下的 DLL 一个都不能省**：`ffmpeg.exe` / `ffprobe.exe` 是同一套构建的
 * 薄壳，加载时按 PE 导入表静态绑定**全部** av* DLL。实测去掉 `avdevice-62.dll`
 * 即 `exit -1073741515`（`0xC0000135` STATUS_DLL_NOT_FOUND）——**连 `-version` 都跑不起来**。
 * 因此这里**只按名字排除明确不需要的条目**，绝不写"只保留某几个 DLL"的白名单：
 * 上游升级 ffmpeg 时若新增 DLL，白名单会静默漏掉它，而黑名单不会。
 */
const FFMPEG_EXCLUDE = new Set([
  "bin/ffplay.exe",
  "doc",
  "include",
  "lib",
  "presets",
]);
/** 自检时"不该出现"的包内路径（与 [`FFMPEG_EXCLUDE`] 对应，防止规则失效后静默通过）。 */
const FFMPEG_MUST_BE_ABSENT = ["bin/ffplay.exe", "doc", "include", "lib", "presets"];

/** 复制内置基底词库到 data/system/ 下（如果来源文件存在）。 */
async function copyBaseDict(targetDataRoot) {
  try {
    if ((await stat(BASE_DICT)).isFile()) {
      const dest = join(targetDataRoot, "system", "tag_lib_base.sqlite3");
      await mkdir(join(targetDataRoot, "system"), { recursive: true });
      await cp(BASE_DICT, dest);
      return true;
    }
  } catch { /* 文件不存在时不复制 */ }
  return false;
}

/**
 * 读系统插件清单，取**安装布局**需要的字段（`id` / `version` / `runtime.kind`）。
 *
 * 清单是这些字段的**唯一事实来源**：`plugins/system/<目录>/` 的目录名只是仓库内的组织方式，
 * 安装目录必须按 `<id>/<version>/`（`crates/hp-plugin-host/src/install.rs` 的
 * `version_dir(id, version) = <插件根>/<id>/<version>`），两者**不保证同名**。
 *
 * 返回 `{ text, json }`：`text` 原样进注册表 `manifest_json`（宿主 `parse_manifest` 读它），
 * `json` 供本脚本取字段，不再二次序列化以免丢掉原始格式。
 */
async function readPluginManifest(dir) {
  const text = await readFile(join(dir, "plugin.manifest"), "utf8");
  const json = JSON.parse(text);
  if (typeof json.id !== "string" || typeof json.version !== "string") {
    throw new Error("清单缺少 id / version");
  }
  return { text, json };
}

/** SQL 字符串字面量（单引号转义；路径里的反斜杠无需转义，SQLite 不解释它）。 */
function sqlStr(value) {
  if (value === null || value === undefined) return "NULL";
  return `'${String(value).replace(/'/g, "''")}'`;
}

/**
 * 把一个文件放进包内：**先试硬链接，失败回退真实复制**。
 *
 * 硬链接与复制在"包能不能搬走"上**等价**：NTFS 硬链接是同一份数据的第二个目录项，
 * 把包目录整夹拷到别处时，拷贝方读到的就是完整文件内容。它只省**本机**磁盘与时间。
 * 跨卷（包与源不在同一卷）时 `link` 会 `EXDEV` 失败，此时回退复制。
 *
 * `allowLink=false` 时**强制真实复制**——release 包按既定口径要"可分发实体文件"，
 * 不与仓库内源码共享数据块（否则原地保留时，源码侧任何改动都会连带改变包内容）。
 */
async function placeFile(src, dest, allowLink) {
  await mkdir(dirname(dest), { recursive: true });
  if (allowLink) {
    try {
      await link(src, dest);
      return "link";
    } catch { /* 跨卷或文件系统不支持：回退复制 */ }
  }
  await cp(src, dest);
  return "copy";
}

/**
 * 递归放置目录内容，跳过 `exclude` 里列出的条目，返回 `{ files, bytes, links }`。
 *
 * `exclude` 里的键是**相对源根**的 POSIX 风格路径（如 `bin/ffplay.exe`、`doc`）；
 * 目录被排除时整棵子树都不复制。逐文件放置（而非整目录 `cp`）是为了让 dev 包能走
 * 硬链接。`prefix` 是当前递归层相对源根的路径前缀，仅供匹配用。
 */
async function placeDir(src, dest, exclude = new Set(), prefix = "", allowLink = true) {
  let files = 0;
  let bytes = 0;
  let links = 0;
  const entries = await readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    const relKey = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (exclude.has(relKey)) continue;
    const from = join(src, entry.name);
    const to = join(dest, entry.name);
    if (entry.isDirectory()) {
      const sub = await placeDir(from, to, exclude, relKey, allowLink);
      files += sub.files;
      bytes += sub.bytes;
      links += sub.links;
    } else {
      const how = await placeFile(from, to, allowLink);
      files++;
      bytes += (await stat(from)).size;
      if (how === "link") links++;
    }
  }
  return { files, bytes, links };
}

/**
 * 随包分发的运行时资产：`external-cli\`（ffmpeg 运行时子集）与 `plugins\system\`。
 *
 * 放在 exe 同级，与仓库内布局同构 ⇒ `find_upwards` / `find_upwards_dir` 从 exe 目录
 * 起步第一跳即命中，包整夹搬走仍可用。
 *
 * 两者都是**必需项**：ffmpeg 随仓库入库（`git ls-files external-cli/ffmpeg` 有 224 个文件），
 * `plugins/system` 在仓库内，任何完整工作树里都必然存在。缺了就是工作树坏了 ⇒ 由调用方的
 * 前置检查与 [`verifyBundledRuntime`] **硬失败**。
 *
 * （mpv 曾在这里作为"可选资产：存在则入包、缺失则跳过"处理，是这套代码里唯一的第二种
 *  缺失语义。它已随风化通道整体移除——D162 移出资产、D163 删除休眠代码、D242 清掉打包链
 *  里最后一圈分支。）
 */
async function placeBundledRuntime(targetRoot, mode, allowLink, includeFfmpeg = true) {
  // release 目录不按时间戳（固定 `release\`），复用同一目录时会留下上一次的陈旧文件；
  // 先清掉这些子树的旧内容，保证产物是本次规则的确定性结果（dev 目录每次新建，无此问题）。
  await rm(join(targetRoot, "external-cli"), { recursive: true, force: true });
  await rm(join(targetRoot, "plugins", "system"), { recursive: true, force: true });
  const external = includeFfmpeg
    ? await placeDir(join(EXTERNAL_CLI, "ffmpeg"), join(targetRoot, "external-cli", "ffmpeg"), FFMPEG_EXCLUDE, "", allowLink)
    : { files: 0, bytes: 0, links: 0 };
  const plugins = await placeDir(BUNDLED_PLUGINS, join(targetRoot, "plugins", "system"), new Set(), "", allowLink);

  console.log(
    `[package-build]   随包资产(${mode}): ` +
      (includeFfmpeg
        ? `external-cli\\ffmpeg\\ ${external.files} 文件 / ${fmtMB(external.bytes)}，`
        : "external-cli\\ffmpeg\\ 已省略（Lite 变体），") +
      `plugins\\system\\ ${plugins.files} 文件 / ${fmtMB(plugins.bytes)}`,
  );
  return { external, plugins };
}

/**
 * **fail-closed 自检**：断言包内两份资产真的可用，缺任何一项即失败。
 *
 * 为什么必须断言而不是"复制完就算了"：本脚本的整个存在理由就是"产物里要有它"。
 * 若上游改了目录名、或子集规则漏掉了新依赖，静默产出一个"看起来打好了、运行时
 * 却找不到 ffmpeg"的包，比直接失败糟得多——那正是本次修复前的状态。
 * 这里断言的是**运行时的真实判据**：`find_upwards` 从 exe 目录第一跳能否命中。
 */
function verifyBundledRuntime(targetRoot, { allowLink, includeFfmpeg = true }) {
  const problems = [];
  const mustExist = [
    ["hp_heif.dll", "file"],
    ["hp-doc-worker.exe", "file"],
    ...(includeFfmpeg
      ? [
          ["external-cli/ffmpeg/bin/ffmpeg.exe", "file"],
          ["external-cli/ffmpeg/bin/ffprobe.exe", "file"],
          ["external-cli/ffmpeg/LICENSE.txt", "file"],
          ["external-cli/ffmpeg/bin/avcodec-62.dll", "file"],
          ["external-cli/ffmpeg/bin/avdevice-62.dll", "file"],
          ["external-cli/ffmpeg/bin/avfilter-11.dll", "file"],
          ["external-cli/ffmpeg/bin/avformat-62.dll", "file"],
          ["external-cli/ffmpeg/bin/avutil-60.dll", "file"],
          ["external-cli/ffmpeg/bin/swresample-6.dll", "file"],
          ["external-cli/ffmpeg/bin/swscale-9.dll", "file"],
        ]
      : []),
    ["plugins/system/python-core/plugin.manifest", "file"],
    // python-core 是**随包分发的 Python 运行时**：只有清单没有解释器/启动器，就等于
    // 装了个跑不起来的插件（用户装了 Python 插件却得不到任何反馈）。两份产物都不入库
    // （`.gitignore`：`plugins/**/bin/*.exe`、`plugins/system/python-core/runtime/`），
    // 所以必须在这里 fail-closed，并把修复命令写进错误信息。
    ["plugins/system/python-core/bin/python-core.exe", "file"],
    ["plugins/system/python-core/runtime/python.exe", "file"],
    // 签名同样算**必需项**：D40 规定 `system` 等级必须签名，缺签名时 `install.rs` 的
    // `registry_row_of` 会把随包 system 插件**静默降级为 community**——那不是"少个文件"，
    // 而是把系统插件当社区插件发出去，必须在打包时断掉。签名覆盖构建产物（启动器 + 运行时），
    // 所以每次重建启动器后都要重签（见 `.gitignore` 同名条目）。
    ["plugins/system/python-core/SHA256SUMS", "file"],
    ["plugins/system/python-core/SHA256SUMS.sig", "file"],
  ];
  const missingHints = {
    "plugins/system/python-core/bin/python-core.exe":
      "先构建启动器: cargo build -p hp-plugin-host --bin python_core --release，" +
      "再把 target/release/python_core.exe 复制到 plugins/system/python-core/bin/python-core.exe",
    "plugins/system/python-core/runtime/python.exe":
      "先获取解释器: node tools/fetch-python-runtime.mjs（URL 与 SHA256 见 tools/python-runtime.lock.json）",
    "plugins/system/python-core/SHA256SUMS":
      "先签名: node tools/sign-plugin.mjs plugins/system/python-core（D40：system 等级必须签名）",
    "plugins/system/python-core/SHA256SUMS.sig":
      "先签名: node tools/sign-plugin.mjs plugins/system/python-core（D40：system 等级必须签名）",
  };
  for (const [rel, kind] of mustExist) {
    const p = join(targetRoot, ...rel.split("/"));
    const st = statSync(p, { throwIfNoEntry: false });
    const ok = kind === "file" ? Boolean(st?.isFile()) : Boolean(st?.isDirectory());
    if (!ok) problems.push(`缺 ${rel}${missingHints[rel] ? `（${missingHints[rel]}）` : ""}`);
  }
  if (includeFfmpeg) {
    // 排除项必须真的不在包里（否则"子集"名不副实，白占体积）。
    for (const rel of FFMPEG_MUST_BE_ABSENT) {
      const p = join(targetRoot, "external-cli", "ffmpeg", ...rel.split("/"));
      if (existsSync(p)) problems.push(`不该带却带了 ${rel}`);
    }
    // 反向断言：bin\ 下源目录里的每个 DLL 都必须进包（防"白名单漏项"式回归）。
    const binSrc = join(EXTERNAL_CLI, "ffmpeg", "bin");
    const binDst = join(targetRoot, "external-cli", "ffmpeg", "bin");
    if (existsSync(binSrc)) {
      for (const name of readdirSync(binSrc)) {
        if (FFMPEG_EXCLUDE.has(`bin/${name}`)) continue;
        if (!existsSync(join(binDst, name))) problems.push(`bin\\ 下漏了 ${name}`);
      }
    }
    // 落盘策略必须与包类型一致：dev 期望硬链接、release 期望真实复制。
    // 断言"至少有一个链接"而非逐文件相等——跨卷时 link 会合法地回退成复制。
    const linked = countHardLinks(join(targetRoot, "external-cli"));
    if (allowLink && linked === 0) {
      problems.push("dev 包期望硬链接，实测 0 个（是否与源不同卷？）");
    }
    if (!allowLink && linked > 0) {
      problems.push(`release 包不应有硬链接，实测 ${linked} 个`);
    }
  } else if (existsSync(join(targetRoot, "external-cli"))) {
    problems.push("Lite 变体不得包含 external-cli/");
  }
  if (problems.length > 0) {
    console.error(`[package-build] 包内随包资产自检失败（${targetRoot}）：\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
}

/** 统计目录树里处于硬链接状态的文件数（`nlink > 1`）。 */
function countHardLinks(dir) {
  let n = 0;
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (statSync(p, { throwIfNoEntry: false })?.nlink > 1) n++;
    }
  };
  if (existsSync(dir)) walk(dir);
  return n;
}

// 前置检查：必须有编译产物
if (!(await stat(EXE).catch(() => null))?.isFile()) {
  console.error(
    `[package-build] 未找到编译产物: ${EXE}\n  请先运行 ` +
      (pipeline === "dev" ? "pnpm app:build" : "pnpm app:release"),
  );
  process.exit(1);
}

// 前置检查：**必需**随包资产的源必须存在。缺了就直说缺什么，
// 而不是让 placeDir 抛一个 ENOENT 栈（那会让人以为是脚本坏了）。
// 注意这里**只列必需项**（ffmpeg 入库、plugins/system 在仓库内）；
// （mpv 已随 D242 从打包链整体移除，本清单只剩真正的必需项。）
for (const [label, p] of [
  ["external-cli/ffmpeg/bin/ffmpeg.exe", join(EXTERNAL_CLI, "ffmpeg", "bin", "ffmpeg.exe")],
  ["external-cli/ffmpeg/bin/ffprobe.exe", join(EXTERNAL_CLI, "ffmpeg", "bin", "ffprobe.exe")],
  ["plugins/system", BUNDLED_PLUGINS],
]) {
  if (!existsSync(p)) {
    console.error(
      `[package-build] 缺少随包资产源: ${label}（${p}）\n` +
        "  ffmpeg 随仓库分发（见根 README「外部依赖」）；plugins/system 是仓库内目录。请检查工作树是否完整。",
    );
    process.exit(1);
  }
}

// ---- 管线开关：一次运行只产出**一条**管线的包（D230）----
// 开发包与发布包结构完全不同（前者带用户数据、后者只带系统内容）。此前两者在同一次运行里
// 顺序产出，容易让人以为「编了开发包就等于发了版」；现在用 --pipeline 显式选一条。
/** 从 argv 里读 --pipeline（必填；写错就报错，不静默退回某条默认管线）。 */
function parsePipeline(argv) {
  let pipeline = "";
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--pipeline") {
      pipeline = String(argv[i + 1] ?? "").trim();
      i += 1;
    } else if (argv[i].startsWith("--pipeline=")) {
      pipeline = argv[i].slice("--pipeline=".length).trim();
    }
  }
  if (!pipeline) {
    console.error(
      "[package-build] 必须显式指定 --pipeline dev 或 --pipeline release\n" +
        "  dev: 开发包（exe + 用户数据，版本形如 0.1.1.1-Alpha）\n" +
        "  release: 发布包（exe + 系统内容，版本形如 0.1.1-beta）\n" +
        "  一次运行只产出一条管线的包；两条管线互不改写对方版本（D230）",
    );
    process.exit(1);
  }
  if (pipeline !== "dev" && pipeline !== "release") {
    console.error("[package-build] 未知管线: " + pipeline + "（只能是 dev / release）");
    process.exit(1);
  }
  return pipeline;
}
const pipeline = parsePipeline(process.argv.slice(2));
function parseVariant(argv) {
  let variant = "full";
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--variant") {
      variant = String(argv[i + 1] ?? "").trim().toLowerCase();
      i += 1;
    } else if (argv[i].startsWith("--variant=")) {
      variant = argv[i].slice("--variant=".length).trim().toLowerCase();
    }
  }
  if (variant !== "full" && variant !== "lite") {
    console.error(`[package-build] 未知变体: ${variant}（只能是 full / lite）`);
    process.exit(1);
  }
  return variant;
}
const variant = parseVariant(process.argv.slice(2));
const includeFfmpeg = variant === "full";
const SIDE_BINS = [
  ["hp_heif.dll", join(ROOT, "target", "release", "hp_heif.dll")],
  ["hp-doc-worker.exe", join(ROOT, "target", "release", "hp-doc-worker.exe")],
];
async function placeSideBins(targetRoot, allowLink) {
  for (const [name, src] of SIDE_BINS) {
    if (!existsSync(src)) {
      throw new Error(`缺少拆分组件 ${src}，请先执行 cargo build --release -p hp-heif-ffi -p hp-doc-worker`);
    }
    await placeFile(src, join(targetRoot, name), allowLink);
  }
}
console.log("[package-build] 管线: " + pipeline);
if (pipeline === "dev") {
  console.log("[package-build] 开发包（X.Y.Z.A-Alpha）：带用户数据，不改发布版本");
} else {
  console.log("[package-build] 发布包（X.Y.Z[-beta]）：只带系统内容，不改开发版本");
}

/**
 * 写 `data\\system\\assets-rev.txt`（RFC 0012 决策 4 的**写入方**）。
 *
 * **两条管线都要写**：判定的读取方是客户端，它只认「exe 旁边有没有这个文件」。
 * 只有发布包写、开发包不写的话，开发包永远被判成「开发构建、指纹未知」，
 * 于是「资产变了要提示整包」在开发期**一次也测不到**——那是这条机制最容易漏掉的验证面。
 *
 * 必须在随包资产**全部落位之后**调用：早算一步就会漏掉后面刚铺的文件，
 * 「资产变了」检测随即恒为假。
 */
async function writeAssetsRev(pkgRoot, label) {
  const { rev, entries, complete } = assetsRevOf(pkgRoot);
  if (!complete) {
    throw new Error(
      `[package-build] assets_rev 计算失败（${label}）：包内没有任何随包资产（external-cli / plugins\\system / 基底词库）`,
    );
  }
  const target = join(pkgRoot, "data", "system", "assets-rev.txt");
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, `${rev}\n`, "utf8");
  console.log(
    `[package-build]   assets_rev: ${rev}（${entries.length} 个随包资产 → data\\system\\assets-rev.txt）`,
  );
  return rev;
}

// 编译机上的活动数据快照：两条管线都要读（dev 整份复制、release 只取系统内容）
const dataStat = await stat(DATA).catch(() => null);

if (pipeline === "dev") {
  // ---- 1) 开发包：exe + 用户数据（每次编译新建一个，命名带时间戳）----
  const devDir = join(BASE, "dev", `dev-${stampLocal()}`);
  await mkdir(devDir, { recursive: true });
  await cp(EXE, join(devDir, "hamster-pouch-desktop.exe"));
  let devSize = (await stat(join(devDir, "hamster-pouch-desktop.exe"))).size;
  if (dataStat?.isDirectory()) {
    await cp(DATA, join(devDir, "data"), { recursive: true });
    devSize += await dirSize(DATA);

    // 自包含：把包内全局库注册表从「暂存路径」改写为「包内路径」，
    // 使开发包可整体带走（仓库库路径 / 插件 source_ref 都指向包内 data\）。
    //
    // **先归一化 `\.\` 再替换**：活动库里可能残留 `<exe>\src-tauri\.\target\release\data\…`
    // 这种带 `.` 段的路径（某次启动写进去的）。`replace()` 是纯前缀匹配，多出的 `\.\`
    // 会让前缀对不上、**静默不改写**——包于是不自包含，却仍然打印"打包成功"
    // （实测：`plugin_registry.source_ref` 留在活动 data 里）。改完再复核一遍并报警。
    const gdb = join(devDir, "data", "system", "hamster-pouch-global.sqlite3");
    if (await stat(gdb).catch(() => null)) {
      const pkgData = join(devDir, "data");
      const norm = (col) => `replace(${col}, '\\.\\', '\\')`;
      const sql =
        `UPDATE repos SET repo_db_path = replace(${norm("repo_db_path")}, '${DATA}', '${pkgData}');` +
        `UPDATE plugin_registry SET source_ref = replace(${norm("source_ref")}, '${DATA}', '${pkgData}');`;
      try {
        execFileSync("sqlite3", [gdb, sql], { stdio: "ignore" });
        const q =
          `SELECT count(*) FROM repos WHERE repo_db_path LIKE '${DATA}%' OR repo_db_path LIKE '${pkgData}%';` +
          `SELECT count(*) FROM plugin_registry WHERE source_ref LIKE '${DATA}%';`;
        const [inside, stale] = execFileSync("sqlite3", [gdb, q], { encoding: "utf8" })
          .trim()
          .split(/\r?\n/)
          .map((n) => Number(n.trim()));
        if (inside === 0 || stale !== 0) {
          console.warn(
            `[package-build] 注册表自包含复核未通过：仓库库落在包内 ${inside} 行、插件仍指向活动数据 ${stale} 行`,
          );
        }
      } catch (e) {
        console.error(`[package-build] 改写包内全局库注册表失败（${e.message}），包内数据可能不自包含`);
        process.exit(1);
      }
    }
  }

  // 附带已签名但**不随发布**的插件包（plugins-dist/ 下的 tagdict-* 词典扩展
  // 与 tagrel-* 关系扩展，见 RFC 0008 D36.5）
  const pluginsDist = join(ROOT, "plugins-dist");
  let pluginsDistHasData = false;
  try {
    pluginsDistHasData = (await stat(pluginsDist)).isDirectory();
  } catch { /* 目录不存在时不附加 */ }if (pluginsDistHasData) {
    for (const dirEntry of await readdir(pluginsDist, { withFileTypes: true })) {
      if (dirEntry.isDirectory() && !dirEntry.name.startsWith(".")) {
        const src = join(pluginsDist, dirEntry.name);
        await cp(src, join(devDir, "plugins-dist", dirEntry.name), { recursive: true });
      }
    }
    console.log(`[package-build]   附加: plugins-dist/（已签名扩展插件，不含用户数据）`);
  }

  // 附带内置基底词库到 data/system/ 下
  if (await copyBaseDict(join(devDir, "data"))) {
    console.log(`[package-build]   附加: data\\system\\tag_lib_base.sqlite3（内置基底词库）`);
  }
  // 清掉已退役的旧基底库：RFC 0008 起由 tag_lib_base.sqlite3 取代。
  // 它可能来自旧的 DATA 暂存缓存；留着会被误当成有效词库（旧 schema）。
  await rm(join(devDir, "data", "system", "tag_dict_base.sqlite3"), { force: true });

  // 系统插件的签名**随插件目录一起走**：`plugins/system/<目录>/SHA256SUMS(.sig)` 由
  // `placeBundledRuntime` 整目录带进包（exe 同级，`plugin.installBundled` 的来源根），
  // 发布分支再从**仓库根**复制系统插件目录进 `data\plugins\`。
  // 这里曾有一段把 `system/palette` 的签名单独同步到 `data\plugins\palette` 的代码：
  // 目标目录既不是插件 id 也不是版本目录（安装布局是 `<root>\<id>\<version>\`），
  // 是一处陈旧残留，已随 palette 插件删除。
  // 随包运行时资产：external-cli\（ffmpeg 运行时子集）+ plugins\system\（随包插件来源）。
  // 放在 exe 同级 —— 与仓库内布局同构，find_upwards 从 exe 目录第一跳即命中。
  // dev 包走硬链接（零额外占用），见 placeFile。
  await placeSideBins(devDir, true);
  const devBundled = await placeBundledRuntime(devDir, "硬链接优先", true, includeFfmpeg);
  devSize += devBundled.external.bytes + devBundled.plugins.bytes;
  verifyBundledRuntime(devDir, { allowLink: true, includeFfmpeg });

  // 开发包同样写：读取方只认「exe 旁边有没有这个文件」，开发期也要能走到整包判定。
  await writeAssetsRev(devDir, "开发包");

  console.log(`[package-build] 开发包: ${devDir}`);
  console.log(
    `[package-build]   内容: exe + data\\（用户数据）+ external-cli\\ + plugins\\system\\ 共 ${fmtMB(devSize)}`,
  );

} else {
  // ---- 2) 发布包：exe + 系统数据库 + 系统插件（不含用户数据）----
  const relDir = join(BASE, "release");
  await mkdir(relDir, { recursive: true });
  await cp(EXE, join(relDir, "hamster-pouch-desktop.exe"));

  // 发布包只保留「系统内容」：复制暂存 data\ 后清掉用户库/缓存/日志与**非系统插件**，
  // 再按**已安装布局**补回系统插件目录，发布全局库同时清空仓库注册表与按仓库授权、
  // 并只保留本次落盘的系统插件注册。
  let systemPlugins = [];
  if (dataStat?.isDirectory()) {
    await cp(DATA, join(relDir, "data"), { recursive: true });
    for (const sub of ["user", "thumbnails", "manga-pages", "cache", "updates"]) {
      await rm(join(relDir, "data", sub), { recursive: true, force: true });
    }
    await rm(join(relDir, "data", "debug.log"), { force: true });
  // `data\updates\` 是运行态（RFC 0012 决策 14）：暂存的 pending.exe / .part / last-error
  // 全是"可丢"的东西，绝不能被塞进发布包——那等于把开发机的更新残留发给用户。
  await rm(join(relDir, "data", "updates"), { recursive: true, force: true });

    // 系统插件的**来源是仓库根** `plugins/system/*/`——它就是 `plugin.installBundled` 的来源根，
    // 也是 `placeBundledRuntime` 整目录带进包的那一批。**不再**按活动数据的注册表反查：
    // 注册表可能留着"仓库里已删掉"的系统插件行（palette 就是这么把已删插件带回发布包的）。
    const sysPluginRoot = join(ROOT, "plugins", "system");
    const sysPluginDirs = [];
    try {
      for (const entry of await readdir(sysPluginRoot, { withFileTypes: true })) {
        if (entry.isDirectory() && existsSync(join(sysPluginRoot, entry.name, "plugin.manifest"))) {
          sysPluginDirs.push(entry.name);
        }
      }
    } catch { /* 目录不存在则跳过 */ }

    // 落盘必须按**已安装布局** `data\plugins\<id>\<version>\`：加载路径是 `install.rs` 的
    // `version_dir(id, version)`，而**目录名不保证等于插件 id**（`plugins/system/python-core/`
    // 的 id 是 `dev.hamsterpouch.system.python_core`）。此前按目录名平铺复制
    // （`data\plugins\python-core\`）——既不是任何插件 id、也没有版本层，宿主永远不会读它：
    // 那是**死副本**，且与"没有注册行的孤儿目录"长得一模一样。
    const relPlugins = join(relDir, "data", "plugins");
    await rm(relPlugins, { recursive: true, force: true });
    const installedSystem = [];
    for (const name of sysPluginDirs) {
      let manifest;
      try {
        manifest = await readPluginManifest(join(sysPluginRoot, name));
      } catch (e) {
        console.log(`[package-build]   警告: 系统插件 ${name} 的清单不可用，跳过（${e.message}）`);
        continue;
      }
      const dest = join(relPlugins, manifest.json.id, manifest.json.version);
      await cp(join(sysPluginRoot, name), dest, { recursive: true });
      installedSystem.push({ manifest, versionDir: dest });
      systemPlugins.push(manifest.json.id);
    }

    // 发布全局库：清仓库注册/按仓库授权；**系统插件注册按刚落盘的安装目录重写**，
    // 做到"随包即已安装"（首次运行播种走 `alreadyInstalled` 复用，并把 `source_ref`
    // 修正为**本机**包内路径——`install_or_reuse_registry_row`）。非系统插件注册一律删除。
    const relGdb = join(relDir, "data", "system", "hamster-pouch-global.sqlite3");
    if (await stat(relGdb).catch(() => null)) {
      const installedAt = new Date().toISOString();
      const rows = installedSystem
        .map(({ manifest, versionDir }) => {
          const m = manifest.json;
          const cols = [
            m.id,
            m.name,
            m.version,
            "system",
            "system",
            versionDir,
            m.runtime?.kind ?? "external-process",
            installedAt,
            manifest.text,
          ].map(sqlStr);
          return (
            "INSERT OR REPLACE INTO plugin_registry " +
            "(id, name, version, trust_level, source_kind, source_ref, runtime_kind, installed_at, manifest_json) " +
            `VALUES (${cols.join(", ")});`
          );
        })
        .join(" ");
      const sql =
        "DELETE FROM repos; " +
        "DELETE FROM layout_bindings; " +
        // 发布包只带**一份**演示布局：随包分发的是产品默认形状，不携带开发机上的测试预设
        // （如「媒体-测试-1」）。保留 `layout.default` 指向的那份并改名为「演示布局」，其余删除；
        // 无默认指针时这条删除是空操作（保留首次运行自建/播种路径）。origin 固定为 user，
        // 避免首启播种逻辑把它当成「未被改动的 seeded 预设」替换掉。
        "DELETE FROM layout_presets WHERE id <> " +
        "(SELECT value FROM app_settings WHERE key = 'layout.default'); " +
        "UPDATE layout_presets SET name = '演示布局', origin = 'user' " +
        "WHERE id = (SELECT value FROM app_settings WHERE key = 'layout.default'); " +
        // 演示布局原来绑定的蓝图是**仓库级**数据（`data\\user\\repos\\` 整个不进包），
        // 留着就是一串指向不存在记录的悬空 id。清空后由内置默认蓝图
        // （`packages/config/src/blueprintDefault.ts`，D155）在用户建仓库时播种——
        // 布局与蓝图因此始终同源，不会再出现「界面上有标签页、画布上没有该层」。
        "UPDATE layout_presets SET blueprint_ids_json = '[]' " +
        "WHERE id = (SELECT value FROM app_settings WHERE key = 'layout.default'); " +
        "DELETE FROM plugin_repo_state; " +
        "DELETE FROM plugin_registry; " +
        // 按仓库的设置键一并清掉：`repo.default` 指向已删仓库会让首屏误判「有默认仓库」
        // （repoOpen 失败），应用级布局因此套不上（缺陷 0044 的复发路径）。
        "DELETE FROM app_settings WHERE key = 'repo.default'" +
        " OR key = 'layout.dev_override'" +
        " OR key LIKE 'blueprint.currentLayer.%'" +
        " OR key LIKE 'panelMarks.%'; " +
        rows;
      execFileSync("sqlite3", [relGdb, sql], { stdio: "ignore" });
      await verifyDemoLayoutMatchesDefaultBlueprint(relGdb);
    }
  }

  // 发布包必须带内置基底库：它随应用分发（RFC 0008 / D36 第一层），与「编译机本地活动数据」
  // 无关——**全新克隆（CI）里没有 target\release\data\**，但基底库仍是发布包的一部分。
  // 因此这一步在 data 分支**之外**无条件执行（开发包同理，见上）；同时清掉已退役的旧基底库
  // （RFC 0008 起由 tag_lib_base.sqlite3 取代，留着会让运行时读到旧 schema）。
  await rm(join(relDir, "data", "system", "tag_dict_base.sqlite3"), { force: true });
  const relBaseDict = await copyBaseDict(join(relDir, "data"));
  if (relBaseDict) {
    console.log(`[package-build]   发布包附加: data\\system\\tag_lib_base.sqlite3（内置基底词库）`);
  } else {
    console.log(
      "[package-build]   警告: 未找到内置基底词库源 tools/tagdict/output/tag_lib_base.sqlite3" +
        "（发布包将不含基底词库，目标机 tag 词库功能受限）",
    );
  }
  if (!dataStat?.isDirectory()) {
    console.log(
      "[package-build]   无编译期活动数据（全新克隆/CI）：包内不含 data\\system\\ 全局库与用户数据，" +
        "全局库由目标机首次运行自建",
    );
  }
  // 随包运行时资产：与开发包同源同内容，但**真实复制**（release 是可分发实体，
  // 不依赖本机 NTFS 硬链接）。`plugins\system\` 与 `data\plugins\` 是两回事：
  // 后者是**已安装**的运行时插件目录，前者是 `plugin.installBundled` 的**随包来源**根。
  await placeSideBins(relDir, false);
  const relBundled = await placeBundledRuntime(relDir, "真实复制", false, includeFfmpeg);
  verifyBundledRuntime(relDir, { allowLink: false, includeFfmpeg });

  // `assets_rev`（RFC 0012 决策 4 的**写入方**）：铺完发布包、资产齐了之后算一次，
  // 写到 `data\system\assets-rev.txt` 随包发布。客户端只在下**载前**读它一次，
  // 再与线上 manifest 比对——不等即提示整包。
  //
  await writeAssetsRev(relDir, "发布包");

  console.log(
    `[package-build] 发布包: ${join(relDir, "hamster-pouch-desktop.exe")} + data\\system\\（系统数据库）` +
      (systemPlugins.length > 0 ? ` + data\\plugins\\（系统插件 ${systemPlugins.join(", ")}）` : "") +
      ` + external-cli\\ffmpeg\\（${relBundled.external.files} 文件 / ${fmtMB(relBundled.external.bytes)}）` +
      ` + plugins\\system\\（${relBundled.plugins.files} 文件）`,
  );
  console.log(
    "[package-build]   不含用户数据：user\\repos\\、非系统插件、thumbnails\\、debug.log 均不带；发布全局库仓库注册表与按仓库授权已清空",
  );
  console.log(
    "[package-build]   资产都在 exe 同级，与仓库内布局同构 ⇒ 包整夹搬走后 find_upwards 仍命中（D14 真正成立）",
  );
}

console.log("[package-build] 完成: " + pipeline + " 管线");

/**
 * 一体校验（D155）：随包「演示布局」与内置默认蓝图必须**同源**。
 *
 * 两者分处两侧（布局在全局库 `layout_presets.layers_json`，蓝图在代码
 * `packages/config/src/blueprintDefault.ts` → 夹具 `crates/hp-repo/tests/default_blueprint.json`），
 * 任何一侧单独改动都会让全新安装出现「布局有面板、画布无节点」或反之。
 * 这里逐层比对：层集合必须相等；每层布局挂载的面板集合必须与蓝图该层的面板控件集合相等。
 *
 * 只在**有编译机活动数据**（`data\\system\\` 全局库存在）时执行——全新克隆的包里没有全局库，
 * 全局库由目标机首次运行自建；此时由 `check:blueprint-fixture` 守住"代码 ↔ 夹具"一侧。
 */
async function verifyDemoLayoutMatchesDefaultBlueprint(gdbPath) {
  const rows = execFileSync(
    "sqlite3",
    [
      gdbPath,
      "SELECT layers_json FROM layout_presets " +
        "WHERE id = (SELECT value FROM app_settings WHERE key = 'layout.default');",
    ],
    { encoding: "utf8" },
  ).trim();
  if (!rows) return;

  const fixturePath = join(ROOT, "crates", "hp-repo", "tests", "default_blueprint.json");
  const graph = JSON.parse(await readFile(fixturePath, "utf8"));
  const preset = JSON.parse(rows);
  const problems = compareBlueprintWithLayout(graph, preset);
  if (problems.length > 0) {
    console.error("[package-build] 演示布局与内置默认蓝图不同源（D155）：");
    for (const p of problems) console.error(`[package-build]   - ${p}`);
    console.error(
      "[package-build] 同步方式：改 packages/config/src/blueprintDefault.ts 后跑 " +
        "`pnpm generate:blueprint-fixture`；布局改动则在同一份编辑里同步蓝图。",
    );
    process.exit(1);
  }
  console.log(
    `[package-build]   一体校验通过: 演示布局 ${graph.layers.length} 层 / 蓝图 ${graph.nodes.length} 节点同源`,
  );
}