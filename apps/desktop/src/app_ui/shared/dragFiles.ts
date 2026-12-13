/**
 * 文件拖拽共享状态与载荷读取。
 *
 * 媒体预览面板在桌面端发起系统原生拖拽（Windows OLE `DoDragDrop` + `CF_HDROP`）时，
 * WebView2 的 HTML5 拖拽事件不会携带自定义 MIME `application/x-hp-files`，而是表现为
 * `"Files"` 类型。这里用模块级共享状态保留本次内部拖拽的文件 ID 列表，使标签表、
 * 相册面板与文件夹卡片在原生拖拽期间依然能够准确识别并接收落点。
 */

export const FILES_DRAG_MIME = "application/x-hp-files";

let activeDraggedFileIds: string[] | null = null;
let activeDraggedMediaType: string | null = null;

export function setActiveDraggedFiles(ids: string[] | null, mediaType?: string | null): void {
  activeDraggedFileIds = ids && ids.length > 0 ? [...ids] : null;
  activeDraggedMediaType = activeDraggedFileIds ? (mediaType ?? null) : null;
}

export function getActiveDraggedFiles(): string[] | null {
  return activeDraggedFileIds;
}

export function getActiveDraggedMediaType(): string | null {
  return activeDraggedMediaType;
}

export function hasDraggedFiles(e: { dataTransfer: DataTransfer | null }): boolean {
  const dt = e.dataTransfer;
  if (!dt) return false;
  if (dt.types.includes(FILES_DRAG_MIME)) return true;
  return activeDraggedFileIds !== null && dt.types.includes("Files");
}

export function readDraggedFileIds(e: { dataTransfer: DataTransfer | null }): string[] {
  const dt = e.dataTransfer;
  if (dt) {
    const raw = dt.getData(FILES_DRAG_MIME);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.filter((x): x is string => typeof x === "string");
        }
      } catch {
        // 忽略非法载荷，继续回退到内部拖拽状态
      }
    }
  }
  return activeDraggedFileIds ? [...activeDraggedFileIds] : [];
}
