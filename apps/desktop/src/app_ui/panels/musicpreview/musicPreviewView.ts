/**
 * 音乐预览面板纯逻辑（零 React / 零 Tauri 依赖，可直接用 node --test 单测）。
 */

import type { MusicTrackMetaItem } from "../../shared/api";
import type { FileItem } from "../../shared/types";

const FALLBACK_SEP = " - ";

function fallbackFileStem(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

function fallbackTrackTitleOf(path: string): string {
  const stem = fallbackFileStem(path);
  const at = stem.indexOf(FALLBACK_SEP);
  return at > 0 && at + FALLBACK_SEP.length < stem.length
    ? stem.slice(at + FALLBACK_SEP.length).trim()
    : stem.trim();
}

function fallbackTrackArtistOf(path: string): string | null {
  const stem = fallbackFileStem(path);
  const at = stem.indexOf(FALLBACK_SEP);
  if (at <= 0) return null;
  const artist = stem.slice(0, at).trim();
  return artist.length > 0 ? artist : null;
}

export type MusicViewMode = "card" | "cover" | "list";
export type MusicScopeMode = "auto" | "all" | "source" | "dir" | "album";
export type MusicSortKey =
  | "name"
  | "title"
  | "artist"
  | "album"
  | "mtime"
  | "size"
  | "duration"
  | "ext";
export type MusicSortDir = "asc" | "desc";

export const MUSIC_VIEW_MODES: readonly MusicViewMode[] = ["card", "cover", "list"];
export const MUSIC_SCOPE_MODES: readonly MusicScopeMode[] = [
  "auto",
  "all",
  "source",
  "dir",
  "album",
];
export const MUSIC_SORT_KEYS: readonly MusicSortKey[] = [
  "name",
  "title",
  "artist",
  "album",
  "mtime",
  "size",
  "duration",
  "ext",
];
export const MUSIC_SORT_DIRS: readonly MusicSortDir[] = ["asc", "desc"];

export const MUSIC_COVER_SIZE_MIN = 100;
export const MUSIC_COVER_SIZE_MAX = 260;
export const MUSIC_COVER_SIZE_STEP = 10;
export const DEFAULT_MUSIC_COVER_SIZE = 160;

/** 音乐预览单条聚合模型。 */
export interface MusicTrackEntry {
  file: FileItem;
  meta: MusicTrackMetaItem | null;
  title: string;
  artist: string | null;
  album: string | null;
  durationMs: number | null;
  ext: string;
  coverPath: string | null;
  coverColor: string | null;
  hasCoverOverride: boolean;
}

export interface MusicFilterOptions {
  query: string;
  onlyMusicMark: boolean;
  onlyFavorites: boolean;
  exts: readonly string[];
  marks: readonly string[];
  favoriteIds: ReadonlySet<string>;
}

const NATURAL_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

/** 归一化视图模式（默认 `card` = 1:1 正方形封面卡片）。 */
export function normalizeMusicView(raw: unknown): MusicViewMode {
  return raw === "cover" || raw === "list" || raw === "card" ? raw : "card";
}

/** 归一化排序字段。 */
export function normalizeMusicSortKey(raw: unknown): MusicSortKey {
  return typeof raw === "string" && (MUSIC_SORT_KEYS as readonly string[]).includes(raw)
    ? (raw as MusicSortKey)
    : "name";
}

/** 归一化排序方向。 */
export function normalizeMusicSortDir(raw: unknown): MusicSortDir {
  return raw === "desc" || raw === "asc" ? raw : "asc";
}

/** 夹紧并步进封面尺寸。 */
export function clampMusicCoverSize(raw: unknown): number {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_MUSIC_COVER_SIZE;
  const clamped = Math.max(MUSIC_COVER_SIZE_MIN, Math.min(MUSIC_COVER_SIZE_MAX, num));
  return Math.round(clamped / MUSIC_COVER_SIZE_STEP) * MUSIC_COVER_SIZE_STEP;
}

/** 取文件扩展名（小写、无点）。 */
export function musicFileExtOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

/** 格式化音频时长为 `mm:ss` 或 `h:mm:ss`。 */
export function formatMusicDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) {
    return "--:--";
  }
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

/** 将文件行 + 后端元数据合并成面板条目。 */
export function buildMusicTrackEntry(
  file: FileItem,
  meta: MusicTrackMetaItem | null,
): MusicTrackEntry {
  const fileName = file.relative_path.split(/[\\/]/).pop() ?? file.relative_path;
  const title = meta?.title?.trim() || fallbackTrackTitleOf(fileName);
  const artist = meta?.artist?.trim() || fallbackTrackArtistOf(fileName);
  const album = meta?.album?.trim() || null;
  return {
    file,
    meta,
    title,
    artist: artist || null,
    album,
    durationMs: meta?.duration_ms ?? null,
    ext: musicFileExtOf(fileName),
    coverPath: meta?.cover_path ?? null,
    coverColor: meta?.cover_color ?? null,
    hasCoverOverride: meta?.has_cover_override ?? false,
  };
}

/** 依据曲名生成稳定的柔和渐变占位背景（缺封面时使用）。 */
export function placeholderGradientForTitle(title: string): string {
  let hash = 2166136261;
  for (let i = 0; i < title.length; i += 1) {
    hash ^= title.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hueA = Math.abs(hash) % 360;
  const hueB = (hueA + 42) % 360;
  return `linear-gradient(145deg, hsl(${hueA} 56% 72%), hsl(${hueB} 48% 58%))`;
}

/** 将 mtime 字符串或数值转为可比较数字。 */
function parseMtime(raw: string | number | null | undefined): number {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  if (!raw) return 0;
  const num = Number(raw);
  if (Number.isFinite(num)) return num;
  const ts = Date.parse(raw);
  return Number.isFinite(ts) ? ts : 0;
}

/** 筛选并排序音乐条目（纯函数）。 */
export function filterAndSortMusicTracks(
  entries: readonly MusicTrackEntry[],
  filters: MusicFilterOptions,
  sortKey: MusicSortKey,
  sortDir: MusicSortDir,
): MusicTrackEntry[] {
  const q = filters.query.trim().toLowerCase();
  const extSet = filters.exts.length > 0 ? new Set(filters.exts.map((e) => e.toLowerCase())) : null;
  const markSet = filters.marks.length > 0 ? new Set(filters.marks) : null;

  const filtered = entries.filter((entry) => {
    if (filters.onlyMusicMark && !entry.file.marks.includes("music")) {
      return false;
    }
    if (filters.onlyFavorites && !filters.favoriteIds.has(entry.file.id)) {
      return false;
    }
    if (extSet && !extSet.has(entry.ext)) {
      return false;
    }
    if (markSet && !entry.file.marks.some((m) => markSet.has(m))) {
      return false;
    }
    if (q.length > 0) {
      const hay = [
        entry.title,
        entry.artist ?? "",
        entry.album ?? "",
        entry.file.relative_path,
        entry.ext,
      ]
        .join("\n")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const dir = sortDir === "desc" ? -1 : 1;
  return [...filtered].sort((a, b) => {
    let cmp = 0;
    switch (sortKey) {
      case "title":
        cmp = NATURAL_COLLATOR.compare(a.title, b.title);
        break;
      case "artist":
        cmp = NATURAL_COLLATOR.compare(a.artist ?? "", b.artist ?? "");
        break;
      case "album":
        cmp = NATURAL_COLLATOR.compare(a.album ?? "", b.album ?? "");
        break;
      case "duration":
        cmp = (a.durationMs ?? -1) - (b.durationMs ?? -1);
        break;
      case "size":
        cmp = a.file.size - b.file.size;
        break;
      case "mtime":
        cmp = parseMtime(a.file.mtime) - parseMtime(b.file.mtime);
        break;
      case "ext":
        cmp = NATURAL_COLLATOR.compare(a.ext, b.ext);
        break;
      case "name":
      default:
        cmp = NATURAL_COLLATOR.compare(a.file.relative_path, b.file.relative_path);
        break;
    }
    if (cmp === 0) {
      cmp = NATURAL_COLLATOR.compare(a.file.relative_path, b.file.relative_path);
    }
    return cmp * dir;
  });
}

/** 解析当前有效作用域（`auto` 自动跟随：相册 → 目录 → 源 → 整仓）。 */
export function resolveMusicEffectiveScope(
  mode: MusicScopeMode,
  ctx: { albumId: string | null; sourceId: string | null; dirPath: string | null },
): "all" | "source" | "dir" | "album" {
  if (mode === "all") return "all";
  if (mode === "album") return ctx.albumId ? "album" : "all";
  if (mode === "dir") return ctx.sourceId && ctx.dirPath ? "dir" : ctx.sourceId ? "source" : "all";
  if (mode === "source") return ctx.sourceId ? "source" : "all";
  // auto
  if (ctx.albumId) return "album";
  if (ctx.sourceId && ctx.dirPath) return "dir";
  if (ctx.sourceId) return "source";
  return "all";
}

/** 生成与当前范围绑定的稳定键（供播放队列同步判定）。 */
export function buildMusicScopeKey(
  repoId: string | null,
  scope: "all" | "source" | "dir" | "album",
  ctx: { albumId: string | null; sourceId: string | null; dirPath: string | null },
): string {
  if (!repoId) return "";
  switch (scope) {
    case "album":
      return `${repoId}:album:${ctx.albumId ?? ""}`;
    case "dir":
      return `${repoId}:dir:${ctx.sourceId ?? ""}:${ctx.dirPath ?? ""}`;
    case "source":
      return `${repoId}:source:${ctx.sourceId ?? ""}`;
    case "all":
    default:
      return `${repoId}:all`;
  }
}
