import { useEffect, useRef, type JSX } from "react";
import type { SourceTreeNode } from "../../shared/types";

/** 取路径最后一段文件夹名。 */
export function baseName(path: string): string {
  const parts = path.replace(/[\\/]+$/, "").split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/** 路径比较：同一文件夹只应挂载一次（Windows 路径忽略大小写，统一分隔符与末尾斜杠）。 */
export function samePath(a: string, b: string): boolean {
  const isWindowsPath = (p: string) => p.includes("\\") || /^[A-Za-z]:/.test(p);
  const normalize = (p: string) => p.replace(/[\\/]+$/, "").replace(/\\/g, "/");
  const na = normalize(a);
  const nb = normalize(b);
  if (isWindowsPath(a) || isWindowsPath(b)) {
    return na.toLowerCase() === nb.toLowerCase();
  }
  return na === nb;
}

/** 路径文本：过长省略尾部；悬停时滚轮可水平滚动查看完整路径。 */
export function PathText({ path }: { path: string }): JSX.Element {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) {
      return;
    }
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth > el.clientWidth) {
        el.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  return (
    <span ref={ref} className="source-path" title={path}>
      {path}
    </span>
  );
}

export interface SourceContextMenuState {
  x: number;
  y: number;
  sourceId: string;
  /** 右键目标相对路径：源根为 null，子文件夹为该节点 relative_path。 */
  relativePath: string | null;
  /** 右键目标显示名（用于「复制为相册」的相册名）。 */
  name: string;
  /**
   * 这个目标**是不是已登记的程序目录**（D264）。
   *
   * 后端在 `source.tree` 里给的标记（判据与扫描器的剪枝判据一致）——
   * 前端**不自己猜**，否则界面会跟库的登记状态分叉。
   */
  isProgram: boolean;
  /**
   * 该程序行的 `files.id`（**只有程序根本身有**；后端在树里一并给出）。
   *
   * 「取消登记」命令要的**恰恰是程序行的 id**，因此前端不必再发一条命令去查。
   */
  programFileId: string | null;
}

/** 递归移除指定 source_id 的节点（卸载后本地即时更新）。 */
export function removeBySourceId(
  nodes: SourceTreeNode[],
  sourceId: string,
): SourceTreeNode[] {
  return nodes
    .filter((n) => n.source_id !== sourceId)
    .map((n) => ({ ...n, children: removeBySourceId(n.children, sourceId) }));
}
