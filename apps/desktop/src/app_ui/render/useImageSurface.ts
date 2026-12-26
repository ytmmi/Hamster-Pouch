/**
 * 把「后端阶梯 + 表面生命周期」收进一个 hook（RFC §4.2 / §5 / §10）。
 *
 * 这里有三个不显眼但必须成立的性质：
 *
 * 1. **首帧不等探测**。能力探测最坏要 2 s，而开图是用户点一下就发生的事。所以先按 `dom`
 *    起一个表面（它与改造前的 `<img>` 逐像素等价，永远可用），探测结果回来后如果阶梯首档
 *    不是 `dom`，再整体换档并**重灌同一个源**。用户不会看到白屏，只会看到「本来就是这张图」。
 * 2. **降级先拆后建**。换档必须 `dispose()` 旧表面再挂新表面：两个表面同时持有 DOM 会让
 *    dom 档的 `<img>` 和 canvas 叠在一起各画各的（RFC §5 的硬要求）。
 * 3. **换源用代次而不是布尔**。`setSource` 是异步的，连续换图时旧源的 `decode()` 可能后到；
 *    代次不匹配就直接丢弃，这就是缺陷 0028 的判据在表面层的落点。
 *
 * 阶梯/降级/换源写成模块级函数而不是闭包，是因为三者互相调用（降级要换源、换源失败要降级），
 * 写成 `useCallback` 会绕成一团 use-before-define；状态本来就全在 ref 里，抽出去反而更直白。
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  cachedCapabilityReport,
  decideBackends,
  ensureCapabilityReport,
  type Preference,
} from "./capabilities";
import { isBackendDisabled, noteBackendFailure, noteBackendReady } from "./registry";
import { createCanvas2dSurface } from "./surfaceCanvas2d";
import { createDomSurface } from "./surfaceDom";
import { publishSurfaceStats } from "./surfaceStatsStore";
import type {
  Backend,
  ImageSurface,
  Size,
  SurfaceDeps,
  SurfaceError,
  SurfaceHooks,
  ViewTransform,
} from "./surface";

/** 与 `--media-bg` 一致；canvas2d 档必须自己填背景（CSS 背景不会透过 `alpha:false`）。 */
const DEFAULT_BACKGROUND = "var(--media-bg)";
const DEFAULT_UPLOAD_BUDGET_BYTES = 32 * 1024 * 1024;
const DEFAULT_TILE_PX = 1024;
const DEFAULT_TILE_CACHE_BYTES = 256 * 1024 * 1024;

export interface UseImageSurfaceOptions {
  preference: Preference;
  background?: string;
  uploadBudgetBytes?: number;
  tilePx?: number;
  tileCacheBytes?: number;
  alt?: string;
  onNatural?: (natural: Size) => void;
  onFailed?: (error: SurfaceError) => void;
  /**
   * **要显示的那张图（声明式）**。
   *
   * 为什么是声明式而不是"命令式调 `showSource`"：换图必须与"视图变换"落在**同一次提交**里，
   * 且**先源后视图**——换图期间旧内容冻结在自己的几何上，新的缩放/平移要落到**正在加载**的那份
   * 内容上（D247）。命令式调用没有这个次序保证：调用 `setView` 的时刻，新内容可能还没建起来。
   */
  source?: SurfaceSource | null;
}

export interface ImageSurfaceController {
  /** 挂到舞台里的 `<div className="iv-surface">` 上。 */
  hostRef: React.RefObject<HTMLDivElement | null>;
  /** 当前真正在画的档（探测未完成时是 `dom`）。 */
  backend: Backend | null;
}

/**
 * 要显示的那张图。
 *
 * `natural` 允许 `0×0`（原图尺寸尚未解出来）：表面据此走「待解码」兜底几何，
 * 与 `.iv-image-pending` 的 contain 几何同口径（缺陷 0027）。
 * `lowResUrl` 只在「原图长边 > 4096」时给：先上低清档占位，再切全分辨率。
 */
export interface SurfaceSource {
  url: string;
  natural: Size;
  lowResUrl: string | null;
}

interface Runtime {
  host: () => HTMLDivElement | null;
  options: () => UseImageSurfaceOptions;
  view: () => ViewTransform;
  setBackend: (backend: Backend | null) => void;
  state: {
    surface: ImageSurface | null;
    backend: Backend | null;
    ladder: Backend[];
    mounted: boolean;
    source: SurfaceSource | null;
    request: number;
  };
}

function readViewport(runtime: Runtime): Size {
  const host = runtime.host();
  if (!host) return { width: 0, height: 0 };
  // 用宿主自身而不是舞台的 `getBoundingClientRect`：舞台有 1 px 边框，两者原点差 1 px，
  // 会让 canvas2d 与 dom 的图形错开一格（§11 的「1:1 无 1 px 偏移」查的就是这个）。
  const rect = host.getBoundingClientRect();
  return { width: rect.width, height: rect.height };
}

function pushView(runtime: Runtime): void {
  const surface = runtime.state.surface;
  if (!surface) return;
  surface.setView(runtime.view(), readViewport(runtime), window.devicePixelRatio || 1);
}

function depsOf(runtime: Runtime): SurfaceDeps {
  const options = runtime.options();
  return {
    // 画布首选格式由 WebGPU 表面自己在 S2 里取；这里留空串给它一个默认值。
    canvasFormat: "",
    background: options.background ?? DEFAULT_BACKGROUND,
    uploadBudgetBytes: options.uploadBudgetBytes ?? DEFAULT_UPLOAD_BUDGET_BYTES,
    tilePx: options.tilePx ?? DEFAULT_TILE_PX,
    tileCacheBytes: options.tileCacheBytes ?? DEFAULT_TILE_CACHE_BYTES,
  };
}

function constructBackend(backend: Backend, deps: SurfaceDeps, hooks: SurfaceHooks): ImageSurface | null {
  if (backend === "dom") return createDomSurface(deps, hooks);
  if (backend === "canvas2d") return createCanvas2dSurface(deps, hooks);
  // S2 的 WebGPU 表面已按 RFC §12 止损回滚（真机实测长帧改善 0%，见 RFC §12.1），
  // 阶梯里这两档暂时无处可构造：返回 null 让阶梯继续往下走，**不记失败**。
  if (backend === "webgpu" || backend === "webgpu-compat") return null;
  return null;
}

function activate(runtime: Runtime, ladder: Backend[]): void {
  const state = runtime.state;
  const host = runtime.host();
  state.ladder = ladder;
  if (!host) return;
  const forced = runtime.options().preference !== "auto";
  let chosen: { backend: Backend; surface: ImageSurface } | null = null;
  for (const backend of ladder) {
    // 显式强制档不受失败记忆影响：排障时用户就是要它再试一次（RFC §4.3）。
    if (!forced && backend !== "dom" && isBackendDisabled(backend)) continue;
    const surface = constructBackend(backend, depsOf(runtime), {
      alt: runtime.options().alt,
      onNatural: (natural) => runtime.options().onNatural?.(natural),
      onFailed: (error) => degrade(runtime, error),
    });
    if (surface) {
      chosen = { backend, surface };
      break;
    }
  }
  if (!chosen) return;
  state.surface?.dispose();
  state.surface = chosen.surface;
  state.backend = chosen.backend;
  runtime.setBackend(chosen.backend);
  chosen.surface.mount(host);
  pushView(runtime);
  publishSurfaceStats(chosen.surface.stats);
  noteBackendReady(chosen.backend);
  if (state.source) {
    const request = ++state.request;
    void applySource(runtime, chosen.surface, state.source, request);
  }
}

function degrade(runtime: Runtime, error: SurfaceError): void {
  const state = runtime.state;
  const current = state.backend;
  if (!current) return;
  const onFailed = runtime.options().onFailed;
  // 解码失败不是后端能力问题：交给面板走预览兜底，别让阶梯白降一次。
  if (error.code === "decode-failed" && onFailed) {
    onFailed(error);
    return;
  }
  noteBackendFailure(current);
  const index = state.ladder.indexOf(current);
  activate(runtime, state.ladder.slice(index + 1));
}

async function applySource(
  runtime: Runtime,
  surface: ImageSurface,
  source: SurfaceSource,
  request: number,
): Promise<void> {
  const state = runtime.state;
  const stale = () => state.request !== request || state.surface !== surface;
  if (source.lowResUrl && source.lowResUrl !== source.url) {
    // 低清档先上屏：1280 的 WebP 从缩略图缓存来，通常几十毫秒就能画出来。
    await surface.setSource({ kind: "url", url: source.lowResUrl, natural: source.natural });
    if (stale()) return;
  }
  const result = await surface.setSource({ kind: "url", url: source.url, natural: source.natural });
  if (stale()) return;
  if (!result.ok) degrade(runtime, result.error);
}

export function useImageSurface(
  view: ViewTransform,
  options: UseImageSurfaceOptions,
): ImageSurfaceController {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [backend, setBackend] = useState<Backend | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const viewRef = useRef(view);
  viewRef.current = view;
  const runtimeRef = useRef<Runtime | null>(null);
  if (!runtimeRef.current) {
    runtimeRef.current = {
      host: () => hostRef.current,
      options: () => optionsRef.current,
      view: () => viewRef.current,
      setBackend,
      state: { surface: null, backend: null, ladder: [], mounted: false, source: null, request: 0 },
    };
  }
  const runtime = runtimeRef.current;

  // 阶梯：偏好 = dom/canvas2d 或 auto（当前图片表面无 WebGPU 后端）时跳过 64 MiB 微基准探测。
  const preference = options.preference;
  useEffect(() => {
    let cancelled = false;
    const applyLadder = (ladder: Backend[]) => {
      runtime.state.ladder = ladder;
      if (runtime.state.mounted && ladder[0] !== runtime.state.backend) {
        activate(runtime, ladder);
      }
    };
    if (preference === "dom") {
      applyLadder(["dom"]);
      return;
    }
    if (preference === "canvas2d" || preference === "auto") {
      applyLadder(["canvas2d", "dom"]);
      return;
    }
    const known = cachedCapabilityReport();
    if (known) {
      applyLadder(decideBackends(known, preference));
      return;
    }
    runtime.state.ladder = ["dom"];
    void ensureCapabilityReport().then((report) => {
      if (cancelled) return;
      applyLadder(decideBackends(report, preference));
    });
    return () => {
      cancelled = true;
    };
  }, [preference, runtime]);

  // 首次挂载 + 尺寸变化。ResizeObserver 盯宿主本身，尺寸一变就补一帧。
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (!runtime.state.mounted) {
      runtime.state.mounted = true;
      activate(runtime, runtime.state.ladder.length ? runtime.state.ladder : ["dom"]);
    }
    const observer = new ResizeObserver(() => pushView(runtime));
    observer.observe(host);
    return () => observer.disconnect();
  }, [runtime]);

  // 换源（声明式）：源变化 → 表面换图。**必须排在视图 effect 之前**——
  // 换图期间旧内容冻结在自己的几何上，而新的缩放/平移要落到**正在加载**的那份内容上
  // （D247：否则新变换先落到旧内容上，旧图被"拉"成新图的缩放 = 用户报的一瞬间拉伸）。
  const sourceUrl = options.source?.url ?? null;
  const sourceLowResUrl = options.source?.lowResUrl ?? null;
  const sourceNaturalWidth = options.source?.natural.width ?? 0;
  const sourceNaturalHeight = options.source?.natural.height ?? 0;
  useLayoutEffect(() => {
    const next = optionsRef.current.source ?? null;
    const previous = runtime.state.source;
    if (!next) {
      // 清空（换仓库、文件被删、预览兜底失败时）：作废在途的换源。
      if (previous) {
        runtime.state.source = null;
        runtime.state.request += 1;
      }
      return;
    }
    const wanted: SurfaceSource = {
      url: next.url,
      natural: next.natural,
      lowResUrl: next.lowResUrl,
    };
    if (previous && previous.url === wanted.url && previous.lowResUrl === wanted.lowResUrl) {
      // 同一张图（含 LOD0 → 全分辨率是同一个 URL 的情形）：只把后到的真实尺寸补上，
      // **不重灌**。重灌会让 dom 档新建一次 `<img>`，等于白闪一帧。
      if (wanted.natural.width > 0 && wanted.natural.height > 0) previous.natural = wanted.natural;
      return;
    }
    runtime.state.source = wanted;
    const surface = runtime.state.surface;
    if (!surface) return;
    const request = ++runtime.state.request;
    void applySource(runtime, surface, wanted, request);
  }, [
    runtime,
    sourceUrl,
    sourceLowResUrl,
    sourceNaturalWidth,
    sourceNaturalHeight,
  ]);

  // 视图变化只同步给表面；表面自己合并进共享 rAF，不在这里节流。
  // 用 layout effect：换源与视图变化落在同一次提交里，先后由**声明次序**决定（源在前）。
  useLayoutEffect(() => {
    pushView(runtime);
  }, [runtime, view.zoom, view.offset.x, view.offset.y]);

  // 可见性：不可见就停绘制（RFC §6.3 的 `setVisible(false)` 暂停上传）。
  useEffect(() => {
    const host = hostRef.current;
    if (!host || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      runtime.state.surface?.setVisible(!!entry?.isIntersecting);
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [runtime]);

  useEffect(
    () => () => {
      runtime.state.request += 1;
      runtime.state.surface?.dispose();
      runtime.state.surface = null;
      runtime.state.backend = null;
      publishSurfaceStats(null);
    },
    [runtime],
  );

  return { hostRef, backend };
}
