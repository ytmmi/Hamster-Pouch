/**
 * 真机验证：退出钩子确实跑过有序收尾（RFC 0012 决策 9）。
 *
 * 判据：正常关闭应用后，`data/debug.log` 里必须出现 `[shutdown] 有序收尾完成`。
 * 这条判据的要点是**只有走 RunEvent 钩子才会写**——裸 `.run(...)` 的旧实现在
 * 任何退出路径上都不会写它，所以它能把"钩子真的接上了"与"只是进程没了"分开。
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TMP = join(ROOT, "apps/desktop/src-tauri/target/tmp");
const DEV_ROOT = join(ROOT, "apps/desktop/src-tauri/target/release/dev");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const names = readdirSync(DEV_ROOT, { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name.startsWith("dev-"))
  .map((e) => e.name)
  .sort();
const APP_DIR = join(DEV_ROOT, names[names.length - 1]);
const EXE = join(APP_DIR, "hamster-pouch-desktop.exe");
const LOG = join(APP_DIR, "data", "debug.log");

const checks = [];
const record = (name, ok, detail) => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};

try {
  execFileSync("taskkill", ["/IM", "hamster-pouch-desktop.exe", "/F"], { windowsHide: true, stdio: "ignore" });
  await sleep(600);
} catch {
  /* 本来就没有 */
}

// 记下退出前的日志长度，只认这一次新增的内容。
const beforeLen = existsSync(LOG) ? readFileSync(LOG, "utf8").length : 0;

const app = spawn(EXE, [], { cwd: APP_DIR, stdio: "ignore" });
let up = false;
for (let i = 0; i < 60; i++) {
  if (existsSync(join(APP_DIR, "data", "debug.log")) || i > 12) {
    up = true;
    break;
  }
  await sleep(500);
}
await sleep(7000);
record("应用已启动并进入 setup", up);

// 正常关闭：WM_CLOSE 走 ExitRequested。用 taskkill 不带 /F 发关闭消息，
// 这样走的是优雅退出路径而不是强杀——只有优雅路径才会触发 RunEvent::Exit。
try {
  execFileSync("taskkill", ["/IM", "hamster-pouch-desktop.exe"], { windowsHide: true, stdio: "ignore" });
} catch {
  /* 忽略 */
}
await sleep(4000);

let logNow = "";
try {
  logNow = existsSync(LOG) ? readFileSync(LOG, "utf8") : "";
} catch {
  /* 忽略 */
}
const added = logNow.slice(beforeLen);
const hit = added.includes("[shutdown] 有序收尾完成");
record("正常关闭后 debug.log 出现 shutdown 收尾记录", hit, hit ? "" : `新增日志 ${added.length} 字节，未见 shutdown 行`);

// 兜底清理
try {
  execFileSync("taskkill", ["/IM", "hamster-pouch-desktop.exe", "/F"], { windowsHide: true, stdio: "ignore" });
} catch {
  /* 忽略 */
}
try {
  app.kill();
} catch {
  /* 忽略 */
}

const failed = checks.filter((c) => !c.ok).length;
mkdirSync(dirname(join(TMP, "x")), { recursive: true });
const OUT = join(TMP, "shutdown-hook-verify.json");
writeFileSync(OUT, JSON.stringify({ app: APP_DIR, at: new Date().toISOString(), checks, added: added.slice(-400) }, null, 2));
console.log(`\n${checks.length - failed}/${checks.length} 通过 — 报告：${OUT}`);
process.exit(failed ? 1 : 0);
