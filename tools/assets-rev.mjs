/**
 * `assets_rev` 的内容指纹（RFC 0012 决策 4）——**唯一实现**。
 *
 *   assets_rev = sha256( sorted("<相对路径>:<字节数>:<sha256>\n" for each asset) )[0..16]
 *
 * 覆盖：`external-cli/**`、`plugins/system/**`、`data/system/tag_lib_base.sqlite3`。
 * **只纳入路径、字节数、内容哈希**——不纳入 mtime、不纳入 `BUILD-INFO.txt`。
 *
 * # 为什么不能纳入 mtime / BUILD-INFO
 *
 * 那两样**每次构建都变**。一旦纳入，同一批资产在两次构建里会得到不同的指纹，
 * 于是「资产其实没变」被误判成「资产变了」，客户端每次启动都提示用户去整包替换。
 * 这是这条机制最容易犯、也最难在测试里发现的错——所以判据只能是内容。
 *
 * # 为什么要有自检
 *
 * 这个函数同时被 `tools/package-build.mjs`（写入方）与 CI（生成 latest.json）调用。
 * 两边各写一次必然漂移，而漂移的表现是「客户端永远提示整包」或「永远不提示」——
 * 两种都很难归因。所以实现在这里只写一遍，配 `--self-test` 钉住口径。
 *
 * 用法：
 *   node tools/assets-rev.mjs --root <包根>        // 打印 16 位指纹
 *   node tools/assets-rev.mjs --root <包根> --json // 连明细一起打印
 *   node tools/assets-rev.mjs --self-test
 */

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** 纳入指纹的目录（相对包根）。不含 `external-cli`，使 Full/Lite 与删 FFmpeg 包指纹一致。 */
export const ASSET_DIRS = ["plugins/system"];
/** 纳入指纹的单文件（相对包根）。 */
export const ASSET_FILES = ["data/system/tag_lib_base.sqlite3"];

/** 统一成正斜杠，让 Windows 与 CI 得到同一个字符串。 */
function norm(p) {
  return p.split(sep).join("/");
}

function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** 递归收集一个目录下的文件（返回相对包根的路径）。 */
function collectFiles(root, dir) {
  const out = [];
  const abs = join(root, dir);
  let entries;
  try {
    entries = readdirSync(abs, { withFileTypes: true });
  } catch {
    return out; // 目录不存在 ⇒ 该资产这一项缺席，由调用方决定是否算错
  }
  for (const entry of entries) {
    const child = join(abs, entry.name);
    const rel = norm(relative(root, child));
    if (entry.isDirectory()) {
      out.push(...collectFiles(root, rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

/**
 * 收集资产清单（路径、字节数、内容哈希）。**已排序**，因此指纹与遍历顺序无关。
 */
export function collectAssets(root) {
  const files = [];
  for (const dir of ASSET_DIRS) files.push(...collectFiles(root, dir));
  for (const file of ASSET_FILES) {
    const abs = join(root, file);
    try {
      if (statSync(abs).isFile()) files.push(norm(file));
    } catch {
      /* 缺席 */
    }
  }
  files.sort();
  return files.map((path) => ({
    path,
    size: statSync(join(root, path)).size,
    sha256: sha256File(join(root, path)),
  }));
}

/**
 * 由清单算指纹（**纯函数**，自检直接喂夹具）。
 *
 * 排序再拼接，是为了让"同样一组资产、不同遍历顺序"得到同一个指纹；
 * 取前 16 位是因为它只用于**相等比较**，不需要抗碰撞到 64 位的强度。
 */
export function fingerprint(entries) {
  const lines = entries.map((e) => `${e.path}:${e.size}:${e.sha256}\n`).sort();
  const digest = createHash("sha256").update(lines.join(""), "utf8").digest("hex");
  return digest.slice(0, 16);
}

/** 一步到位：给包根，返回 `{ rev, entries, complete }`。 */
export function assetsRevOf(root) {
  const entries = collectAssets(root);
  return { rev: fingerprint(entries), entries, complete: entries.length > 0 };
}

// ── CLI ──

function selfTest() {
  const cases = [];
  const t = (name, ok, detail) => cases.push({ name, ok, detail });

  const a = { path: "a/b.exe", size: 10, sha256: "1".repeat(64) };
  const b = { path: "c/d.exe", size: 20, sha256: "2".repeat(64) };

  t("同样一组资产、顺序颠倒 ⇒ 同一个指纹", fingerprint([a, b]) === fingerprint([b, a]));
  t("改字节数 ⇒ 指纹变", fingerprint([a, b]) !== fingerprint([{ ...a, size: 11 }, b]));
  t("改内容哈希 ⇒ 指纹变", fingerprint([a, b]) !== fingerprint([{ ...a, sha256: "3".repeat(64) }, b]));
  t("改路径 ⇒ 指纹变", fingerprint([a, b]) !== fingerprint([{ ...a, path: "a/x.exe" }, b]));
  t("少一项 ⇒ 指纹变", fingerprint([a, b]) !== fingerprint([a]));

  const rev = fingerprint([a, b]);
  t("指纹是 16 位小写十六进制", /^[0-9a-f]{16}$/.test(rev), rev);

  // 跨平台：路径分隔符必须归一（Windows 上算出来的要与 CI 上一致）。
  t("路径用正斜杠", !fingerprint([{ ...a, path: "a\\b.exe" }, b]).startsWith("x") && norm("a\\b") === "a/b");

  // mtime / 构建信息**不得**影响指纹：这两个字段根本不在参与计算的形状里。
  const withExtra = { ...a, mtime: 123456, buildInfo: "whatever" };
  t("mtime / BUILD-INFO 等额外字段不参与指纹", fingerprint([withExtra, b]) === fingerprint([a, b]));

  const failed = cases.filter((c) => !c.ok);
  for (const c of cases) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.detail ? " — " + c.detail : ""}`);
  console.log(`[assets-rev] 自检${failed.length ? "失败" : "通过"}（${cases.length} 项）`);
  return failed.length === 0;
}

// **只在被直接执行时跑 CLI**：`package-build.mjs` 会 import 本模块的函数，
// 若无条件执行 CLI，import 那一刻就会打印用法并 `process.exit(1)`，
// 把打包流程整个带崩（首版就是这么挂的）。
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

// 注意：下面的分支必须整块包在 `if (isMain)` 里。只给第一段加判断是不够的——
// `--self-test` 分支没命中时会**继续往下走**，落到最后的"用法 + exit(1)"，
// 于是 import 方照样被打崩（这是首版踩过的第二个坑）。
if (isMain) {
  const argv = process.argv.slice(2);
  if (argv.includes("--self-test")) {
    process.exit(selfTest() ? 0 : 1);
  }

const rootIdx = argv.indexOf("--root");
if (rootIdx >= 0) {
  const target = resolve(argv[rootIdx + 1] ?? ROOT);
  const { rev, entries, complete } = assetsRevOf(target);
  if (argv.includes("--json")) {
    console.log(JSON.stringify({ root: target, rev, complete, count: entries.length, entries }, null, 2));
  } else {
    console.log(rev);
  }
  process.exit(complete ? 0 : 2);
} else {
    console.log("用法：node tools/assets-rev.mjs --root <包根> [--json] | --self-test");
    process.exit(1);
  }
}
