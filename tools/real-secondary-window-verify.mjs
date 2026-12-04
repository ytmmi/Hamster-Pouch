/**
 * 真机验证：二级窗口（右键菜单 / 菜单栏下拉 / 工具条弹层）的收起（D257）。
 *
 * 判据来自用户 2026-12-04 口径：「二级窗口打开后，如果指针下一步操作不在此窗口上，
 * 二级窗口要进行消除，如右键窗口出现后，左键或右键其他地方」。
 *
 * 全部在**真实的 WebView2** 里派发真实事件，不 mock。
 *
 * 用法：node tools/real-secondary-window-verify.mjs [--port=9226]
 * 退出码：0 全通过 / 1 有 FAIL / 2 找不到开发包。
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const DEV_ROOT = join(ROOT, "apps/desktop/src-tauri/target/release/dev");
const TMP = join(ROOT, "apps/desktop/src-tauri/target/tmp");

const args = new Map();
for (const raw of process.argv.slice(2)) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(raw);
  if (m) args.set(m[1], m[2] ?? "true");
}
const PORT = Number(args.get("port") ?? 9226);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let names = [];
try {
  names = readdirSync(DEV_ROOT, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.startsWith("dev-"))
    .map((e) => e.name)
    .sort();
} catch {
  /* 下面报错 */
}
if (names.length === 0) {
  console.error("找不到开发包目录：" + DEV_ROOT);
  process.exit(2);
}
const APP_DIR = join(DEV_ROOT, names[names.length - 1]);
const EXE = join(APP_DIR, "hamster-pouch-desktop.exe");
if (!existsSync(EXE)) {
  console.error("找不到 app：" + EXE);
  process.exit(2);
}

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
        if (this.pending.delete(id)) rej(new Error("CDP timeout: " + method));
      }, 120000);
    });
  }
  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      const d = res.exceptionDetails.exception && res.exceptionDetails.exception.description;
      throw new Error(d || "eval failed");
    }
    return res.result.value;
  }
  close() {
    try {
      this.ws.close();
    } catch {
      /* closed */
    }
  }
}

const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log((ok ? "PASS " : "FAIL ") + name + (detail ? " — " + JSON.stringify(detail) : ""));
};

console.log("[real] launch " + EXE);
const app = spawn(EXE, [], {
  cwd: APP_DIR,
  stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + PORT },
});
let appLog = "";
app.stdout.on("data", (d) => (appLog += d.toString()));
app.stderr.on("data", (d) => (appLog += d.toString()));
const cleanup = () => {
  try {
    app.kill();
  } catch {
    /* gone */
  }
};
process.on("exit", cleanup);

function reportAndExit(code) {
  try {
    mkdirSync(TMP, { recursive: true });
    writeFileSync(
      join(TMP, "secondary-window-verify.json"),
      JSON.stringify({ at: new Date().toISOString(), results, appLog: appLog.slice(-4000) }, null, 2),
    );
  } catch {
    /* 报告写不进去不影响判定 */
  }
  cleanup();
  process.exit(code);
}

const deadline = Date.now() + 60000;
let target = null;
for (;;) {
  try {
    const list = await (await fetch("http://127.0.0.1:" + PORT + "/json/list")).json();
    target = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (target) break;
  } catch {
    /* not up yet */
  }
  if (Date.now() > deadline) {
    console.error("WebView2 did not expose CDP. app log:\n" + appLog);
    cleanup();
    process.exit(2);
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
cdp.ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.method === "Page.javascriptDialogOpening") {
    void cdp.send("Page.handleJavaScriptDialog", { accept: true });
  }
});
for (let i = 0; i < 200; i++) {
  const ready = await cdp.eval("!!document.querySelector('.dv-dockview, .app-root, #root')");
  if (ready) break;
  await sleep(300);
}
await sleep(4000);

/** 页面内注入的鼠标手势工具（真实事件，不 mock）。 */
const HELPERS = [
  "const __hp = {",
  "  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),",
  "  menus: () => Array.from(document.querySelectorAll('.context-menu')),",
  "  down: (el, type, x, y) => { const o = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }; el.dispatchEvent(new MouseEvent(type, o)); },",
  "  press: (el, x, y) => {",
  "    const o = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 };",
  "    el.dispatchEvent(new PointerEvent('pointerdown', { ...o, pointerId: 1, isPrimary: true }));",
  "    el.dispatchEvent(new MouseEvent('mousedown', o));",
  "    el.dispatchEvent(new PointerEvent('pointerup', { ...o, pointerId: 1, isPrimary: true }));",
  "    el.dispatchEvent(new MouseEvent('mouseup', o));",
  "    el.dispatchEvent(new MouseEvent('click', o));",
  "  },",
  "  right: (el, x, y) => {",
  "    const o = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 2 };",
  "    el.dispatchEvent(new MouseEvent('mousedown', o));",
  "    el.dispatchEvent(new MouseEvent('contextmenu', o));",
  "    el.dispatchEvent(new MouseEvent('mouseup', o));",
  "  },",
  "};",
].join("\n");

const wrap = (body) => "(async () => {" + HELPERS + body + "\n})()";

// ---- 1. 右键缩略图 → 菜单出现 ----
const opened = await cdp.eval(wrap([
  "  const cell = document.querySelector('.mp-cell');",
  "  if (!cell) return { ok: false, reason: 'no mp-cell' };",
  "  const r = cell.getBoundingClientRect();",
  "  __hp.right(cell, r.left + r.width / 2, r.top + r.height / 2);",
  "  await __hp.sleep(400);",
  "  return { ok: __hp.menus().length === 1, menus: __hp.menus().length };",
].join("\n")));
record("右键缩略图 → 只有一个右键菜单", opened && opened.ok === true, opened);
if (!opened || !opened.ok) reportAndExit(1);

// ---- 2. 在别处按下左键 → 菜单消失 ----
const leftAway = await cdp.eval(wrap([
  "  const panel = document.querySelector('.mp-panel');",
  "  const r = panel.getBoundingClientRect();",
  "  __hp.down(panel, 'mousedown', r.left + 4, r.top + 4);",
  "  await __hp.sleep(300);",
  "  return { menus: __hp.menus().length };",
].join("\n")));
record("在别处按下左键 → 右键菜单收起", leftAway && leftAway.menus === 0, leftAway);

// ---- 3. 在别处按下右键 → 旧菜单先收起，不会两个叠着 ----
const rightAway = await cdp.eval(wrap([
  "  const cell = document.querySelector('.mp-cell');",
  "  const ra = cell.getBoundingClientRect();",
  "  __hp.right(cell, ra.left + ra.width / 2, ra.top + ra.height / 2);",
  "  await __hp.sleep(400);",
  "  const afterFirst = __hp.menus().length;",
  "  const bar = document.querySelector('.mp-toolbar') || document.querySelector('.mp-panel');",
  "  const rb = bar.getBoundingClientRect();",
  "  const x = rb.left + rb.width / 2;",
  "  const y = rb.top + 4;",
  "  __hp.down(document.elementFromPoint(x, y) || bar, 'mousedown', x, y);",
  "  await __hp.sleep(400);",
  "  return { afterFirst, afterSecond: __hp.menus().length };",
].join("\n")));
record("在别处按下右键 → 旧菜单先收起（不会两个叠着）",
  rightAway && rightAway.afterFirst === 1 && rightAway.afterSecond === 0, rightAway);

// ---- 4. 点在菜单内部 → 不收起 ----
const insideMenu = await cdp.eval(wrap([
  "  const cell = document.querySelector('.mp-cell');",
  "  const r = cell.getBoundingClientRect();",
  "  __hp.right(cell, r.left + r.width / 2, r.top + r.height / 2);",
  "  await __hp.sleep(400);",
  "  const menu = __hp.menus()[0];",
  "  if (!menu) return { ok: false, reason: 'menu not open' };",
  "  const item = menu.querySelector('.menu-item');",
  "  const ri = item.getBoundingClientRect();",
  "  __hp.down(item, 'mousedown', ri.left + ri.width / 2, ri.top + ri.height / 2);",
  "  await __hp.sleep(300);",
  "  return { ok: __hp.menus().length === 1, menus: __hp.menus().length };",
].join("\n")));
record("在菜单内部按下 → 菜单不收起", insideMenu && insideMenu.ok === true, insideMenu);

// ---- 5. 从菜单内部按住拖到外面松开 → 不收起 ----
const dragOut = await cdp.eval(wrap([
  "  const menu = __hp.menus()[0];",
  "  if (!menu) return { ok: false, reason: 'menu not open' };",
  "  const head = menu.querySelector('.menu-item') || menu;",
  "  const rh = head.getBoundingClientRect();",
  "  __hp.down(head, 'mousedown', rh.left + rh.width / 2, rh.top + rh.height / 2);",
  "  await __hp.sleep(120);",
  "  const panel = document.querySelector('.mp-panel');",
  "  const rp = panel.getBoundingClientRect();",
  "  __hp.down(document.body, 'mousedown', Math.max(2, rp.left - 12), Math.max(2, rp.top - 12));",
  "  await __hp.sleep(250);",
  "  const afterDrag = __hp.menus().length;",
  "  document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));",
  "  return { ok: afterDrag === 1, afterDrag };",
].join("\n")));
record("从菜单里拖到外面松手 → 菜单不收起（拖动不是「点了别处」）", dragOut && dragOut.ok === true, dragOut);

// ---- 6. Esc → 收起 ----
const esc = await cdp.eval(wrap([
  "  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));",
  "  await __hp.sleep(300);",
  "  return { menus: __hp.menus().length };",
].join("\n")));
record("按 Esc → 右键菜单收起", esc && esc.menus === 0, esc);

// ---- 7. 菜单栏下拉：点别处收起；按下自己的按钮时不被提前关掉 ----
const barMenu = await cdp.eval(wrap([
  "  const btn = Array.from(document.querySelectorAll('.menubar .menu-btn')).find((b) => /窗口|Window/.test((b.textContent || '').trim()));",
  "  if (!btn) return { ok: false, reason: 'no window button' };",
  "  const rb = btn.getBoundingClientRect();",
  "  __hp.press(btn, rb.left + 4, rb.top + 4);",
  "  await __hp.sleep(400);",
  "  const openCount = document.querySelectorAll('.menu-pop').length;",
  "  const panel = document.querySelector('.mp-panel');",
  "  const rp = panel.getBoundingClientRect();",
  "  __hp.down(panel, 'mousedown', rp.left + 6, rp.top + 6);",
  "  await __hp.sleep(350);",
  "  const afterAway = document.querySelectorAll('.menu-pop').length;",
  "  __hp.press(btn, rb.left + 4, rb.top + 4);",
  "  await __hp.sleep(350);",
  "  const reopened = document.querySelectorAll('.menu-pop').length;",
  "  __hp.down(btn, 'mousedown', rb.left + 4, rb.top + 4);",
  "  await __hp.sleep(250);",
  "  const afterSelf = document.querySelectorAll('.menu-pop').length;",
  "  return { ok: openCount === 1 && afterAway === 0 && reopened === 1 && afterSelf === 1, openCount, afterAway, reopened, afterSelf };",
].join("\n")));
record("菜单栏下拉：点别处收起；按下自己的按钮时不被统一判据提前关掉", barMenu && barMenu.ok === true, barMenu);

// ---- 8. 工具条下拉：点在弹层里不收起、点别处收起、再点按钮能重新打开 ----
const dropdown = await cdp.eval(wrap([
  "  const btn = Array.from(document.querySelectorAll('button.mp-dd')).find((b) => /视图|View/.test(b.innerText || ''));",
  "  if (!btn) return { ok: false, reason: 'no view dropdown' };",
  "  const rb = btn.getBoundingClientRect();",
  "  __hp.press(btn, rb.left + rb.width / 2, rb.top + rb.height / 2);",
  "  await __hp.sleep(400);",
  "  const opened = __hp.menus().length;",
  "  const menu = __hp.menus()[0];",
  "  let inside = null;",
  "  if (menu) {",
  "    const item = menu.querySelector('.menu-item');",
  "    const ri = item.getBoundingClientRect();",
  "    __hp.down(item, 'mousedown', ri.left + ri.width / 2, ri.top + ri.height / 2);",
  "    await __hp.sleep(250);",
  "    inside = __hp.menus().length;",
  "  }",
  "  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));",
  "  await __hp.sleep(300);",
  "  const afterEsc = __hp.menus().length;",
  "  const btn2 = Array.from(document.querySelectorAll('button.mp-dd')).find((b) => /视图|View/.test(b.innerText || ''));",
  "  const rb2 = btn2.getBoundingClientRect();",
  "  __hp.press(btn2, rb2.left + rb2.width / 2, rb2.top + rb2.height / 2);",
  "  await __hp.sleep(450);",
  "  const reopened = __hp.menus().length;",
  "  const expanded = btn2.getAttribute('aria-expanded');",
  "  const panel = document.querySelector('.mp-panel');",
  "  const rp = panel.getBoundingClientRect();",
  "  __hp.down(panel, 'mousedown', rp.left + 6, rp.bottom - 6);",
  "  await __hp.sleep(300);",
  "  const afterAway = __hp.menus().length;",
  "  return { ok: opened === 1 && inside === 1 && afterEsc === 0 && reopened === 1 && afterAway === 0, opened, inside, afterEsc, reopened, expanded, afterAway };",
].join("\n")));
record("工具条下拉：弹层内不收起、点别处收起、再点按钮能重新打开", dropdown && dropdown.ok === true, dropdown);

const failed = results.filter((r) => !r.ok);
console.log("\n" + (results.length - failed.length) + "/" + results.length + " 通过");
cdp.close();
reportAndExit(failed.length === 0 ? 0 : 1);
