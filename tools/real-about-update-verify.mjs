/**
 * 真机验证：「全部设置 → 关于」的自更新状态机（RFC 0012 决策 11）。
 *
 * 判据（都不依赖网络——本机多半连不上 raw.githubusercontent）：
 * 1. 关于页能打开，且出现「检查更新」按钮；
 * 2. 点「检查更新」后，状态**不会**停在 idle/checking，且**不会**显示成「已是最新」；
 *    连不上时必须是失败态（把「查不到」说成「最新」是决策 12 明确禁止的）；
 * 3. 失败时状态文案里带得出"检查更新失败"，而不是空串；
 * 4. 页面上不出现「下载更新」「重启并更新」——没有可下载版本时这两个按钮不该出现。
 */
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TMP = join(ROOT, "apps/desktop/src-tauri/target/tmp");
const DEV_ROOT = join(ROOT, "apps/desktop/src-tauri/target/release/dev");
const PORT = 9291;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STAMP = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
const OUT = join(TMP, `about-update-verify-${STAMP}.json`);

const names = readdirSync(DEV_ROOT, { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name.startsWith("dev-"))
  .map((e) => e.name)
  .sort();
const APP_DIR = join(DEV_ROOT, names[names.length - 1]);
const EXE = join(APP_DIR, "hamster-pouch-desktop.exe");

const child = spawn(EXE, [], {
  cwd: APP_DIR,
  env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` },
  stdio: "ignore",
});

let ws;
for (let i = 0; i < 80; i++) {
  try {
    const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
    const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (page) {
      ws = new WebSocket(page.webSocketDebuggerUrl);
      break;
    }
  } catch {
    /* 还没起来 */
  }
  await sleep(400);
}
if (!ws) {
  console.error("CDP 未就绪");
  process.exit(1);
}
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 1;
const pend = new Map();
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) {
    const x = pend.get(m.id);
    pend.delete(m.id);
    m.error ? x.rej(new Error(JSON.stringify(m.error))) : x.res(m.result);
  }
});
const send = (method, params = {}) =>
  new Promise((res, rej) => {
    const i = id++;
    pend.set(i, { res, rej });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
const ev = async (expr) => {
  const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description ?? "eval failed" };
  return r.result.value;
};

await send("Runtime.enable");
await sleep(6000);

const checks = [];
const record = (name, ok, detail) => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};

// 打开「设置 → 全部设置 → 关于」。
// 菜单栏在 .menubar，设置面板里再点「关于」。
const opened = await ev(`(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const all = (s) => Array.from(document.querySelectorAll(s));
  const txt = (e) => (e ? (e.textContent || "").trim() : "");
  const click = (el) => {
    if (!el) return false;
    const o = { bubbles: true, cancelable: true };
    el.dispatchEvent(new PointerEvent("pointerdown", { ...o, pointerId: 1, isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mousedown", o));
    el.dispatchEvent(new MouseEvent("mouseup", o));
    el.dispatchEvent(new MouseEvent("click", o));
    return true;
  };
  const btn = all(".menubar .menu-btn").find((b) => txt(b).includes("设置"));
  click(btn);
  await sleep(600);
  // 设置菜单下是「更多设置 ▸」，点它才进「全部设置」界面（不是「全部设置」这个文案）。
  const more = all(".menu-pop .menu-item").find((e) => txt(e).includes("更多设置"));
  click(more);
  await sleep(1500);
  // 「关于」是左侧大类里的一项（同级还有 界面 / 蓝图 / 面板 / 插件 / 语言 / MCP）。
  // 左侧大类是可点的 .settings-nav-item；直接用文本匹配会先命中 .settings-nav 容器本身。
  const about = all(".settings-nav-item").find((e) => txt(e) === "关于" || txt(e) === "About");
  click(about);
  await sleep(1200);
  return { menuOk: !!btn, moreOk: !!more, aboutOk: !!about };
})()`);

record("能打开「全部设置 → 关于」", opened?.aboutOk === true, JSON.stringify(opened));

const before = await ev(`(() => {
  const t = document.body.innerText || "";
  return {
    hasCheck: t.includes("检查更新"),
    hasDownload: t.includes("下载更新"),
    hasRestart: t.includes("重启并更新"),
  };
})()`);
record("关于页出现「检查更新」按钮", before?.hasCheck === true);

// 点「检查更新」，等它落定
await ev(`(() => {
  const all = Array.from(document.querySelectorAll("button"));
  const b = all.find((e) => (e.textContent || "").trim() === "检查更新");
  if (!b) return false;
  const o = { bubbles: true, cancelable: true };
  b.dispatchEvent(new MouseEvent("mousedown", o));
  b.dispatchEvent(new MouseEvent("mouseup", o));
  b.dispatchEvent(new MouseEvent("click", o));
  return true;
})()`);
// **轮询到落定**，不要定长等待：后端的清单请求有 20 s 全局超时，
// 定长 12 s 会把"仍在检查中"误判成"没有结果"（首版就是这么假红的）。
// 上限 45 s = 20 s 超时 + 前端往返余量。
for (let i = 0; i < 90; i++) {
  const settled = await ev(`(() => { const t = document.body.innerText || ""; return !t.includes("正在检查"); })()`);
  if (settled === true) break;
  await sleep(500);
}

const after = await ev(`(() => {
  const t = document.body.innerText || "";
  return {
    text: t.slice(0, 2000),
    hasChecking: t.includes("正在检查"),
    hasLatest: t.includes("您已是最新版本"),
    hasFailed: t.includes("检查更新失败"),
    hasDownload: t.includes("下载更新"),
    hasRestart: t.includes("重启并更新"),
  };
})()`);

record("点击后有结果（不再停在「正在检查」）", after?.hasChecking !== true);
record(
  "连不上时**不**谎报「已是最新」",
  after?.hasLatest !== true,
  after?.hasLatest ? "出现了「您已是最新版本」" : "",
);
record("失败态文案是「检查更新失败」", after?.hasFailed === true);
record("没有可下载版本时不显示「下载更新」", after?.hasDownload !== true);
record("没有待安装更新时不显示「重启并更新」", after?.hasRestart !== true);

try {
  child.kill();
} catch {
  /* 忽略 */
}

const failed = checks.filter((c) => !c.ok).length;
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify({ app: APP_DIR, at: new Date().toISOString(), checks, after }, null, 2));
console.log(`\n${checks.length - failed}/${checks.length} 通过 — 报告：${OUT}`);
process.exit(failed ? 1 : 0);
