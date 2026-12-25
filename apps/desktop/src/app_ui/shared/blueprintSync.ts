/**
 * 布局 ↔ 蓝图同步（用户需求：布局内调整组后，蓝图自动生成对应节点）。
 *
 * 保存布局时，把当前 dockview 组结构合并进仓库默认蓝图：
 * - 布局里出现、但蓝图中缺失的面板 → 自动补 `control` 节点（panel_id=面板 id）；
 * - 含多个面板的 dockview 组 → 自动补 `group` 节点（独立组）+ 各成员的 `contains` 边
 *   （D59：成员边统一用 `contains`，不再用已降级的 `memberOf`）；
 * - 新节点归属**当前层**（D51：文档已分层时节点必须带 `layer`，否则后端拒绝保存）；
 * - 只做增量合并（不动用户已有的节点/边），合并后保存蓝图。
 *
 * 保存走 `blueprint.save` 命令，因此后端会广播 `blueprint.changed`（D59 要求）。
 */

import type { BlueprintGraph } from "@hamster-pouch/config";
import {
  forUserSave,
  isSyncBlueprintEnabled,
  makeEmptyBlueprint,
  normalizeLayersForSave,
  panelTitleKeyOf,
  SETTING_KEYS,
} from "@hamster-pouch/config";
import type { DockviewApi } from "dockview-react";

import * as api from "./api";
import { currentLayerKey } from "./blueprintRuntime";
import { diffGroupsIntoBlueprint, panelIdsOfGroup } from "./blueprintSyncHelper";

export { diffGroupsIntoBlueprint, panelIdsOfGroup };

/** 由当前 dockview 结构推导需要补进蓝图的控件/组节点与边。 */
export function diffLayoutIntoBlueprint(
  dv: DockviewApi,
  doc: BlueprintGraph,
  layerKey?: string | null,
): BlueprintGraph {
  return diffGroupsIntoBlueprint(dv.groups, doc, {
    layerKey,
    titleKeyOf: (panelId) => panelTitleKeyOf(panelId) ?? undefined,
  });
}

/**
 * 把当前布局同步进仓库默认蓝图（无默认则取内置默认起步），并保存蓝图；
 * 返回绑定到布局的蓝图 ID（= 默认蓝图 ID）。
 */
export async function syncBlueprintFromLayout(
  repoId: string,
  dv: DockviewApi,
): Promise<string | null> {
  // D59 开关（默认开）：关闭时不把布局结构同步进蓝图，只保存布局本身（不碰蓝图）。
  const enabled = await api
    .settingGet({ key: SETTING_KEYS.syncBlueprint })
    .then((r) => (r.value === null ? null : String(r.value)))
    .catch(() => null);
  if (!isSyncBlueprintEnabled(enabled)) {
    return null;
  }
  try {
    // 同步进**当前层**（D51/D53）：新节点归属该层。
    const layerKey = currentLayerKey();
    const docJson = await api.blueprintGetDefault({ repoId });
    let doc: BlueprintGraph = docJson
      ? (JSON.parse(docJson) as BlueprintGraph)
      : makeEmptyBlueprint();
    doc = diffLayoutIntoBlueprint(dv, doc, layerKey);

    let defaultItem = (await api.blueprintList({ repoId })).find(
      (i) => i.is_default,
    );
    if (!defaultItem) {
      // 无默认蓝图 → 先播种内置「默认」再同步到用户克隆。
      const created = await api.blueprintEnsureSeeded({
        repoId,
        name: "默认",
        blueprintJson: JSON.stringify(makeEmptyBlueprint()),
      });
      await api.blueprintSetDefault({ repoId, blueprintId: created.id });
      defaultItem = (await api.blueprintList({ repoId })).find(
        (i) => i.is_default,
      );
      if (!defaultItem) {
        return null;
      }
      doc = diffLayoutIntoBlueprint(dv, doc, layerKey);
    }
    // 只读保护：禁止直接修改「默认」（seeded）蓝图；若默认蓝图受保护，则克隆一份新的用户蓝图。
    if (defaultItem.origin === "seeded" || defaultItem.name === "默认") {
      const cloneName = `${defaultItem.name}-自定义-${Date.now().toString(36).slice(-4)}`;
      const cloned = await api.blueprintCreate({
        repoId,
        name: cloneName,
        blueprintJson: JSON.stringify(
          forUserSave(normalizeLayersForSave(doc)),
        ),
      });
      return cloned.id;
    }
    await api.blueprintSave({
      repoId,
      blueprintId: defaultItem.id,
      name: defaultItem.name,
      // 同步布局结构后的文档已含用户/布局信息：去掉内置默认标记，停止自动升级覆盖；
      // 并归一化分层，保证"文档已分层则节点都带 layer"（D58）。
      blueprintJson: JSON.stringify(
        forUserSave(normalizeLayersForSave(doc)),
      ),
    });
    return defaultItem.id;
  } catch {
    return null;
  }
}
