/**
 * `latest.json` 的静态门禁（RFC 0012 决策 2 / §5 第 4 条）。
 *
 * 这是 RFC 0012 唯一新增的「静默失效」通道的防线。原文说得很直白：
 * **`latest.json` 忘了回写，用户就永远收不到更新，而且看起来和「已是最新」一模一样。**
 * 这条通道没有别的兜底——客户端拿到旧 manifest 只会得出「已是最新」。
 *
 * 所以这里做的是**发布期**断言，不是运行期断言：
 * 1. `schema` 必须是 1；
 * 2. `version` 必须与 `tools/versions.json` 的 **release** 字段逐字相同——
 *    这是「忘了改就红」那条防线；开发管线的四段版本一律拒绝；
 * 3. `exe.sha256` / `full_package.sha256` 是 64 位小写十六进制；
 * 4. `assets_rev` 是 16 位小写十六进制；
 * 5. 两个 URL 必须是 https + github.com + 本仓 releases/download 前缀（与 Rust 侧
 *    `validate_download_url` **同一条规则**，两边任一放宽都会变成绕过）；
 * 6. `full_package.url` 的文件名必须逐字取自 `tools/artifact-name.mjs`（D153 的唯一命名源）——
 *    两边各拼一次名字，正是最容易悄悄错开的地方。
 *
 * 本地只做静态断言：本地构建的哈希与发布产物必然不同，**不能**拿本地包去比哈希。
 *
 * 用法：node tools/check-manifest.mjs [--manifest latest.json]
 * 退出码：0 通过 / 1 失败。
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const SHA256 = /^[0-9a-f]{64}$/;
const ASSETS_REV = /^[0-9a-f]{16}$/;
const ALLOWED_PREFIX = "https://github.com/ytmmi/Hamster-Pouch/releases/download/";
const RELEASE_VERSION = /^\d+\.\d+\.\d+(?:-(?:beta|alpha|rc)[A-Za-z0-9.]*)?$/;

const cases = [];
const check = (name, ok, detail) => {
  cases.push({ name, ok, detail });
};

function main() {
  const argv = process.argv.slice(2);
  const idx = argv.indexOf("--manifest");
  const path = resolve(ROOT, idx >= 0 ? argv[idx + 1] : "latest.json");

  if (!existsSync(path)) {
    // 仓库根还没有 latest.json（首次发布前）⇒ 明确说明，而不是"假装通过"。
    console.log(`[check-manifest] 跳过：${path} 不存在（首次发布前属正常；发布流程会生成它）`);
    console.log("[check-manifest] 文件存在后本门禁会强制校验版本一致性与 URL 白名单");
    return 0;
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    check("latest.json 是合法 JSON", false, String(error));
    return report();
  }
  check("latest.json 是合法 JSON", true);

  check("schema 必须是 1", manifest.schema === 1, String(manifest.schema));

  // 版本必须与发布版本逐字相同——「忘了回写」的唯一防线。
  const versions = JSON.parse(readFileSync(join(ROOT, "tools", "versions.json"), "utf8"));
  const release = String(versions.release ?? "");
  check(
    "version 与 tools/versions.json 的 release 逐字一致",
    manifest.version === release,
    `manifest=${manifest.version} versions.json=${release}`,
  );
  check("version 形状是发布管线（三段，拒绝四段 -Alpha）", RELEASE_VERSION.test(String(manifest.version)), String(manifest.version));

  for (const key of ["exe", "full_package"]) {
    const asset = manifest[key] ?? {};
    check(`${key}.sha256 是 64 位小写十六进制`, SHA256.test(String(asset.sha256)), String(asset.sha256).slice(0, 12) + "…");
    check(
      `${key}.url 过白名单（https + github.com + 本仓 releases/download）`,
      typeof asset.url === "string" && asset.url.startsWith(ALLOWED_PREFIX),
      String(asset.url),
    );
  }

  check("assets_rev 是 16 位小写十六进制", ASSETS_REV.test(String(manifest.assets_rev)), String(manifest.assets_rev));
  check("migrations 是布尔", typeof manifest.migrations === "boolean", String(manifest.migrations));

  // full_package 的包名必须来自唯一命名源（D153）。
  const expected = expectedZipName(manifest.version, "full");
  check(
    "full_package.url 的文件名取自 artifact-name.mjs（唯一命名源）",
    typeof manifest.full_package?.url === "string" &&
      (manifest.full_package.url.endsWith(`/${expected}`) ||
        manifest.full_package.url.endsWith(`/${expectedZipName(manifest.version, "")}`)),
    `期望以 /${expected} 结尾，实际 ${manifest.full_package?.url}`,
  );
  if (manifest.lite_package) {
    const lp = manifest.lite_package;
    const expectedLite = expectedZipName(manifest.version, "lite");
    check("lite_package.sha256 是 64 位小写十六进制", SHA256.test(String(lp.sha256)), String(lp.sha256).slice(0, 12) + "…");
    check(
      "lite_package.url 过白名单且包名取自 artifact-name.mjs",
      typeof lp.url === "string" && lp.url.startsWith(ALLOWED_PREFIX) && lp.url.endsWith(`/${expectedLite}`),
      String(lp.url),
    );
  }
  if (Array.isArray(manifest.components)) {
    const allowedComps = new Set(["hp-doc-worker.exe", "hp_heif.dll"]);
    for (const comp of manifest.components) {
      check(
        `component(${comp.name}) 名称在白名单内`,
        allowedComps.has(String(comp.name)),
        String(comp.name),
      );
      check(
        `component(${comp.name}).sha256 是 64 位小写十六进制`,
        SHA256.test(String(comp.sha256)),
        String(comp.sha256).slice(0, 12) + "…",
      );
      check(
        `component(${comp.name}).url 过白名单`,
        typeof comp.url === "string" && comp.url.startsWith(ALLOWED_PREFIX),
        String(comp.url),
      );
    }
  }

  return report();
}

/** 用唯一命名源算出该版本的 zip 名；算不出就当作失败（而不是静默跳过）。 */
function expectedZipName(version, variant = "") {
  try {
    const args = [join(ROOT, "tools", "artifact-name.mjs"), "--version", String(version)];
    if (variant) args.push("--variant", variant);
    args.push("--zip");
    const out = execFileSync("node", args, {
      encoding: "utf8",
    });
    return out.trim();
  } catch {
    return `<artifact-name 计算失败：${version}>`;
  }
}

function report() {
  for (const c of cases) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.detail ? " — " + c.detail : ""}`);
  const failed = cases.filter((c) => !c.ok).length;
  console.log(`\n[check-manifest] ${cases.length - failed}/${cases.length} 通过`);
  return failed ? 1 : 0;
}

process.exit(main());
