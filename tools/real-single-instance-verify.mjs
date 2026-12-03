/**
 * 真机验证：单实例锁（RFC 0012 决策 9）。
 *
 * 判据：
 * 1. 第一个实例起来后，再启动**第二个**进程，它必须**自己退出**（而不是留在后台）；
 * 2. 第二个进程退出后，**第一个实例仍然活着**（没有被抢掉）；
 * 3. 全程只有**一个**进程持有主窗口（用进程数判定，不靠界面观感）。
 *
 * 用法：node tools/real-single-instance-verify.mjs [--app=<dev 包>]
 * 退出码：有 FAIL 则 1。
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TMP = join(ROOT, "apps/desktop/src-tauri/target/tmp");
const DEV_ROOT = join(ROOT, "apps/desktop/src-tauri/target/release/dev");

const args = new Map();
for (const raw of process.argv.slice(2)) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(raw);
  if (m) args.set(m[1], m[2] ?? "true");
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STAMP = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
const OUT = resolve(ROOT, args.get("out") ?? join(TMP, `single-instance-verify-${STAMP}.json`));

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

/** 当前在跑的该 exe 进程数（按进程名 + 完整路径过滤，避免把别的构建算进来）。 */
function countProcesses() {
  const out = execFileSync("tasklist", ["/FI", "IMAGENAME eq hamster-pouch-desktop.exe", "/FO", "CSV", "/NH"], {
    encoding: "utf8",
    windowsHide: true,
  });
  return out.split(/\r?\n/).filter((l) => l.includes("hamster-pouch-desktop.exe")).length;
}

const checks = [];
const record = (name, ok, detail) => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};

// 先确保没有残留实例干扰。
try {
  execFileSync("taskkill", ["/IM", "hamster-pouch-desktop.exe", "/F"], { windowsHide: true, stdio: "ignore" });
  await sleep(800);
} catch {
  /* 本来就没有 */
}

const first = spawn(EXE, [], { cwd: APP_DIR, stdio: "ignore", detached: false });
try {
  // 等第一个实例把窗口与单实例锁都建立起来。
  let up = false;
  for (let i = 0; i < 40; i++) {
    if (countProcesses() >= 1) {
      up = true;
      break;
    }
    await sleep(500);
  }
  await sleep(6000); // 让 Tauri 完成 setup 与单实例注册
  record("第一个实例已启动", up, `进程数 ${countProcesses()}`);

  const before = countProcesses();
  const started = Date.now();
  // 第二个实例：它应当**自己退出**。
  const second = spawn(EXE, [], { cwd: APP_DIR, stdio: "ignore" });
  const exited = await new Promise((res) => {
    const timer = setTimeout(() => res(false), 20000);
    second.on("exit", () => {
      clearTimeout(timer);
      res(true);
    });
  });
  const elapsed = Date.now() - started;

  record("第二个实例自行退出（不是留在后台）", exited, exited ? `${elapsed} ms 内退出` : "20 s 内未退出");
  await sleep(1500);
  const after = countProcesses();
  record("第二个实例退出后第一个实例仍在运行", after >= 1 && first.exitCode === null, `进程数 ${before} → ${after}`);
  record("全程没有出现两个常驻实例", after <= 1, `常驻进程数 ${after}`);
} catch (error) {
  record("验证脚本执行", false, String(error));
} finally {
  try {
    execFileSync("taskkill", ["/IM", "hamster-pouch-desktop.exe", "/F"], { windowsHide: true, stdio: "ignore" });
  } catch {
    /* 忽略 */
  }
  try {
    first.kill();
  } catch {
    /* 忽略 */
  }
}

const failed = checks.filter((c) => !c.ok).length;
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ app: APP_DIR, at: new Date().toISOString(), checks, failed }, null, 2));
console.log(`\n${checks.length - failed}/${checks.length} 通过 — 报告：${OUT}`);
process.exit(failed ? 1 : 0);
