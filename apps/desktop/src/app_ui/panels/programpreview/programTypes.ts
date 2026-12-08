/**
 * 程序预览 / 程序档案共用的**视图模型**。
 *
 * ## 字段名：生成类型的原样，不做转换
 *
 * `program.*` 的返回值由 `hp-dto` 的 ts-rs 生成到 `packages/shared-types`（禁手改）。
 * 本项目的 DTO 命名口径是**混用**的（见 `docs/spec/shared-types.md`）：
 *
 * - 列表 / 详情这类**返回值**用 serde 默认的 snake_case（`file_id` / `icon_status`）；
 * - 事件负载与少数分页体显式 `rename_all = "camelCase"`（`runId` / `estimatedRunSeconds`）。
 *
 * 这里**不做驼峰转换**：转一次就多一处可能与生成类型分叉的映射，而"前端字段名与
 * 后端一致"本身有价值（搜一个名字能在两侧都搜到）。代价是同一份代码里两种命名并存——
 * 那是既有口径，不是本模块引入的。
 */

import type {
  ProgramCandidate as GeneratedCandidate,
  ProgramDetail as GeneratedDetail,
  ProgramItem as GeneratedItem,
  ProgramLaunchItem as GeneratedLaunchItem,
  ProgramRunStats as GeneratedStats,
} from "@hamster-pouch/shared-types";

/**
 * 程序预览的列表行 = 生成类型 + `id`。
 *
 * `drainPages`（游标翻页的去重键）要求条目上有 `id`，而程序条目的身份字段叫
 * `file_id`（它就是一个 `files` 行，改名反而更糊涂）。`id` 与 `file_id` **同值**，
 * 只为满足那个形状，不参与显示。
 */
export interface ProgramRowItem extends GeneratedItem {
  id: string;
}

/** 由生成类型构造列表行。 */
export function toRowItem(item: GeneratedItem): ProgramRowItem {
  return { ...item, id: item.file_id };
}

/** 候选行（直接复用生成类型）。 */
export type ProgramCandidate = GeneratedCandidate;

/** 程序档案（直接复用生成类型）。 */
export type ProgramDetail = GeneratedDetail;

/** 运行统计（直接复用生成类型）。 */
export type ProgramRunStats = GeneratedStats;

/** 启动项（主 exe 与备用项同形）。 */
export type ProgramLaunchItem = GeneratedLaunchItem;
