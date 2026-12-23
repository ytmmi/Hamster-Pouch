/**
 * 标记链路继承的**纯逻辑**（对象集合 → 子集合 / 对象）。
 *
 * 零 React / Tauri 依赖：可被前端单元测试与门禁直接 import 驱动。
 *
 * 语义约定（用户已确认 A1–A5）：
 * 1. **按当前浏览/操作链路继承（A1）**：
 *    - 从相册进入对象时，仅继承该相册及其父相册链的标记（不叠加物理源/目录标记）；
 *    - 从源/目录进入对象时，仅继承覆盖该对象的源根 → 普通祖先目录链的标记。
 * 2. **集合嵌套逐级向下传递（A2）**：父相册 → 子相册、源根 → 子目录逐级传递，
 *    子集合不可取消父集合给予的标记。
 * 3. **已登记程序目录视为对象（A3）**：
 *    - 程序目录本身只继承其严格祖先（源根与普通目录）的标记，自身标记存 `file_marks`；
 *    - 若程序启用按需内部扫描，内部文件只继承程序根之上的源根与普通目录标记，
 *      **不**继承程序目录自身的标记。
 * 4. **动态派生、不可取消、重叠还原（A5）**：
 *    - 继承标记不写入下级存储，只在读取/分发/展示/筛选时取并集；
 *    - 下级若与上级有重叠标记，在链路内仍锁定不可取消；集合移除后下级自身标记自动保留。
 */

import type { PanelMarksState } from "./panelMarks";

const marksOf = (
  state: PanelMarksState,
  scope: "albums" | "sources",
  key: string,
): readonly string[] => state.marks[scope][key] ?? [];

/** 相册父链节点最小形状（`AlbumItem` 直接满足）。 */
export interface AlbumParentNode {
  id: string;
  parent_album_id: string | null;
}

/** 已登记程序根最小形状（兼容 `ProgramRootRef` 的 camelCase 与 `ProgramItem` 的 snake_case）。 */
export interface ProgramRootPrefix {
  source_id: string;
  dir_relative_path: string;
}

/** 归一化 `ProgramRootRef`（`sourceId` / `relativePath`）为 {@link ProgramRootPrefix}。 */
export function toProgramRootPrefixes(
  roots: readonly ({ sourceId: string; relativePath: string } | ProgramRootPrefix)[],
): ProgramRootPrefix[] {
  return roots.map((r) =>
    "sourceId" in r
      ? { source_id: r.sourceId, dir_relative_path: r.relativePath }
      : { source_id: r.source_id, dir_relative_path: r.dir_relative_path },
  );
}

/** 保序去重合并多组标记列表。 */
export function mergeMarks(...lists: readonly (readonly string[])[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    for (const token of list) {
      if (!token || seen.has(token)) continue;
      seen.add(token);
      out.push(token);
    }
  }
  return out;
}

/** 归一化源内相对路径：统一 `/` 分隔符并去掉首尾斜杠。 */
export function normalizeRelPath(raw: string): string {
  return raw
    .replace(/\\/g, "/")
    .split("/")
    .filter((seg) => seg.length > 0 && seg !== ".")
    .join("/");
}

/** 判别某目录是否等于某个已登记程序根，或位于其子树之内。 */
export function isProgramDirOrInside(
  sourceId: string,
  dirRel: string,
  programRoots: readonly ProgramRootPrefix[],
): boolean {
  const target = normalizeRelPath(dirRel);
  if (!target) return false;
  return programRoots.some((root) => {
    if (root.source_id !== sourceId) return false;
    const prefix = normalizeRelPath(root.dir_relative_path);
    if (!prefix) return false;
    return target === prefix || target.startsWith(`${prefix}/`);
  });
}

/**
 * 返回相册链上的相册 ID（按从根到当前顺序，含防环）。
 *
 * `includeSelf = false` 用于计算相册自身「继承自父相册」的标记；
 * `includeSelf = true` 用于计算相册内对象「继承自当前相册及祖先」的标记。
 */
export function albumAncestorIds(
  albumId: string,
  albumById: ReadonlyMap<string, AlbumParentNode>,
  includeSelf: boolean,
): string[] {
  const chain: string[] = [];
  const visited = new Set<string>();
  if (!includeSelf) visited.add(albumId);
  let cursor: string | null = includeSelf
    ? albumId
    : (albumById.get(albumId)?.parent_album_id ?? null);
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    chain.push(cursor);
    cursor = albumById.get(cursor)?.parent_album_id ?? null;
  }
  chain.reverse();
  return chain;
}

/** 某相册**继承自祖先相册**的标记（不含该相册自身标记）。 */
export function inheritedMarksForAlbum(
  state: PanelMarksState,
  albumId: string,
  albumById: ReadonlyMap<string, AlbumParentNode>,
): string[] {
  const ancestors = albumAncestorIds(albumId, albumById, false);
  return mergeMarks(...ancestors.map((id) => marksOf(state, "albums", id)));
}

/** 某相册的**有效标记** = 自身标记 ∪ 祖先相册链继承标记。 */
export function effectiveMarksForAlbum(
  state: PanelMarksState,
  albumId: string,
  albumById: ReadonlyMap<string, AlbumParentNode>,
): string[] {
  return mergeMarks(
    marksOf(state, "albums", albumId),
    inheritedMarksForAlbum(state, albumId, albumById),
  );
}

/**
 * 返回源根或目录节点的**严格祖先集合 key**（不含自身）。
 *
 * 遇已登记程序根立即停止（程序目录视为对象，不作为集合向下传递标记）。
 */
export function sourceAncestorKeysForDir(
  sourceId: string,
  relativePath: string | null,
  programRoots: readonly ProgramRootPrefix[] = [],
): string[] {
  if (!sourceId || relativePath === null) return [];
  const norm = normalizeRelPath(relativePath);
  if (!norm) return [];
  const segments = norm.split("/");
  const keys: string[] = [`src:${sourceId}`];
  let acc = "";
  for (let i = 0; i < segments.length - 1; i += 1) {
    acc = acc ? `${acc}/${segments[i]}` : segments[i];
    if (isProgramDirOrInside(sourceId, acc, programRoots)) {
      break;
    }
    keys.push(`dir:${sourceId}/${acc}`);
  }
  return keys;
}

/**
 * 返回对象（单文件或已登记程序目录）覆盖到的源集合 key 链。
 *
 * - `isProgramDir = true`（程序目录对象）：取严格祖先（源根 + 上方普通目录），不含程序目录自身；
 * - `isProgramDir = false`（普通文件对象）：取其所在目录前缀链（源根 + 所有普通祖先目录），
 *   进入任意已登记程序根时立即截断（A3）。
 */
export function sourceAncestorKeysForObject(
  sourceId: string,
  relativePath: string,
  isProgramDir: boolean,
  programRoots: readonly ProgramRootPrefix[] = [],
): string[] {
  if (!sourceId) return [];
  if (isProgramDir) {
    return sourceAncestorKeysForDir(sourceId, relativePath, programRoots);
  }
  const norm = normalizeRelPath(relativePath);
  if (!norm) return [`src:${sourceId}`];
  const segments = norm.split("/");
  const keys: string[] = [`src:${sourceId}`];
  let acc = "";
  for (let i = 0; i < segments.length - 1; i += 1) {
    acc = acc ? `${acc}/${segments[i]}` : segments[i];
    if (isProgramDirOrInside(sourceId, acc, programRoots)) {
      break;
    }
    keys.push(`dir:${sourceId}/${acc}`);
  }
  return keys;
}

/** 源树节点（源根或普通目录）的自身 key。 */
export function sourceNodeKey(sourceId: string, relativePath: string | null): string {
  if (relativePath === null) return `src:${sourceId}`;
  const norm = normalizeRelPath(relativePath);
  return norm ? `dir:${sourceId}/${norm}` : `src:${sourceId}`;
}

/** 源根或普通目录**继承自祖先集合**的标记（不含自身）。 */
export function inheritedMarksForSourceNode(
  state: PanelMarksState,
  sourceId: string,
  relativePath: string | null,
  programRoots: readonly ProgramRootPrefix[] = [],
): string[] {
  const keys = sourceAncestorKeysForDir(sourceId, relativePath, programRoots);
  return mergeMarks(...keys.map((key) => marksOf(state, "sources", key)));
}

/** 源根或普通目录的**有效标记** = 自身标记 ∪ 祖先集合链继承标记。 */
export function effectiveMarksForSourceNode(
  state: PanelMarksState,
  sourceId: string,
  relativePath: string | null,
  programRoots: readonly ProgramRootPrefix[] = [],
): string[] {
  const ownKey = sourceNodeKey(sourceId, relativePath);
  return mergeMarks(
    marksOf(state, "sources", ownKey),
    inheritedMarksForSourceNode(state, sourceId, relativePath, programRoots),
  );
}

/** 对象在当前浏览/操作链路中的归属描述。 */
export type ObjectMarkChain =
  | {
      kind: "album";
      albumId: string;
      leafAlbumId?: string | null;
      albumById: ReadonlyMap<string, AlbumParentNode>;
    }
  | {
      kind: "source";
      sourceId: string;
      relativePath: string;
      isProgramDir?: boolean;
      programRoots: readonly ProgramRootPrefix[];
    };

/** 计算对象在当前链路中**继承自对象集合**的标记（只读，不可在对象侧取消）。 */
export function inheritedMarksForObject(
  state: PanelMarksState,
  chain: ObjectMarkChain,
): string[] {
  if (chain.kind === "album") {
    const startId =
      chain.leafAlbumId && chain.albumById.has(chain.leafAlbumId)
        ? chain.leafAlbumId
        : chain.albumId;
    const ids = albumAncestorIds(startId, chain.albumById, true);
    return mergeMarks(...ids.map((id) => marksOf(state, "albums", id)));
  }
  const keys = sourceAncestorKeysForObject(
    chain.sourceId,
    chain.relativePath,
    chain.isProgramDir === true,
    chain.programRoots,
  );
  return mergeMarks(...keys.map((key) => marksOf(state, "sources", key)));
}

/** 对象的**有效标记** = 自身标记 ∪ 当前链路继承标记。 */
export function effectiveMarksForObject(
  ownMarks: readonly string[],
  inheritedMarks: readonly string[],
): string[] {
  return mergeMarks(ownMarks, inheritedMarks);
}

/** 该标记在当前链路中是否由上级集合赋予（为真则必须锁定不可取消）。 */
export function isMarkLockedByInheritance(
  token: string,
  inheritedMarks: readonly string[],
): boolean {
  return inheritedMarks.includes(token);
}

/** 多个对象选中时，计算共同被继承锁定的标记（全部选中项都继承的标记）。 */
export function commonInheritedMarks(
  lists: readonly (readonly string[])[],
): string[] {
  if (lists.length === 0) return [];
  if (lists.length === 1) return [...lists[0]];
  const sets = lists.slice(1).map((list) => new Set(list));
  return lists[0].filter((token) => sets.every((s) => s.has(token)));
}
