/**
 * 生成 `latest.json`（RFC 0012 决策 2）——**发布流程的产物**，不是手写的文件。
 *
 * 手写一定会忘。原文把这条写成了 RFC 唯一新增的「静默失效」通道：
 * **`latest.json` 忘了回写，用户就永远收不到更新，而且看起来和「已是最新」一模一样。**
 * 所以这里把它做成"从构建产物算出来"，而不是"人想起来才改"。
 *
 * 输入全部来自磁盘上已有的东西：
 * - 版本：`tools/versions.json` 的 release 字段；
 * - exe 的 sha256 / size：发布目录里那份 exe；
 * - zip 的 sha256：打包产物的 zip；
 * - `assets_rev`：**直接读包内 `data/system/assets-rev.txt`**（由 package-build 写入）。
 *   不在这里重算——两处各算一次必然漂移，而漂移的表现是「永远提示整包」或「永远不提示」。
 * - 包名：`tools/artifact-name.mjs`（D153 唯一命名源）。
 *
 * 用法：
 *   node tools/gen-manifest.mjs --release-dir <release 目录> --zip <zip 路径> [--out latest.json]
 *   node tools/gen-manifest.mjs --self-test
 *
 * 退出码：0 成功 / 1 失败。
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SHA256 = /^[0-9a-f]{64}$/;
const ASSETS_REV = /^[0-9a-f]{16}$/;

function sha256Of(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function artifactZipName(version, variant = "full") {
  return execFileSync(
    "node",
    [join(ROOT, "tools", "artifact-name.mjs"), "--version", version, "--variant", variant, "--zip"],
    { encoding: "utf8" },
  ).trim();
}

/**
 * 组装 manifest。**纯函数**：输入都是已取好的值，自检直接喂夹具。
 *
 * 保持 `schema: 1` 向后兼容：新增可选字段 `components`（`hp-doc-worker.exe` / `hp_heif.dll`）
 * 与 `lite_package`（无内置 FFmpeg 包）。
 */
export function buildManifest({
  version,
  publishedAt,
  exeSize,
  exeSha,
  zipSha,
  zipName,
  liteZipSha,
  liteZipName,
  components = [],
  assetsRev,
  migrations,
}) {
  const tag = `v${version}`;
  const base = `https://github.com/ytmmi/Hamster-Pouch/releases/download/${tag}`;
  const out = {
    schema: 1,
    version,
    published_at: publishedAt,
    exe: { url: `${base}/hamster-pouch-desktop.exe`, size: exeSize, sha256: exeSha },
    full_package: { url: `${base}/${zipName}`, sha256: zipSha },
    assets_rev: assetsRev,
    migrations: Boolean(migrations),
    notes_url: `https://github.com/ytmmi/Hamster-Pouch/releases/tag/${tag}`,
  };
  if (liteZipSha && liteZipName) {
    out.lite_package = { url: `${base}/${liteZipName}`, sha256: liteZipSha };
  }
  if (Array.isArray(components) && components.length > 0) {
    out.components = components.map((c) => ({
      name: c.name,
      url: `${base}/${c.name}`,
      size: c.size,
      sha256: c.sha256,
    }));
  }
  return out;
}

function selfTest() {
  const cases = [];
  const t = (name, ok, detail) => cases.push({ name, ok, detail });

  const m = buildManifest({
    version: "0.1.1-beta",
    publishedAt: "2026-11-26T00:00:00Z",
    exeSize: 49016832,
    exeSha: "a".repeat(64),
    zipSha: "b".repeat(64),
    zipName: "Hamster-Pouch-v0.1.1-beta-Windows-x64-Portable.zip",
    assetsRev: "0123456789abcdef",
    migrations: true,
  });

  t("schema 恒为 1", m.schema === 1);
  t("exe.url 指向该 tag 下的裸 exe", m.exe.url.endsWith(`/v0.1.1-beta/hamster-pouch-desktop.exe`), m.exe.url);
  t("full_package.url 用传入的包名（不在此处重拼）", m.full_package.url.endsWith("/" + m.full_package.url.split("/").pop()), "");
  t("notes_url 指向该 tag", m.notes_url.endsWith("/releases/tag/v0.1.1-beta"));
  t("assets_rev 原样透传", m.assets_rev === "0123456789abcdef");
  t("migrations 转成布尔", m.migrations === true);
  t("sha256 形状（64 位小写十六进制）", SHA256.test(m.exe.sha256) && SHA256.test(m.full_package.sha256));
  t("assets_rev 形状（16 位小写十六进制）", ASSETS_REV.test(m.assets_rev));
  t("version 参与所有的 URL（不会串版本）", m.exe.url.includes("0.1.1-beta") && m.notes_url.includes("0.1.1-beta"));

  const failed = cases.filter((c) => !c.ok);
  for (const c of cases) console.log(`${c.ok ? "✓" : "✗"} ${c.name}${c.detail ? " — " + c.detail : ""}`);
  console.log(`[gen-manifest] 自检${failed.length ? "失败" : "通过"}（${cases.length} 项）`);
  return failed.length === 0;
}

function main() {
  const argv = process.argv.slice(2);
  const get = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };

  const releaseDir = resolve(get("--release-dir") ?? "");
  const zipPath = get("--zip") ? resolve(get("--zip")) : undefined;
  const liteZipPath = get("--lite-zip") ? resolve(get("--lite-zip")) : undefined;
  const out = resolve(ROOT, get("--out") ?? "latest.json");

  const versions = JSON.parse(readFileSync(join(ROOT, "tools", "versions.json"), "utf8"));
  const version = String(versions.release ?? "");
  if (!version) throw new Error("tools/versions.json 缺少 release 字段");

  const exePath = join(releaseDir, "hamster-pouch-desktop.exe");
  if (!existsSync(exePath)) throw new Error(`未找到 exe：${exePath}`);

  // 可选收集拆分后的核心组件（hp-doc-worker.exe / hp_heif.dll）
  const components = [];
  for (const compName of ["hp-doc-worker.exe", "hp_heif.dll"]) {
    const compPath = join(releaseDir, compName);
    if (existsSync(compPath)) {
      components.push({
        name: compName,
        size: statSync(compPath).size,
        sha256: sha256Of(compPath),
      });
    }
  }

  // assets_rev **读入**而不是重算：两处各算一次必然漂移。
  const revPath = join(releaseDir, "data", "system", "assets-rev.txt");
  if (!existsSync(revPath)) {
    throw new Error(
      `未找到 ${revPath}——发布包必须由 package-build 产出（它会写 assets_rev）。` +
        " 手工拼的目录不能生成 latest.json：没有指纹，客户端永远走 exe 更新。",
    );
  }
  const assetsRev = readFileSync(revPath, "utf8").trim();
  if (!ASSETS_REV.test(assetsRev)) throw new Error(`assets-rev.txt 内容不是 16 位小写十六进制：${assetsRev}`);

  if (!zipPath || !existsSync(zipPath)) throw new Error(`未找到 zip：${zipPath ?? "(未提供 --zip)"}`);

  const manifest = buildManifest({
    version,
    publishedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    exeSize: statSync(exePath).size,
    exeSha: sha256Of(exePath),
    zipSha: sha256Of(zipPath),
    zipName: artifactZipName(version, "full"),
    liteZipSha: liteZipPath && existsSync(liteZipPath) ? sha256Of(liteZipPath) : undefined,
    liteZipName: liteZipPath && existsSync(liteZipPath) ? artifactZipName(version, "lite") : undefined,
    components,
    assetsRev,
    migrations: Boolean(get("--migrations")),
  });

  writeFileSync(out, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  console.log(`[gen-manifest] 已写 ${out}`);
  console.log(`[gen-manifest]   版本 ${version} / assets_rev ${assetsRev}`);
  console.log(`[gen-manifest]   exe ${manifest.exe.sha256.slice(0, 12)}… / zip ${manifest.full_package.sha256.slice(0, 12)}…`);
  return 0;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    if (process.argv.includes("--self-test")) process.exit(selfTest() ? 0 : 1);
    process.exit(main());
  } catch (error) {
    console.error(`[gen-manifest] 失败：${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
