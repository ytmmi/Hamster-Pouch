/**
 * 程序预览磁贴的**拖拽载荷**（纯逻辑，零依赖：不 import React、不 import Tauri）。
 *
 * ## 为什么单独成文件
 *
 * 门禁（`tools/panels/program-preview.mjs`）直接 `import` 这个模块跑断言，不经 React
 * 渲染。"拖拽时到底带哪些 id"这条判据如果写进组件里，门禁就覆盖不到它——而它恰恰是
 * 最容易漂移的一处（多选 vs 单选、空载荷、载荷格式）。
 *
 * ## 载荷协议：**复用**既有的 `application/x-hp-files`
 *
 * tag 表（`TagTablePanel.tsx`）与相册（`AlbumPanel.tsx`）已经会说这套协议：
 * 载荷是 `JSON.stringify(string[])`（文件 id 数组）。程序行在方案 C 下**就是一个
 * `files` 行**（`media_type = 'program'`），它的 `file_id` 与媒体行的 `id` 同一种东西，
 * 因此程序磁贴**必须**产出同一份载荷——**落点两侧零改动**即可工作：
 *
 * - tag 表：`readFileIds` → `api.tagAdd({ repoId, fileIds, tagName })`
 * - 相册：`dropFiles` → `api.albumAddMember({ repoId, albumId, fileIds })`
 *
 * 自造第二套 MIME 只会让落点认不出来——那正是本模块存在的理由：把"用哪套协议"钉死。
 *
 * ## 多选拖拽的口径（与媒体预览**逐条对齐**）
 *
 * 媒体预览（`panels/mediaPreviewSelection.ts` 的 `dragStart`）是：
 *
 * 1. 拖拽项**不在**选中集里 ⇒ 先把它单选出来（拖拽即改选中）；
 * 2. 载荷 = 拖拽后的选中集：拖拽项在选中集里就带**整个选中集**，否则只带它自己。
 *
 * 程序预览沿用同一口径（全局 `app.selectedIds`，与媒体预览 / 图书预览同一份选中集），
 * 不另立规则。
 */

/**
 * 文件拖拽载荷的 MIME（与媒体预览、tag 表、相册面板**同一套**）。
 *
 * 相册面板另有 `application/x-hp-album`（拖的是相册本身，不是文件）——两者不可混用。
 */
export const PROGRAM_DRAG_MIME = "application/x-hp-files";

/** 载荷里的 id 是否可用（非空、非纯空白）。 */
function isRealId(id: string): boolean {
  return id.trim().length > 0;
}

/**
 * 拖拽载荷要带哪些 id（媒体预览同一口径）。
 *
 * - 拖拽项**在**选中集里 ⇒ 带**整个选中集**（多选拖拽 = 一次拖走全部选中项）；
 * - 拖拽项**不在**选中集里 ⇒ 只带它自己（拖一个没选中的东西，不该把别的捎上）。
 *
 * **恒不返回空数组**：落点两侧都把"空载荷"当成"什么都没拖"，那会让用户以为拖坏了。
 * 因此最坏情况也返回 `[draggedId]`（哪怕它自己是空串——真实场景里它恒非空）。
 */
export function buildProgramDragIds(
  draggedId: string,
  selectedIds: ReadonlySet<string>,
): string[] {
  const ids = selectedIds.has(draggedId) ? [...selectedIds] : [draggedId];
  const out = ids.filter(isRealId);
  if (out.length === 0) out.push(draggedId);
  return out;
}

/**
 * 拖拽载荷的**字符串**形态（`JSON.stringify(string[])`，与媒体预览逐字节同款）。
 *
 * 落点两侧都用 `JSON.parse` + 过滤非字符串来读它（`TagTablePanel.readFileIds` /
 * `AlbumPanel.dropFiles`），所以形状必须锁死：**数组**、元素**字符串**。
 */
export function buildProgramDragPayload(
  draggedId: string,
  selectedIds: ReadonlySet<string>,
): string {
  return JSON.stringify(buildProgramDragIds(draggedId, selectedIds));
}
