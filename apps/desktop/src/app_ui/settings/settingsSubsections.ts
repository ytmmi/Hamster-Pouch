/**
 * 设置页单 section 内的子分节与高级折叠纯函数。
 *
 * 保持 `settingsRegistry.detailSectionsOf("panel", "panel.player")` 返回单个 section 不变，
 * 仅在渲染层按 `decl.section_key` 与 `decl.advanced` 做视觉分组与默认折叠。
 */

import type { SettingDecl } from "@hamster-pouch/config";

export interface SettingsSubsection {
  sectionKey: string;
  primary: SettingDecl[];
  advanced: SettingDecl[];
}

/**
 * 若 `decls` 中没有任何项声明 `section_key`，返回 `null`（维持扁平渲染）。
 * 否则按首次出现顺序聚合成子分节列表，并拆分 `primary` 与 `advanced`。
 */
export function groupSectionDecls(
  decls: readonly SettingDecl[],
): SettingsSubsection[] | null {
  if (!decls.some((d) => Boolean(d.section_key))) {
    return null;
  }

  const order: string[] = [];
  const map = new Map<string, SettingsSubsection>();

  for (const decl of decls) {
    const key = decl.section_key ?? "";
    let group = map.get(key);
    if (!group) {
      group = { sectionKey: key, primary: [], advanced: [] };
      map.set(key, group);
      order.push(key);
    }
    if (decl.advanced) {
      group.advanced.push(decl);
    } else {
      group.primary.push(decl);
    }
  }

  return order.map((k) => map.get(k)!);
}

/**
 * 若 `storageKey` 落在某个子分节的 `advanced` 列表中，返回该子分节的 `sectionKey`；
 * 否则返回 `null`。用于顶部搜索命中高级项时自动展开对应折叠区。
 */
export function findAdvancedSectionKeyForDecl(
  subsections: readonly SettingsSubsection[] | null,
  storageKey: string | null | undefined,
  getStorageKey: (decl: SettingDecl) => string,
): string | null {
  if (!subsections || !storageKey) return null;
  for (const sub of subsections) {
    if (sub.advanced.some((decl) => getStorageKey(decl) === storageKey)) {
      return sub.sectionKey;
    }
  }
  return null;
}
