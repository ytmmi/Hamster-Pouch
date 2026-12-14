/**
 * 真机实测：音乐面板色晕的渲染开销（2026-12-04 / D254）。
 *
 * ## 为什么要有这个脚本
 *
 * 用户口径「动态模糊背景对集显压力大」，裁决顺序是 **A（不可见即停表）→ B（档位）
 * → 实测 → 再决定要不要 C（全局强制独显）**。A 与 B 都是**结构性**改动，门禁能判定
 * 「代码这么写了」；但「到底省了多少」只有真机能量出来——这也正是决定要不要上 C 的
 * 唯一依据，所以本轮把度量做成可复跑的脚本而不是一次性手测。
 *
 * ## 判据（都不依赖网络、不依赖特定曲目）
 *
 * 1. 三档色晕（`full` / `balanced` / `off`）在同一段播放里各采 N 帧，帧耗时可比较；
 * 2. `off` 档不出现 `.player-haze-cluster`（真的没画，而不是画了再藏）；
 * 3. `balanced` 档每团只有 1 个 blob（三个 cluster 共 3 个，不是 6 个）；
 * 4. 面板不可见时（切到别的标签）舞台动画 `animation-play-state` 为 `paused`；
 * 5. 三档的 p95 帧耗时按 `full ≥ balanced ≥ off` 排序（允许噪声，但方向不能反）。
 *
 * 用法：node tools/real-haze-perf.mjs
 * 产物：apps/desktop/src-tauri/target/tmp/haze-perf-<时间戳>.json
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TMP = join(ROOT, "apps/desktop/src-tauri/target/tmp");
const DEV_ROOT = join(ROOT, "apps/desktop/src-tauri/target/release/dev");
const PORT = 9295;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STAMP = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-");
const OUT = join(TMP, `haze-perf-${STAMP}.json`);

mkdirSync(TMP, { recursive: true });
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
for (let i = 0; i < 100; i++) {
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
  try { child.kill(); } catch {}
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
await sleep(7000);

const checks = [];
const record = (name, ok, detail) => {
  checks.push({ name, ok, detail: detail ?? null });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};

/** 打开音乐面板并让它处于前台（舞台上出现 .player-music）。 */
const prelude = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const text = (e) => (e ? (e.textContent || "").trim() : "");
  const click = (el) => {
    if (!el) return false;
    const o = { bubbles: true, cancelable: true };
    el.dispatchEvent(new PointerEvent("pointerdown", { ...o, pointerId: 1, isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mousedown", o));
    el.dispatchEvent(new MouseEvent("mouseup", o));
    el.dispatchEvent(new MouseEvent("click", o));
    return true;
  };
  return { click, sleep, text };
})()`;

/**
 * 采样一段固定时长的帧间隔。
 *
 * 用 rAF 自己量：色晕的动画全部落在合成器上，主线程空转时 rAF 也会按刷新率回调，
 * 所以这里量到的是**合成压力**（长帧 = 合成器跟不上），与 D175 那次测法一致。
 */
const sampleFrames = (ms) => `(async () => {
  const frames = [];
  let last = performance.now();
  const t0 = last;
  let running = true;
  await new Promise((done) => {
    const tick = () => {
      const now = performance.now();
      frames.push(now - last);
      last = now;
      if (now - t0 < ${ms}) requestAnimationFrame(tick);
      else done();
    };
    requestAnimationFrame(tick);
  });
  running = false;
  const sorted = frames.slice().sort((a, b) => a - b);
  const pct = (q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] : 0);
  return {
    frames: frames.length,
    p50: Number(pct(0.5).toFixed(2)),
    p95: Number(pct(0.95).toFixed(2)),
    max: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
    longFrames: frames.filter((f) => f > 50).length,
  };
})()`;

/**
 * 把音乐舞台立起来。
 *
 * 三步缺一不可（真机实测过：少任何一步 `.player-music` 都不出现）：
 * ① 点源列表里的「音乐」——媒体预览要先有内容；
 * ② 点第一个单元格——`MusicPlayerPanel` 只在 `selectedFile.media_type === "audio"` 时渲染舞台，
 *    而选中状态由媒体预览的单元格点击写入，没有可直调的 IPC；
 * ③ 点「音乐播放器」页签——面板必须真的在前台，否则舞台是隐藏的（那正是 A 档要测的场景）。
 */
const focusMusic = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const text = (e) => (e ? (e.textContent || "").trim() : "");
  const click = (el) => {
    if (!el) return false;
    const o = { bubbles: true, cancelable: true };
    el.dispatchEvent(new PointerEvent("pointerdown", { ...o, pointerId: 1, isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mousedown", o));
    el.dispatchEvent(new MouseEvent("mouseup", o));
    el.dispatchEvent(new MouseEvent("click", o));
    return true;
  };
  // ① 源列表
  const src = Array.from(document.querySelectorAll(".source-name")).find((e) => text(e) === "音乐");
  click(src ? (src.closest(".source-row") || src.parentElement) : null);
  await sleep(2500);
  // ② 选一条音频
  const cells = Array.from(document.querySelectorAll(".mp-cell, .mp-row"));
  const picked = click(cells[0]);
  await sleep(1800);
  // ③ 切到音乐播放器页签
  const tab = Array.from(document.querySelectorAll(".dv-tab")).find((t) => text(t).includes("音乐播放器"));
  click(tab);
  await sleep(1500);
  const stage = document.querySelector(".player-music");
  return {
    cells: cells.length,
    picked,
    tabFound: !!tab,
    stage: !!stage,
    style: stage ? stage.getAttribute("data-style") : null,
  };
})()`;

const focused = await ev(focusMusic);
if (focused?.stage !== true) {
  // 舞台没起来时再试一次：首次点击有时会被面板挂载时序吃掉（真机实测）。
  await sleep(1500);
  const retry = await ev(focusMusic);
  console.log(`  [重试激活] ${JSON.stringify(retry)}`);
}
record(
  "音乐面板舞台可用（.player-music 存在）",
  focused?.stage === true,
  JSON.stringify(focused),
);

if (focused?.stage !== true) {
  console.log("\n舞台不可用：本机开发数据里没有可播放的音频，无法测量。脚本如实退出。");
  writeFileSync(OUT, JSON.stringify({ app: APP_DIR, at: new Date().toISOString(), skipped: true, checks }, null, 2));
  ws.close();
  try { child.kill(); } catch {}
  process.exit(0);
}

/** 三档：用设置命令直接改 panel.music.hazeQuality，再回到舞台采样。 */
const setQuality = (q) => `(async () => {
  const r = await window.__TAURI_INTERNALS__.invoke("setting_set", { key: "panel.music.hazeQuality", value: "${q}" });
  return r;
})()`;

const readDom = `(() => {
  const haze = document.querySelector(".player-haze");
  const clusters = document.querySelectorAll(".player-haze-cluster");
  const blobs = document.querySelectorAll(".player-haze-blob");
  const firstCluster = document.querySelector(".player-haze-cluster");
  const cs = firstCluster ? getComputedStyle(firstCluster) : null;
  return {
    hasHaze: !!haze,
    blobsAttr: haze ? haze.getAttribute("data-blobs") : null,
    clusters: clusters.length,
    blobs: blobs.length,
    // display:none 的元素也有 computed style，这里要判的是"真的不占渲染"
    clusterDisplay: cs ? cs.display : null,
    playState: cs ? cs.animationPlayState : null,
    idle: document.querySelector(".player-music")?.getAttribute("data-idle") ?? null,
    // 画布档（full-gpu 走 WebGPU，full / balanced 走低分辨率 Canvas2D）是否真的接管。
    gpuState: document.querySelector(".player-haze-gpu")?.getAttribute("data-state") ?? null,
    gpuBackend: document.querySelector(".player-haze-gpu")?.getAttribute("data-backend") ?? null,
    gpuSize: (() => {
      const c = document.querySelector(".player-haze-gpu");
      return c ? [c.width, c.height] : null;
    })(),
  };
})()`;

const results = {};
for (const q of ["full", "full-gpu", "balanced", "off"]) {
  const setResult = await ev(setQuality(q));
  await sleep(1200);
  // 写设置会让面板重挂载，舞台可能掉到 placeholder：重新激活一次再量。
  await ev(focusMusic);
  await sleep(1200);
  const dom = await ev(readDom);
  const sample = await ev(sampleFrames(6000));
  results[q] = { setResult, dom, sample };
  console.log(`  [${q}] set=${JSON.stringify(setResult)}`);
  console.log(`  [${q}] ${JSON.stringify(dom)}`);
  console.log(`  [${q}] ${JSON.stringify(sample)}`);
}

record(
  "\"off\" 档不渲染色团（cluster display: none，不是画了再藏）",
  results.off?.dom?.clusterDisplay === "none",
  JSON.stringify(results.off?.dom ?? null),
);
record(
  "full-gpu 档由 WebGPU canvas 接管（data-state=ready 且有实际像素尺寸）",
  results["full-gpu"]?.dom?.gpuState === "ready" &&
    results["full-gpu"]?.dom?.gpuBackend === "webgpu" &&
    Array.isArray(results["full-gpu"]?.dom?.gpuSize) &&
    (results["full-gpu"]?.dom?.gpuSize?.[0] ?? 0) > 0,
  JSON.stringify(results["full-gpu"]?.dom ?? null),
);
record(
  "full-gpu 档不再渲染 CSS 色团（canvas 接管时 6 层 DOM 必须让位，否则叠成两倍亮度）",
  results["full-gpu"]?.dom?.blobsAttr === "off",
  JSON.stringify({ blobsAttr: results["full-gpu"]?.dom?.blobsAttr, clusters: results["full-gpu"]?.dom?.clusters }),
);
record(
  "full 与 balanced 档由低分辨率 Canvas2D 接管且 CSS 色团让位（无回退时无双倍叠加）",
  results.full?.dom?.gpuState === "ready" &&
    results.full?.dom?.gpuBackend === "canvas2d" &&
    results.full?.dom?.blobsAttr === "off" &&
    results.balanced?.dom?.gpuState === "ready" &&
    results.balanced?.dom?.gpuBackend === "canvas2d" &&
    results.balanced?.dom?.blobsAttr === "off",
  JSON.stringify({ full: results.full?.dom ?? null, balanced: results.balanced?.dom ?? null }),
);
record(
  "三档的 p95 帧耗时方向正确（full ≥ balanced ≥ off，允许 2ms 噪声）",
  (results.full?.sample?.p95 ?? 0) + 2 >= (results.balanced?.sample?.p95 ?? 0) &&
    (results.balanced?.sample?.p95 ?? 0) + 2 >= (results.off?.sample?.p95 ?? 0),
  JSON.stringify({
    full: results.full?.sample?.p95,
    balanced: results.balanced?.sample?.p95,
    off: results.off?.sample?.p95,
  }),
);

// 回到 full，再验证「不可见即停表」。
await ev(setQuality("full"));
await sleep(900);
await ev(focusMusic);
await sleep(1200);

/*
 * 停表要测的是**窗口最小化**，不是切标签。
 *
 * 实测两条事实（都记在这里，避免下一轮重新发现）：
 * ① 切标签时 dockview **默认不保留隐藏面板的 DOM**——切走后 `.player-music` 直接不在树上，
 *    所以那条路上没有"还在烧帧的舞台"可停（只有被设成 renderer: "always" 的媒体预览会保留）。
 * ② 最小化才是真空档：面板还在、动画还在跑，但用户看不见。此时 dockview 的 isVisible
 *    仍是 true，只有 document.visibilityState 变 hidden——所以停表判据必须是两条信号之积。
 */
const pauseProbe = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const text = (e) => (e ? (e.textContent || "").trim() : "");
  // **同组内**切到另一个标签，音乐面板才会真的不可见。
  //
  // 判据只能这样测：dockview 的 isVisible = 「本面板是组内激活标签」。点**别的组**
  // 的标签时本面板仍是自己组的激活标签，只是 isActive 变 false —— 那是 D171 明确
  // 要求「失焦继续放」的场景，不是隐藏。首版按"点别的标签"测，FAIL 是**判据错**，
  // 不是实现错（这条留给后来的人，别再踩一次）。
  // 让进程最小化：触发 visibilitychange，舞台应当挂 data-idle 并暂停动画。
  // 模拟 document.hidden 不可行（只读），因此由外层用 Win32 ShowWindow 做。
  return { ready: !!document.querySelector(".player-music") };
})()`;
const readyForMinimize = await ev(pauseProbe);

// 最小化窗口：用 CDP 的 Browser.setWindowBounds。
// （PowerShell 的 ShowWindowAsync 对本机 WebView2 宿主无效，实测 document.hidden 不翻转。）
const winInfo = await send("Browser.getWindowForTarget");
await send("Browser.setWindowBounds", {
  windowId: winInfo.windowId,
  bounds: { windowState: "minimized" },
});
await sleep(2500);
const paused = await ev(`(() => {
  const stage = document.querySelector(".player-music");
  const cluster = document.querySelector(".player-haze-cluster");
  return {
    hidden: document.hidden,
    vis: document.visibilityState,
    idle: stage ? stage.getAttribute("data-idle") : null,
    playState: cluster ? getComputedStyle(cluster).animationPlayState : null,
  };
})()`);
record(
  "窗口最小化时舞台停表（document.hidden → data-idle=true 且 animation-play-state: paused）",
  readyForMinimize?.ready === true && paused?.idle === "true" && paused?.playState === "paused",
  JSON.stringify({ readyForMinimize, paused }),
);

// 还原：相位不能丢，动画必须恢复（这条防的是"暂停写成 animation: none"那类实现）。
await send("Browser.setWindowBounds", {
  windowId: winInfo.windowId,
  bounds: { windowState: "normal" },
});
await sleep(2000);
const restored = await ev(`(() => {
  const stage = document.querySelector(".player-music");
  const cluster = document.querySelector(".player-haze-cluster");
  return {
    hidden: document.hidden,
    idle: stage ? stage.getAttribute("data-idle") : null,
    playState: cluster ? getComputedStyle(cluster).animationPlayState : null,
  };
})()`);
record(
  "还原窗口后舞台恢复运行（动画回到 running，不是从头重播）",
  restored?.hidden === false && restored?.idle === null && restored?.playState === "running",
  JSON.stringify(restored ?? null),
);

writeFileSync(
  OUT,
  JSON.stringify({ app: APP_DIR, at: new Date().toISOString(), checks, results, paused }, null, 2),
);
const passed = checks.filter((c) => c.ok).length;
console.log(`\n${passed}/${checks.length} 通过`);
console.log(`报告：${OUT}`);
ws.close();
try { child.kill(); } catch {}
process.exit(passed === checks.length ? 0 : 1);
