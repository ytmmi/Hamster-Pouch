/**
 * 源树的**程序角标与双击打开档案**（D272 / 规划 §15.7.1 S1–S3 + §15.8）。
 *
 * ## 为什么从 `SourcePanel.tsx` 抽出来
 *
 * `SourcePanel.tsx` 在规划 §15.14 里被点名「1138 行，**只做小改，别再往里加逻辑**」，
 * 而程序角标这一摊（判据 + 双击落点 + 三态渲染）本身就是一组**有自己判据的完整行为**。
 * 混进去的结果是面板继续往 1200 行门禁顶，而判据与渲染又散在渲染函数里没法被门禁直接驱动。
 *
 * 这里只留**两件事**，且都不含 React：
 *
 * 1. [`sourceBadgeTier`]：把源树节点与程序根清单交给 `programLink.programBadgeTier`
 *    的那一层薄封装（把 `source_id` / `relative_path` 的字段名映射过去）；
 * 2. [`openProgramProfile`]：双击程序根时的三步（上报 + `setSelectedFile` + `focusPanel`）。
 *
 * **判据本身仍然只在 `programLink.ts`**（零依赖纯逻辑，门禁直接 import 它）。
 * 本文件不重新判定"这是不是程序"——`sourceMenu.ts` 的头注释写死了这条纪律。
 */

import type { AppContextValue } from "../core/AppContext";
import type { ProgramRootRef, SourceTreeNode } from "../shared/types";
import { programBadgeTier, type ProgramBadgeTier } from "./programpreview/programLink";

/**
 * 这个源树节点该画哪一档角标（`root` 实心 / `inner` 半透明 / `none` 不画）。
 *
 * 只做**字段名映射**：`SourceTreeNode` 的 `source_id` / `relative_path` / `is_program`
 * 交给 `programBadgeTier` 的 `sourceId` / `relativePath` / `isProgram`。
 *
 * ## 两个参数各管什么（缺一条判据就不成立）
 *
 * - `node.is_program`：后端 `source.tree` 给的**前缀**语义——"在不在某个根之下"；
 * - `roots`：`source.programRoots` 给的**相等**判据——"哪些路径**是**根"。
 *
 * 后者**必须**传：`is_program` 与 `program_file_id` 都是"是否在子树内"的语义，
 * 光凭树节点分不出"我是不是根"（而 `program_file_id` 在 `inner` 档指向的是
 * **拥有者**，拿它当"我是根"的判据会把后代目录全判成根）。
 *
 * ## 源根恒不画
 *
 * `relative_path === null` 即源根：它是源本身，不是某个程序
 * （与 `sourceMenuKind` 的"源根恒不是程序目录"逐字一致）。
 */
export function sourceBadgeTier(
  node: SourceTreeNode,
  ownerSourceId: string,
  roots: readonly ProgramRootRef[],
): ProgramBadgeTier {
  return programBadgeTier({
    // 源根节点自己带 `source_id`，子目录节点的 `source_id` 恒 `null`（取所属源）。
    sourceId: node.source_id ?? ownerSourceId,
    relativePath: node.relative_path,
    isProgram: node.is_program,
    roots,
  });
}

/**
 * 双击源树上的**程序根**时该做什么（S2 / S3）。
 *
 * ## 为什么只在 `root` 档触发
 *
 * 双击一个只是"在程序之下"的 `inner` 目录，用户的意图仍然是**进这个目录**，
 * 而不是"打开拥有它的那个程序"——后者应该双击那个程序根本身。
 *
 * ## 为什么单击不加任何东西（硬约束）
 *
 * 单击已经有三条副作用（`setSourceId` / `setDirPath` / 上报 `mediaType: "source"`），
 * 再加一条就是把**导航**与**打开**混在一起。**单击行为一个字都没改**。
 *
 * ## 上报为什么是"追加"而不是"替换"
 *
 * 单击那条 `mediaType: "source"` 的上报**保留不动**（既有蓝图不回归），
 * 这里追加一条程序语义，让默认图 v10 的那条链求值得到。
 * `marks` 写 `["program"]`：程序行登记时**恒带** `program` 标记
 * （`program.register` 的 `add_file_mark`），而默认图的类目是 `unlimited`——
 * 不带标记的话这条链会对图像 / 音频也命中（D271 实测过那个形态）。
 */
export function openProgramProfile(
  app: AppContextValue,
  node: SourceTreeNode,
  ownerSourceId: string,
): void {
  const fileId = node.program_file_id;
  // `null` = 这个节点没有程序行（普通目录）。调用方已按 `root` 档过滤，
  // 这里是**防御**：判据不该依赖调用点一定做对了。
  if (fileId === null) return;
  app.dispatch({
    trigger: "double_click",
    target: { mediaType: "program", fileId, marks: ["program"] },
  });
  // `selectedFile` 是档案的**载入开关**：`ProgramProfilePanel` 只认
  // `media_type === "program"` 的那一条（见它的 `fileId` 派生）。
  app.setSelectedFile({
    id: fileId,
    source_id: ownerSourceId,
    relative_path: node.relative_path ?? "",
    media_type: "program",
    marks: [],
    size: 0,
    mtime: "",
    width: null,
    height: null,
  });
  app.focusPanel("programprofile");
}
