/**
 * 图像渲染后端纯逻辑自检（RFC 0013 §11，`pnpm check:render`）。
 *
 * 断言：
 * 1. **阶梯决策表** 8 组输入 → 输出逐条（含强制档与 `auto` 的四条分支）；
 * 2. **`tileGrid` 边界**：9000/1024 → 9×9；1023 → 1×1；0 → 0×0（空网格）；
 * 3. **`viewportImageRect`** 在 4 组 zoom/offset 下与手算一致（含与图像求交后的裁剪）；
 * 4. **`visibleTiles`** 行主序升序、不重复、两次调用稳定；`margin` 只扩不缩；
 * 5. **滞回方向**：`> 1.15` 才进、`< 0.85` 才出（两条阈值各自生效，不共用）；
 * 6. **上传预算换算**：32 MiB / 4 MiB = 8 块，且预算极小时仍至少 1 块；
 * 7. **设置键已注册**（`ui.imageBackend` / `ui.imageUploadBudgetMB`）——三套 i18n 的文本一致性
 *    归 `check:settings` 管，这里**不重复**断言，只确认键确实进了注册表；
 * 8. **唯一绘图入口**：`<canvas>` / `getContext("2d")` / `getContext("webgpu")` /
 *    `createElement("canvas")` 只允许出现在 `app_ui/render/`（别处一律 FAIL）；
 * 9. **不引第三方渲染库**：`apps/desktop/package.json` 的依赖里不得出现 three/pixi/regl/babylon；
 * 10. **设备丢失有兜底**：`surfaceWebGpu.ts` 必须含 `device.lost` 与重试上限常量
 *     `MAX_DEVICE_REBUILDS`；文件尚未落地（未实现，或已按 §12.1 止损回滚）时，
 *     改为断言没有任何文件 import 它；
 * 11. **降级链收口**：`decideBackends` 的任何返回值都必须以 `"dom"` 结尾；
 * 12. **LOD0 阈值两侧**：`shouldPrefetchLowRes` 在 4096 为 `false`、4097 为 `true`，且
 *     9000×6000 与 6000×9000 同为 `true`（判据是长边，不是宽或高）；
 * 13. **每份内容自带几何**（D247）：换图待解码窗口内，旧内容保留**自己的**原图尺寸与
 *     视图变换；新内容就位后才带新尺寸与新变换（假 DOM 真跑 dom / canvas2d 两个后端）；
 * 14. **源是声明式的、且先于视图落图**：`useImageSurface` 的换源 effect 排在视图 effect
 *     之前且两者都是 layout effect；`ViewerStage` 不再命令式调 `showSource`/`clearSource`。
 *
 * 环境限制（不是漏测）：无头环境没有 WebGPU（headless 默认关闭，仓内两支截图工具还显式
 * `--disable-gpu`），所以 WebGPU 的**正确性**只在真机上验（`tools/render-probe.mjs` 与
 * `apps/desktop/perf/run.mjs`）；本门禁只验纯逻辑、静态结构与降级决策。
 *
 * 用法：pnpm check:render
 */

import { readdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RENDER_DIR = join(ROOT, "apps/desktop/src/app_ui/render");
const SRC_DIR = join(ROOT, "apps/desktop/src");

const tiles = await import(pathToFileURL(join(RENDER_DIR, "tiles.ts")).href);
const caps = await import(pathToFileURL(join(RENDER_DIR, "capabilities.ts")).href);
const config = await import(pathToFileURL(join(ROOT, "packages/config/src/index.ts")).href);

const results = [];
const check = (label, ok, detail = "") => {
  results.push({ label, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
};
const eqList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const near = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-9;
const eqRect = (a, b) =>
  near(a.x, b.x) && near(a.y, b.y) && near(a.width, b.width) && near(a.height, b.height);
const fmtList = (list) => `[${list.join(", ")}]`;
const fmtRect = (r) => `{${r.x},${r.y},${r.width}×${r.height}}`;

// ============================== 1. 阶梯决策表 ==============================

/** 造一份探测报告；`over` 只覆盖顶层字段，`core`/`compat` 由调用处整体给出。 */
const report = (over = {}) => ({
  hasGpu: true,
  core: { ok: true },
  compat: { ok: true },
  canary: "pass",
  slow: false,
  probedAt: 0,
  ...over,
});

const LADDER_CASES = [
  ["dom 强制", report(), "dom", ["dom"]],
  ["canvas2d 强制", report(), "canvas2d", ["canvas2d", "dom"]],
  [
    "webgpu 强制但无 GPU",
    report({ hasGpu: false, core: { ok: false, reason: "no-api" }, compat: { ok: false } }),
    "webgpu",
    ["canvas2d", "dom"],
  ],
  ["webgpu 强制且两档都能构造", report(), "webgpu", ["webgpu", "webgpu-compat", "canvas2d", "dom"]],
  ["auto 正常", report(), "auto", ["webgpu", "canvas2d", "dom"]],
  // `slow` 只挡 core 档：compat 走 GLES/D3D11，是另一条路径，不受 D3D12 微基准限制。
  ["auto 微基准慢（core 跳过，compat 仍可选）", report({ slow: true }), "auto", ["webgpu-compat", "canvas2d", "dom"]],
  [
    "auto core 不可用且 canary 失败（compat 也不可选）",
    report({ core: { ok: false, reason: "no-adapter" }, canary: "fail" }),
    "auto",
    ["canvas2d", "dom"],
  ],
  [
    "auto core 不可用、canary 未跑",
    report({ core: { ok: false, reason: "no-adapter" }, canary: "skip" }),
    "auto",
    ["webgpu-compat", "canvas2d", "dom"],
  ],
];

let ladderOk = true;
for (const [label, input, preference, expected] of LADDER_CASES) {
  const actual = caps.decideBackends(input, preference);
  const ok = eqList(actual, expected);
  ladderOk = ladderOk && ok;
  if (!ok) console.log(`  ✗ ${label}: 期望 ${fmtList(expected)}，实得 ${fmtList(actual)}`);
}
check(`① 阶梯决策表 ${LADDER_CASES.length} 组`, ladderOk);

// ============================== 2. tileGrid 边界 ==============================

const big = tiles.tileGrid({ width: 9000, height: 9000 }, 1024);
const small = tiles.tileGrid({ width: 1023, height: 1023 }, 1024);
const empty = tiles.tileGrid({ width: 0, height: 0 }, 1024);
check(
  "② tileGrid 边界（9000→9×9，1023→1×1，0→0×0）",
  big.cols === 9 && big.rows === 9 && small.cols === 1 && small.rows === 1 && empty.cols === 0 && empty.rows === 0,
  `9000→${big.cols}×${big.rows}，1023→${small.cols}×${small.rows}，0→${empty.cols}×${empty.rows}`,
);

// 末尾块必须按原图边界裁掉（多带的 width/height 字段就是为这个）：
// 9000 的最后一块只有 808 宽，不是 1024。
const lastTile = tiles.tileImageRect(big, big.cols * big.rows - 1);
check(
  "②b 末尾块按原图裁边（9000 的最后一块 808×808）",
  lastTile.width === 808 && lastTile.height === 808 && lastTile.x === 8192 && lastTile.y === 8192,
  `${fmtRect(lastTile)} @ (${lastTile.x},${lastTile.y})`,
);

// ============================== 3. viewportImageRect ==============================

const NATURAL = { width: 1000, height: 800 };
const VIEWPORT = { width: 500, height: 400 };
const RECT_CASES = [
  // zoom=1、无偏移：视口正好覆盖图像中心 500×400。
  [{ zoom: 1, offset: { x: 0, y: 0 } }, { x: 250, y: 200, width: 500, height: 400 }],
  // zoom=2：同样一块舞台面积只覆盖图像的四分之一。
  [{ zoom: 2, offset: { x: 0, y: 0 } }, { x: 375, y: 300, width: 250, height: 200 }],
  // zoom=0.5 且向左上偏：算出左 -200、上 100、右 800、下 900，与图像求交后裁成 800×700。
  [{ zoom: 0.5, offset: { x: 100, y: -50 } }, { x: 0, y: 100, width: 800, height: 700 }],
  // zoom=4：小数坐标必须原样保留（1 px 偏移就是这么来的）。
  [{ zoom: 4, offset: { x: 0, y: 0 } }, { x: 437.5, y: 350, width: 125, height: 100 }],
];

let rectOk = true;
for (const [view, expected] of RECT_CASES) {
  const actual = tiles.viewportImageRect(NATURAL, view, VIEWPORT);
  const ok = eqRect(actual, expected);
  rectOk = rectOk && ok;
  if (!ok) {
    console.log(
      `  ✗ zoom=${view.zoom} offset=(${view.offset.x},${view.offset.y}): 期望 ${fmtRect(expected)}，实得 ${fmtRect(actual)}`,
    );
  }
}
check(`③ viewportImageRect ${RECT_CASES.length} 组（与手算一致）`, rectOk);

// ============================== 4. visibleTiles ==============================

const GRID = tiles.tileGrid({ width: 3000, height: 2000 }, 1024);
const VIEW = { zoom: 1, offset: { x: 0, y: 0 } };
const visible = tiles.visibleTiles(GRID, { width: 3000, height: 2000 }, VIEW, { width: 800, height: 600 });
const visibleAgain = tiles.visibleTiles(GRID, { width: 3000, height: 2000 }, VIEW, { width: 800, height: 600 });
const padded = tiles.visibleTiles(
  GRID,
  { width: 3000, height: 2000 },
  VIEW,
  { width: 800, height: 600 },
  200,
);
const strictlyAscending = visible.every((v, i) => i === 0 || v > visible[i - 1]);
const withinRange = visible.every((v) => Number.isInteger(v) && v >= 0 && v < GRID.cols * GRID.rows);
const superset = visible.every((v) => padded.includes(v));
check(
  "④ visibleTiles 升序、不重复、稳定、margin 只扩不缩",
  visible.length > 0 &&
    strictlyAscending &&
    new Set(visible).size === visible.length &&
    eqList(visible, visibleAgain) &&
    withinRange &&
    superset &&
    padded.length >= visible.length,
  `${visible.length} 块（margin 200 → ${padded.length} 块）`,
);

// ============================== 5. 滞回方向 ==============================

const hysteresis =
  tiles.nextLod1State(false, 1.15) === false &&
  tiles.nextLod1State(false, 1.16) === true &&
  tiles.nextLod1State(true, 0.85) === true &&
  tiles.nextLod1State(true, 0.84) === false &&
  // 已经在 LOD1 时，比值掉到"进档线"附近不得退出（否则阈值上抖动会闪）。
  tiles.nextLod1State(true, 1.0) === true &&
  // 比值不是有限数（视口尚未测量）时不切档。
  tiles.nextLod1State(false, Number.NaN) === false &&
  tiles.nextLod1State(true, Number.POSITIVE_INFINITY) === true;
check("⑤ 滞回方向（>1.15 进 / <0.85 出，两条阈值不共用）", hysteresis);

// ============================== 6. 上传预算换算 ==============================

const perFrame = tiles.tilesPerFrame(32 * tiles.MIB, 1024);
const tileBytes = tiles.tileBytes(1024);
check(
  "⑥ 上传预算换算（32 MiB / 4 MiB = 8 块，极小预算仍 ≥ 1 块）",
  perFrame === 8 && tileBytes === 4 * tiles.MIB && tiles.tilesPerFrame(0, 1024) === 1,
  `tileBytes=${tileBytes}，perFrame=${perFrame}`,
);

// ============================== 7. 设置键已注册 ==============================

const backendDecl = config.settingDeclByKey("ui.imageBackend");
const budgetDecl = config.settingDeclByKey("ui.imageUploadBudgetMB");
const keysRegistered =
  config.SETTING_KEYS.imageBackend === "ui.imageBackend" &&
  config.SETTING_KEYS.imageUploadBudgetMB === "ui.imageUploadBudgetMB" &&
  backendDecl?.kind === "select" &&
  eqList(
    (backendDecl?.options ?? []).map((o) => o.value),
    [...config.IMAGE_BACKENDS],
  ) &&
  budgetDecl?.kind === "numberInput" &&
  // 出厂默认与裁决一致：auto / 32 MiB。
  backendDecl?.default === "auto" &&
  budgetDecl?.default === 32;
check(
  "⑦ 设置键已注册（文本/i18n 归 check:settings，不重复断言）",
  keysRegistered,
  `backend=${backendDecl?.kind}/${backendDecl?.default}，budget=${budgetDecl?.kind}/${budgetDecl?.default}`,
);

// ============================== 8. 唯一绘图入口 ==============================

/** 去掉注释但保留字符串字面量：否则 `// <canvas>` 这类注释会被误判成真绘图。 */
function stripComments(src) {
  let out = "";
  let i = 0;
  let quote = null;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\") {
        out += next ?? "";
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function walkSources(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkSources(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const DRAW_ENTRY = [
  { label: "<canvas>", re: /<canvas\b/ },
  { label: 'getContext("2d")', re: /getContext\(\s*["'`]2d["'`]/ },
  { label: 'getContext("webgpu")', re: /getContext\(\s*["'`]webgpu["'`]/ },
  { label: 'createElement("canvas")', re: /createElement\(\s*["'`]canvas["'`]/ },
];

const renderPrefix = relative(ROOT, RENDER_DIR) + sep;
const offenders = [];
for (const file of walkSources(SRC_DIR)) {
  const rel = relative(ROOT, file);
  if (rel.startsWith(renderPrefix)) continue;
  const code = stripComments(readFileSync(file, "utf8"));
  for (const { label, re } of DRAW_ENTRY) {
    if (re.test(code)) offenders.push(`${rel}（${label}）`);
  }
}
check(
  "⑧ 唯一绘图入口：canvas / getContext 只在 app_ui/render/",
  offenders.length === 0,
  offenders.length === 0 ? "" : offenders.slice(0, 5).join("；"),
);

// ============================== 9. 不引第三方渲染库 ==============================

const desktopPkg = JSON.parse(readFileSync(join(ROOT, "apps/desktop/package.json"), "utf8"));
const depNames = [
  ...Object.keys(desktopPkg.dependencies ?? {}),
  ...Object.keys(desktopPkg.devDependencies ?? {}),
];
const BANNED = /^(three|pixi|@pixi\/|regl|babylon|@babylonjs\/)/i;
const bannedHits = depNames.filter((name) => BANNED.test(name));
check(
  "⑨ 依赖里没有 three / pixi / regl / babylon",
  bannedHits.length === 0,
  bannedHits.length === 0 ? `${depNames.length} 个依赖` : bannedHits.join("、"),
);

// ============================== 10. 设备丢失兜底 ==============================

const GPU_SURFACE = join(RENDER_DIR, "surfaceWebGpu.ts");
if (existsSync(GPU_SURFACE)) {
  const gpuCode = stripComments(readFileSync(GPU_SURFACE, "utf8"));
  const hasLost = /\bdevice\.lost\b/.test(gpuCode);
  const hasLimit = /MAX_DEVICE_REBUILDS\s*=\s*2\b/.test(gpuCode);
  check(
    "⑩ surfaceWebGpu 含 device.lost 与重试上限（MAX_DEVICE_REBUILDS = 2）",
    hasLost && hasLimit,
    `lost=${hasLost}，limit=${hasLimit}`,
  );
} else {
  // 该文件本就不该存在（S2 未开工，或已按 RFC §12.1 的止损删掉）；此时的断言是
  // 「没人 import 它」——这正是「删一个文件即可回滚」这个性质的实际保障。
  const earlyImports = walkSources(SRC_DIR)
    .map((file) => relative(ROOT, file))
    .filter((rel) => /surfaceWebGpu/.test(readFileSync(join(ROOT, rel), "utf8")));
  check(
    "⑩ surfaceWebGpu 未落地（未实现或已回滚，见 RFC §12.1）且无任何引用",
    earlyImports.length === 0,
    earlyImports.length === 0 ? "无该文件、无引用" : earlyImports.join("、"),
  );
}

// ============================== 11. 降级链收口 ==============================

const ALL_PREFERENCES = ["auto", "webgpu", "canvas2d", "dom"];
const REPORTS = [
  report(),
  report({ hasGpu: false, core: { ok: false }, compat: { ok: false }, canary: "fail" }),
  report({ slow: true, canary: "skip", core: { ok: false }, compat: { ok: true } }),
  report({ canary: "fail", core: { ok: true }, compat: { ok: false } }),
];
const notEndingWithDom = [];
for (const preference of ALL_PREFERENCES) {
  for (const input of REPORTS) {
    const ladder = caps.decideBackends(input, preference);
    if (ladder.at(-1) !== "dom") notEndingWithDom.push(`${preference}→${fmtList(ladder)}`);
  }
}
check(
  "⑪ 降级链一律以 dom 收口",
  notEndingWithDom.length === 0,
  notEndingWithDom.length === 0
    ? `${ALL_PREFERENCES.length} 档偏好 × ${REPORTS.length} 份报告`
    : notEndingWithDom.slice(0, 3).join("；"),
);

// ============================== 12. LOD0 阈值两侧 ==============================

const lod0 =
  tiles.shouldPrefetchLowRes({ width: 4096, height: 100 }) === false &&
  tiles.shouldPrefetchLowRes({ width: 4097, height: 100 }) === true &&
  tiles.shouldPrefetchLowRes({ width: 9000, height: 6000 }) === true &&
  tiles.shouldPrefetchLowRes({ width: 6000, height: 9000 }) === true &&
  tiles.shouldPrefetchLowRes({ width: 100, height: 4096 }) === false &&
  // 尺寸未知按大图处理（先出低清好过白屏）。
  tiles.shouldPrefetchLowRes(null) === true &&
  tiles.LOD0_MIN_LONG_SIDE === 4096;
check("⑫ shouldPrefetchLowRes 在 4096/4097 两侧取值相反，长边判据对称", lod0);

// ============================== 13. 每份内容自带几何（换图不拉伸） ==============================
//
// 缺陷形态（D247）：换图时**新图**的尺寸与变换先到，而**旧图**还在屏幕上——旧图于是被按
// 新图的盒子/缩放画出来，用户看到"一瞬间拉伸"。修法：尺寸与变换挂在**内容**上；换图期间
// 旧内容冻结在自己的几何上，新的变换路由给**正在加载**的那份内容。
//
// 这里用假 DOM 真跑两个后端：decode 与位图都可控，因此"待解码窗口内"的画面可断言。

/** 假 rAF：帧回调排队，测试里手动冲帧（不依赖真实时钟）。 */
const frameCallbacks = new Map();
let frameSeq = 0;
globalThis.requestAnimationFrame = (cb) => {
  frameSeq += 1;
  frameCallbacks.set(frameSeq, cb);
  return frameSeq;
};
globalThis.cancelAnimationFrame = (id) => {
  frameCallbacks.delete(id);
};
const flushFrames = () => {
  for (let round = 0; round < 8 && frameCallbacks.size > 0; round += 1) {
    const entries = [...frameCallbacks.entries()];
    frameCallbacks.clear();
    for (const [, cb] of entries) cb(0);
  }
};

const fakeElements = [];
const decodeWaiters = [];
const bitmapWaiters = [];
const drawCalls = [];

/** 记下每次 drawImage 的位图与几何，用来断言"画面上画的是哪一份内容、用的哪套变换"。 */
const fakeCtx = {
  fillStyle: "",
  imageSmoothingEnabled: true,
  imageSmoothingQuality: "low",
  setTransform() {
    this._tx = 0;
    this._ty = 0;
    this._sx = 1;
    this._sy = 1;
  },
  fillRect() {},
  translate(x, y) {
    this._tx += x;
    this._ty += y;
  },
  scale(x, y) {
    this._sx *= x;
    this._sy *= y;
  },
  drawImage(bitmap, dx, dy, dw, dh) {
    drawCalls.push({
      bitmap,
      dx,
      dy,
      dw,
      dh,
      tx: this._tx,
      ty: this._ty,
      sx: this._sx,
      sy: this._sy,
    });
  },
};

function makeFakeElement(tag) {
  const el = {
    tagName: tag,
    className: "",
    alt: "",
    draggable: false,
    decoding: "",
    src: "",
    naturalWidth: 0,
    naturalHeight: 0,
    isConnected: false,
    parentNode: null,
    width: 0,
    height: 0,
    style: {},
    classList: {
      add() {},
      remove() {},
      contains() {
        return false;
      },
    },
    addEventListener() {},
    removeEventListener() {},
  };
  if (tag === "img") {
    el.decode = () =>
      new Promise((resolve, reject) => {
        decodeWaiters.push({ url: el.src, resolve, reject, done: false });
      });
  }
  if (tag === "canvas") el.getContext = () => fakeCtx;
  fakeElements.push(el);
  return el;
}

function makeFakeHost() {
  return {
    isConnected: true,
    children: [],
    appendChild(el) {
      el.parentNode = this;
      el.isConnected = true;
      this.children.push(el);
    },
    removeChild(el) {
      el.parentNode = null;
      el.isConnected = false;
      this.children = this.children.filter((child) => child !== el);
    },
    getBoundingClientRect() {
      return { width: 640, height: 480 };
    },
  };
}

globalThis.document = {
  createElement(tag) {
    return makeFakeElement(tag);
  },
};

const BITMAP_SIZES = {
  A: { width: 1000, height: 800 },
  B: { width: 200, height: 100 },
};

globalThis.fetch = async (url) => ({
  ok: true,
  status: 200,
  blob: async () => ({ url }),
});
globalThis.createImageBitmap = async (blob) => {
  const url = blob?.url ?? "";
  const size = BITMAP_SIZES[url] ?? { width: 0, height: 0 };
  if (url === "B") {
    // B 的位图**先不解码**：换图窗口由此可控。
    return new Promise((resolve) => {
      bitmapWaiters.push({ url, resolve, size, done: false });
    });
  }
  return {
    width: size.width,
    height: size.height,
    closed: false,
    close() {
      this.closed = true;
    },
  };
};

const resolveDecode = (url) => {
  const waiter = decodeWaiters.find((w) => w.url === url && !w.done);
  if (!waiter) return false;
  waiter.done = true;
  waiter.resolve();
  return true;
};
const resolveBitmap = async (url) => {
  // 位图要走 fetch → blob → createImageBitmap，中间隔着若干微任务：先等它登记再放行。
  for (let i = 0; i < 50; i += 1) {
    const waiter = bitmapWaiters.find((w) => w.url === url && !w.done);
    if (waiter) {
      waiter.done = true;
      waiter.resolve({
        width: waiter.size.width,
        height: waiter.size.height,
        closed: false,
        close() {
          this.closed = true;
        },
      });
      return true;
    }
    await Promise.resolve();
  }
  return false;
};

const SURFACE_DEPS = {
  canvasFormat: "bgra8unorm",
  background: "#000000",
  uploadBudgetBytes: 32 * 1024 * 1024,
  tilePx: 1024,
  tileCacheBytes: 256 * 1024 * 1024,
};
const TEST_VIEWPORT = { width: 640, height: 480 };
const TEST_VIEW_A = { zoom: 1, offset: { x: 0, y: 0 } };
const TEST_VIEW_B = { zoom: 2.5, offset: { x: 120, y: -80 } };
const TEST_SIZE_A = { width: 1000, height: 800 };
const TEST_SIZE_B = { width: 200, height: 100 };

const { createDomSurface } = await import(
  pathToFileURL(join(RENDER_DIR, "surfaceDom.ts")).href
);
const { createCanvas2dSurface } = await import(
  pathToFileURL(join(RENDER_DIR, "surfaceCanvas2d.ts")).href
);

// --- dom 后端 ---
const domSurface = createDomSurface(SURFACE_DEPS, {});
domSurface.mount(makeFakeHost());
const domFirst = domSurface.setSource({
  kind: "url",
  url: "A",
  natural: TEST_SIZE_A,
});
resolveDecode("A");
await domFirst;
domSurface.setView(TEST_VIEW_A, TEST_VIEWPORT, 1);
flushFrames();
// B 的 `<img>` 已建，decode 未 resolve ⇒ 此刻正处于"待解码窗口"。
const domSecond = domSurface.setSource({
  kind: "url",
  url: "B",
  natural: TEST_SIZE_B,
});
const domImgs = fakeElements.filter((el) => el.tagName === "img");
const domElA = domImgs[0];
const domElB = domImgs[1];
domSurface.setView(TEST_VIEW_B, TEST_VIEWPORT, 1);
flushFrames();
const domFrozen =
  domElA.style.width === "1000px" &&
  domElA.style.height === "800px" &&
  /scale\(1\)/.test(domElA.style.transform) &&
  !/scale\(2\.5\)/.test(domElA.style.transform);
check(
  "⑬ dom 后端：待解码窗口内旧内容保留自己的尺寸与变换（不被新图的盒子/缩放拉变形）",
  domFrozen,
  domElA.style.width + "×" + domElA.style.height + "，" + domElA.style.transform,
);
resolveDecode("B");
await domSecond;
flushFrames();
const domCommitted =
  domElB.style.width === "200px" &&
  domElB.style.height === "100px" &&
  /scale\(2\.5\)/.test(domElB.style.transform) &&
  !domElA.isConnected;
check(
  "⑬b dom 后端：新内容就位后带自己的尺寸与新变换，旧内容已摘除",
  domCommitted,
  domElB.style.width + "×" + domElB.style.height + "，" + domElB.style.transform,
);

// --- canvas2d 后端 ---
const canvasSurface = createCanvas2dSurface(SURFACE_DEPS, {});
canvasSurface.mount(makeFakeHost());
const canvasFirst = canvasSurface.setSource({
  kind: "url",
  url: "A",
  natural: TEST_SIZE_A,
});
await canvasFirst;
canvasSurface.setView(TEST_VIEW_A, TEST_VIEWPORT, 1);
flushFrames();
const drawA = drawCalls[drawCalls.length - 1];
// B 的位图未就绪 ⇒ 仍在画 A。
const canvasSecond = canvasSurface.setSource({
  kind: "url",
  url: "B",
  natural: TEST_SIZE_B,
});
canvasSurface.setView(TEST_VIEW_B, TEST_VIEWPORT, 1);
flushFrames();
const drawDuring = drawCalls[drawCalls.length - 1];
const canvasFrozen =
  drawDuring.bitmap === drawA.bitmap &&
  drawDuring.dw === 1000 &&
  drawDuring.dh === 800 &&
  drawDuring.sx === 1 &&
  drawDuring.tx === 320 &&
  drawDuring.ty === 240;
check(
  "⑬c canvas2d 后端：待解码窗口内旧位图按自己的尺寸与变换绘制（冻结）",
  canvasFrozen,
  drawDuring.dw + "×" + drawDuring.dh + "，scale=" + drawDuring.sx,
);
await resolveBitmap("B");
await canvasSecond;
flushFrames();
const drawAfter = drawCalls[drawCalls.length - 1];
const canvasCommitted =
  drawAfter.bitmap !== drawA.bitmap &&
  drawAfter.dw === 200 &&
  drawAfter.dh === 100 &&
  drawAfter.sx === 2.5 &&
  drawAfter.tx === 440 &&
  drawAfter.ty === 160 &&
  drawA.bitmap.closed === true;
check(
  "⑬d canvas2d 后端：新位图就位后按新尺寸与新变换绘制，旧位图已释放",
  canvasCommitted,
  drawAfter.dw + "×" + drawAfter.dh + "，scale=" + drawAfter.sx,
);

// ============================== 14. 源声明式 + 落图次序 ==============================
//
// 变换必须落在**正在加载**的那份内容上，所以"换源"与"换视图"必须在同一次提交里按
// 固定次序发生：先换源、后换视图。命令式调用没有这个保证（调用 setView 时新内容可能
// 还没建起来，变换就落到旧内容上了 = 用户报的拉伸）。

const hookSrc = readFileSync(join(RENDER_DIR, "useImageSurface.ts"), "utf8");
const hookCode = stripComments(hookSrc);
const stageSource = readFileSync(
  join(SRC_DIR, "app_ui/panels/imageviewer/ViewerStage.tsx"),
  "utf8",
);
const sourceEffect = hookCode.match(
  /useLayoutEffect\(\(\) => \{[\s\S]{0,2000}?runtime\.state\.source = wanted;/,
);
const viewEffect = hookCode.match(/useLayoutEffect\(\(\) => \{\s*pushView\(runtime\);/);
const orderingOk =
  Boolean(sourceEffect) &&
  Boolean(viewEffect) &&
  sourceEffect.index < viewEffect.index &&
  // 视图 effect 不得再是被动的 useEffect（被动 effect 会晚于换源提交）。
  !/useEffect\(\(\) => \{\s*pushView\(runtime\);/.test(hookCode) &&
  // 控制器不再暴露命令式的换源/清源（源是声明式的）。
  !/showSource|clearSource/.test(hookCode) &&
  !/showSource|clearSource/.test(stageSource) &&
  /source:\s*url\s*\?/.test(stageSource);
check(
  "⑭ 源是声明式的、且先于视图落图（换源 layout effect 排在视图 layout effect 之前）",
  orderingOk,
  orderingOk
    ? ""
    : "sourceEffect@" +
      (sourceEffect?.index ?? -1) +
      "，viewEffect@" +
      (viewEffect?.index ?? -1),
);

// ============================== 汇总 ==============================

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} 通过`);
process.exit(passed === results.length ? 0 : 1);
