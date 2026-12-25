/**
 * 「全部设置」系统界面（RFC 0010 决策 7 / `docs/spec/settings-standard.md`）。
 *
 * - **系统界面**：宿主提供、用户不可自定义；**不是蓝图层**（不进 `blueprints` 表、
 *   不受蓝图引擎管辖、不参与 `panel_layouts`）；
 * - **应用级**：跨仓库共享；值只写全局库 `app_settings`（键值对，**不新增库表**）；
 * - 结构：**顶部搜索框 + 左右分栏**。左侧 = 大类（面板/插件含二级列表），
 *   右侧 = **左侧当前选择**的详情——主从结构，不是左侧整栏的混合：面板/插件只渲染
 *   所选那一项的分节，界面/蓝图/语言渲染该大类的分节。选择项没有任何设置项时，
 *   右侧只留一行空态，**不写说明文字**（无设置项的面板不进入列表，见
 *   `settingsRegistry.panelsWithSettings`）。
 *
 * 打开入口是顶部设置区的「更多设置」（`MenuBar`）。
 */

import { Fragment, useCallback, useEffect, useMemo, useState, type JSX } from "react";

import {
  SETTING_CATEGORIES,
  SETTING_KEYS,
  allSettingDecls,
  settingDeclByKey,
  type SettingCategory,
  type SettingDecl,
  type SettingValue,
} from "@hamster-pouch/config";

import * as api from "../shared/api";
import { errorTextOf } from "../shared/api/response";
import { SwitchToggle } from "../shared/SwitchToggle";
import { shortcutFromEvent } from "../shared/shortcut";
import { useApp } from "../core/AppContext";
import { publishSettingChanged } from "../core/settingChangeStore";
import type { Translate, TranslationKey } from "../i18n";
import { AboutPanel } from "./AboutPanel";
import { AiProviderSettings } from "./AiProviderSettings";
import { McpServiceStatus } from "./McpServiceStatus";
import { RenderBackendStatus } from "./RenderBackendStatus";
import { SystemStoragePanel } from "./SystemStoragePanel";
import {
  allSettingCategories,
  decodeSettingValue,
  detailSectionsOf,
  encodeSettingValue,
  flatSubItems,
  searchSettings,
  settingCategoryTitleKey,
  storageKeyOf,
  subGroupsOf,
} from "./settingsRegistry";
import {
  findAdvancedSectionKeyForDecl,
  groupSectionDecls,
} from "./settingsSubsections";

export interface SettingsAppProps {
  onClose: () => void;
  /** 主题变化（设置项 `ui.theme` 写库后同步宿主主题）。 */
  onThemeChange: (theme: "light" | "dark") => void;
  /** 语言变化（设置项 `ui.language` 写库后同步宿主语言）。 */
  onLanguageChange: (language: "zh-CN" | "zh-TW" | "en") => void;
}

export function SettingsApp({
  onClose,
  onThemeChange,
  onLanguageChange,
}: SettingsAppProps): JSX.Element {
  const app = useApp();
  const { t } = app;
  const [category, setCategory] = useState<SettingCategory>("interface");
  /** 左侧二级项的当前选择；`null` = 未显式选择（回退到该大类第一项）。 */
  const [sub, setSub] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [expandedSubsections, setExpandedSubsections] = useState<Record<string, boolean>>({});
  const [focusKey, setFocusKey] = useState<string | null>(null);

  // 读取全部应用设置（一次读完，界面据注册表按 `kind` 还原）。
  const reload = useCallback(async () => {
    try {
      const result = await api.settingList();
      setValues(Object.fromEntries(result.items.map((row) => [row.key, String(row.value)])));
    } catch (e) {
      // D76：`HpError.message` 只作诊断，界面按错误码走 i18n（D27）。
      app.status(t("settings.loadFailed", { err: errorTextOf(t, e) }), "error");
    }
  }, [app, t]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // `setting.changed`：设置变更**不广播**仓库级事件（不触发蓝图/布局对账），
  // 只用来刷新「全部设置」界面自身（`docs/spec/commands-events.md` 3.13）。
  useEffect(() => {
    let dispose: (() => void) | undefined;
    void (async () => {
      try {
        const { listenHp } = await import("../shared/events");
        dispose = await listenHp("setting.changed", () => {
          void reload();
        });
      } catch {
        /* 非 Tauri 运行时忽略 */
      }
    })();
    return () => dispose?.();
  }, [reload]);

  const writeValue = useCallback(
    async (decl: SettingDecl, value: SettingValue) => {
      const key = storageKeyOf(decl);
      try {
        await api.settingSet({ key, value: value as string | number | boolean });
        setValues((prev) => ({ ...prev, [key]: encodeSettingValue(value) }));
        // 同窗口即时生效：面板订阅这个本地广播，不必等 `setting.changed` 的 IPC 往返
        // （跨窗口仍是后端事件负责，见 `core/settingChangeStore.ts`）。
        publishSettingChanged(key);
        app.status(t("settings.saved", { name: t(decl.title_key as TranslationKey) }), "ok");
        // 宿主设置里的主题/语言即时生效（与旧的顶部设置同一行为）。
        if (key === "ui.theme" && (value === "light" || value === "dark")) {
          onThemeChange(value);
        }
        if (
          key === "ui.language" &&
          (value === "zh-CN" || value === "zh-TW" || value === "en")
        ) {
          onLanguageChange(value);
        }
      } catch (e) {
        app.status(t("settings.saveFailed", { err: errorTextOf(t, e) }), "error");
      }
    },
    [app, onLanguageChange, onThemeChange, t],
  );

  const resetValue = useCallback(
    async (decl: SettingDecl) => {
      const key = storageKeyOf(decl);
      try {
        await api.settingReset({ key });
        setValues((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
        // 恢复缺省同样要即时生效（面板回到声明缺省值）。
        publishSettingChanged(key);
        app.status(t("settings.resetDone"), "ok");
      } catch (e) {
        app.status(t("settings.saveFailed", { err: errorTextOf(t, e) }), "error");
      }
    },
    [app, t],
  );

  const subGroups = useMemo(() => subGroupsOf(category), [category]);
  const subItems = useMemo(() => flatSubItems(category), [category]);
  /** 左侧当前高亮的二级项：显式选择优先，否则取第一项；大类自身是叶子时为 `null`。 */
  const activeSub =
    sub && subItems.some((item) => item.anchor === sub) ? sub : (subItems[0]?.anchor ?? null);
  /**
   * 右侧**只**显示左侧当前选择的详情（主从结构，不是整栏混合）：
   * 面板/插件取所选那一项的分节；界面/蓝图/语言取该大类的分节。
   */
  const sections = useMemo(
    () => detailSectionsOf(category, activeSub),
    [category, activeSub],
  );
  const hits = useMemo(
    () => searchSettings(query, (key) => t(key as TranslationKey)),
    [query, t],
  );

  // 搜索跳转到高级参数时，自动展开其所属子分节并滚动高亮到该设置行。
  useEffect(() => {
    if (!focusKey || query.trim() !== "") return;
    for (const section of sections) {
      const subsections = groupSectionDecls(section.decls);
      const advSecKey = findAdvancedSectionKeyForDecl(subsections, focusKey, storageKeyOf);
      if (advSecKey) {
        setExpandedSubsections((prev) =>
          prev[advSecKey] ? prev : { ...prev, [advSecKey]: true },
        );
      }
    }
    const timer = window.setTimeout(() => {
      const rows = document.querySelectorAll(".settings-row[data-setting-key]");
      for (const node of rows) {
        const el = node as HTMLElement;
        if (el.dataset.settingKey === focusKey) {
          el.scrollIntoView({ block: "center", behavior: "smooth" });
          break;
        }
      }
    }, 40);
    return () => window.clearTimeout(timer);
  }, [focusKey, query, sections]);
  /**
   * 「关于」大类的唯一设置项（`ui.autoCheckUpdate`）。它由 `AboutPanel` 自己渲染成
   * 「更新」卡片里的胶囊开关，而不是走通用 `SettingRow`——所以这里手动解码/写回。
   */
  const autoCheckUpdateDecl = useMemo(() => settingDeclByKey(SETTING_KEYS.autoCheckUpdate), []);
  const autoCheckUpdateOn = useMemo(() => {
    if (autoCheckUpdateDecl === undefined) return false;
    const raw = values[storageKeyOf(autoCheckUpdateDecl)];
    return raw === undefined ? autoCheckUpdateDecl.default === true : raw === "true";
  }, [autoCheckUpdateDecl, values]);
  const setAutoCheckUpdate = useCallback(
    (next: boolean) => {
      if (autoCheckUpdateDecl === undefined) return;
      void writeValue(autoCheckUpdateDecl, next);
    },
    [autoCheckUpdateDecl, writeValue],
  );
  /** 当前选择没有任何设置项（含"整类为空"）→ 右侧只留一行空态。 */
  const detailEmpty = sections.every((section) => section.decls.length === 0);
  /**
   * MCP 服务状态块的刷新键：三项 `mcp.*` 设置任一变化就重新拉一次状态。
   * 写入后后端会同步重应用服务，所以这里只按"设置值变了"触发即可，
   * 不必等 `setting.changed` 的 IPC 往返（同窗口 `writeValue` 也会更新 `values`）。
   */
  const mcpReloadKey = `${values["mcp.enabled"] ?? ""}|${values["mcp.port"] ?? ""}|${
    values["mcp.allowWrite"] ?? ""
  }`;

  /** 切换大类：清掉二级选择，使右侧落到该大类首项。 */
  const selectCategory = (next: SettingCategory) => {
    setCategory(next);
    setSub(null);
  };

  return (
    <div className="settings-overlay" role="dialog" aria-modal="true" aria-label={t("settings.title")}>
      <div className="settings-window">
        <header className="settings-header">
          <span className="settings-title">{t("settings.title")}</span>
          <input
            className="settings-search"
            type="search"
            placeholder={t("settings.searchPlaceholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button className="menu-item small" onClick={onClose}>
            {t("settings.close")}
          </button>
        </header>
        <div className="settings-body">
          <nav className="settings-nav">
            {allSettingCategories().map((item) => (
              <div key={item}>
                <button
                  className={`settings-nav-item ${item === category ? "active" : ""}`}
                  onClick={() => selectCategory(item)}
                >
                  {t(settingCategoryTitleKey(item) as TranslationKey)}
                </button>
                {item === category &&
                  subGroups.map((group, index) => (
                    <div key={group.groupKey ?? index} className="settings-nav-group">
                      {group.groupKey && (
                        <span className="settings-nav-group-title">
                          {t(group.groupKey as TranslationKey)}
                        </span>
                      )}
                      {group.items.map((entry) => (
                        <button
                          key={entry.anchor}
                          className={`settings-nav-sub ${
                            entry.anchor === activeSub ? "active" : ""
                          }`}
                          onClick={() => setSub(entry.anchor)}
                        >
                          {t(entry.titleKey as TranslationKey)}
                        </button>
                      ))}
                    </div>
                  ))}
              </div>
            ))}
          </nav>
          <div className="settings-detail">
            {query.trim() !== "" && (
              <div className="settings-search-results">
                <div className="section-title">{t("settings.searchPlaceholder")}</div>
                {hits.length === 0 && <span className="placeholder">{t("settings.searchEmpty")}</span>}
                {hits.map((hit) => (
                  <button
                    key={hit.storageKey}
                    className="menu-item grow"
                    onClick={() => {
                      setCategory(hit.category);
                      // 主从结构：直接选中命中项所属的二级节点，右侧即显示它的详情。
                      setSub(anchorForHit(hit.ownerTitleKey, hit.storageKey));
                      setFocusKey(hit.storageKey);
                      setQuery("");
                    }}
                  >
                    {t(settingCategoryTitleKey(hit.category) as TranslationKey)} ·{" "}
                    {t(hit.titleKey as TranslationKey)}
                    {hit.ownerTitleKey && ` · ${t(hit.ownerTitleKey as TranslationKey)}`}
                  </button>
                ))}
              </div>
            )}
            {!query.trim() && category === "ai" && <AiProviderSettings />}
            {!query.trim() && detailEmpty && category !== "about" && category !== "system" && (
              <span className="placeholder">{t("settings.empty")}</span>
            )}
            {!query.trim() &&
              !detailEmpty &&
              category !== "about" &&
              category !== "system" &&
              sections.map((section) => {
                const subsections = groupSectionDecls(section.decls);
                const renderDeclList = (decls: readonly SettingDecl[]) =>
                  decls.map((decl, index) => (
                    <Fragment key={storageKeyOf(decl)}>
                      {/*
                        分组分隔线：声明里 `divider_before = true` 的项**之前**画一条横线。
                        分节内的第一项上写它无意义（上面已经有分节标题的分隔线），忽略掉。
                      */}
                      {decl.divider_before && index > 0 && (
                        <div className="settings-row-divider" role="separator" />
                      )}
                      <SettingRow
                        decl={decl}
                        raw={values[storageKeyOf(decl)]}
                        highlighted={focusKey === storageKeyOf(decl)}
                        t={t}
                        theme={app.theme}
                        onWrite={writeValue}
                        onReset={resetValue}
                      />
                    </Fragment>
                  ));

                return (
                  <section key={section.anchor} className="settings-section">
                    <div className="section-title">{t(section.titleKey as TranslationKey)}</div>
                    <hr className="settings-divider" />
                    {subsections
                      ? subsections.map((subSection) => {
                          const expanded = Boolean(expandedSubsections[subSection.sectionKey]);
                          return (
                            <div key={subSection.sectionKey} className="settings-subsection">
                              {subSection.sectionKey && (
                                <div className="settings-subsection-title">
                                  {t(subSection.sectionKey as TranslationKey)}
                                </div>
                              )}
                              {renderDeclList(subSection.primary)}
                              {subSection.advanced.length > 0 && (
                                <div className="settings-advanced-block">
                                  <button
                                    type="button"
                                    className="settings-advanced-toggle"
                                    aria-expanded={expanded}
                                    onClick={() =>
                                      setExpandedSubsections((prev) => ({
                                        ...prev,
                                        [subSection.sectionKey]: !expanded,
                                      }))
                                    }
                                  >
                                    {expanded ? "▾ " : "▸ "}
                                    {t(
                                      (expanded
                                        ? "settings.subsection.advancedHide"
                                        : "settings.subsection.advancedShow") as TranslationKey,
                                      { count: subSection.advanced.length },
                                    )}
                                  </button>
                                  {expanded && renderDeclList(subSection.advanced)}
                                </div>
                              )}
                            </div>
                          );
                        })
                      : renderDeclList(section.decls)}
                    {/*
                      「性能」分节末尾补一行只读事实（RFC 0013 §9）：偏好可能是 auto，
                      真正在画的那一档由运行时探测决定，用户得看得见。
                    */}
                    {category === "interface" && section.titleKey === "settings.section.performance" && (
                      <RenderBackendStatus t={t} />
                    )}
                  </section>
                );
              })}
            {/*
              MCP 大类额外渲染**服务状态**块（D119）：设置项只声明"要不要开 / 端口 / 写权限"，
              客户端接入信息（端点 + token + 工具数）是运行时事实，走 `mcp.status` 命令而非设置注册表。
              放在设置项之后，因为用户是先开服务、再复制接入信息。
            */}
            {!query.trim() && category === "mcp" && (
              <McpServiceStatus t={t} reloadKey={mcpReloadKey} />
            )}
            {/*
              「关于」大类（D140）整块自渲染：右侧是"构建时事实卡片 + 更新卡片"，
              不是"一行一个设置项"的通用排版。它下面唯一的设置项 `ui.autoCheckUpdate`
              由 `AboutPanel` 画成更新卡片里的胶囊开关，所以上面那段通用渲染对它关掉。
            */}
            {!query.trim() && category === "system" && (
              <SystemStoragePanel
                t={t}
                values={values}
                onReloadSettings={reload}
              />
            )}
            {!query.trim() && category === "about" && (
              <AboutPanel
                t={t}
                theme={app.theme}
                autoCheckUpdate={autoCheckUpdateOn}
                onAutoCheckUpdate={setAutoCheckUpdate}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** 搜索命中项的滚动锚点：面板/插件命中落在其分节上，宿主项落在大类首节。 */
function anchorForHit(ownerTitleKey: string | undefined, storageKey: string): string {
  if (storageKey.startsWith("panel.")) {
    return `panel.${storageKey.slice("panel.".length).split(".").slice(0, -1).join(".")}`;
  }
  if (storageKey.startsWith("plugin.")) {
    const rest = storageKey.slice("plugin.".length);
    return `plugin.${rest.split(".").slice(0, -1).join(".")}`;
  }
  return ownerTitleKey ?? "";
}

/** 单个设置项：按 `kind` 渲染**受控输入**（只取 6 种输入类，`button` 不允许）。 */
function SettingRow({
  decl,
  raw,
  highlighted = false,
  t,
  theme,
  onWrite,
  onReset,
}: {
  decl: SettingDecl;
  raw: string | undefined;
  highlighted?: boolean;
  t: Translate;
  /** 当前主题（胶囊开关按 token 表取色）。 */
  theme: "light" | "dark";
  onWrite: (decl: SettingDecl, value: SettingValue) => void;
  onReset: (decl: SettingDecl) => void;
}): JSX.Element {
  const value = raw === undefined ? decl.default : decodeSettingValue(decl, raw);
  /**
   * 值是否**偏离声明缺省**（决定要不要给「恢复默认」）。
   *
   * 比较口径必须收口在这一处，否则数字会假阳性：`numberInput` / `slider` 落库是字符串
   * （`encodeSettingValue` 的 `String(value)`），声明缺省是数字（如 `default: 100`），
   * 直接 `raw !== decl.default` 会得到 `"100" !== 100` = 恒真。因此统一走
   * `encodeSettingValue(decl.default)`——它与写入路径是同一个序列化函数，两边编码天然一致；
   * `raw === undefined`（从未写过）直接视为未改动。
   */
  const changedFromDefault =
    raw !== undefined &&
    decl.default !== undefined &&
    raw !== encodeSettingValue(decl.default);
  // 声明了 `requires_capability` 的设置项在**无法确认授权**时按"未授权"置灰并说明
  // （`docs/spec/settings-standard.md` 第 8 节软告警 1）：本版能力授权通道尚未接线，
  // 因此该字段一旦声明即置灰，而不是静默当作已授权。
  const locked = decl.requires_capability !== undefined;
  const title = t(decl.title_key as TranslationKey);

  const control = () => {
    switch (decl.kind) {
      // `switch` = 立即生效的开关 → 胶囊按钮（`shared/SwitchToggle.tsx`，与控件标准的 switch 同一形态）。
      case "switch":
        return (
          <SwitchToggle
            checked={value === true}
            theme={theme}
            label={title}
            disabled={locked}
            onChange={(next) => onWrite(decl, next)}
          />
        );
      // `checkbox` = 表单式布尔值：**渲染形态与 `switch` 相同**（都走胶囊开关），
      // 区别只在契约语义（`checkbox` 不是"立即生效的开关"，但宿主不给它第二套外观）。
      case "checkbox":
        return (
          <SwitchToggle
            checked={value === true}
            theme={theme}
            label={title}
            disabled={locked}
            onChange={(next) => onWrite(decl, next)}
          />
        );
      case "numberInput":
        return (
          <input
            type="number"
            disabled={locked}
            min={decl.min}
            max={decl.max}
            step={decl.step}
            value={typeof value === "number" ? value : 0}
            onChange={(e) => onWrite(decl, Number(e.target.value) || 0)}
          />
        );
      case "slider": {
        const numericVal = typeof value === "number" ? value : 0;
        return (
          <div className="settings-range-wrap">
            <input
              type="range"
              disabled={locked}
              min={decl.min}
              max={decl.max}
              step={decl.step}
              value={numericVal}
              onChange={(e) => onWrite(decl, Number(e.target.value) || 0)}
            />
            <span className="settings-range-value mono">{numericVal}</span>
          </div>
        );
      }
      case "select":
        return (
          <select
            disabled={locked}
            value={typeof value === "string" ? value : ""}
            onChange={(e) => onWrite(decl, e.target.value)}
          >
            {(decl.options ?? []).map((option) => (
              <option key={option.value} value={option.value}>
                {t(option.title_key as TranslationKey)}
              </option>
            ))}
          </select>
        );
      default:
        if (decl.id.startsWith("ui.shortcut.")) {
          return (
            <input
              type="text"
              readOnly
              disabled={locked}
              value={typeof value === "string" ? value : ""}
              placeholder={t("settings.interface.shortcutRecordHint")}
              title={t("settings.interface.shortcutRecordHint")}
              onKeyDown={(e) => {
                if (e.key === "Tab") return;
                e.preventDefault();
                e.stopPropagation();
                const recorded = shortcutFromEvent(e.nativeEvent);
                if (recorded) {
                  onWrite(decl, recorded);
                }
              }}
            />
          );
        }
        return (
          <input
            type="text"
            disabled={locked}
            value={typeof value === "string" ? value : ""}
            onChange={(e) => onWrite(decl, e.target.value)}
          />
        );
    }
  };

  return (
    <div
      className={`settings-row ${locked ? "locked" : ""} ${highlighted ? "is-highlighted" : ""}`}
      data-setting-key={storageKeyOf(decl)}
    >
      <div className="settings-row-label">
        <label>{title}</label>
        {decl.scope === "repo" && <span className="dim">{t("settings.scope.repo")}</span>}
        {locked && (
          <span className="dim">
            {t("settings.requiresCapability", { cap: decl.requires_capability ?? "" })}
          </span>
        )}
      </div>
      {/*
        值区：控制件在右、「恢复默认」在控制件**左边**（2026-11-24 用户口径，原先在右边）。
        只在该项的值与声明缺省**不同**时才给这个按钮——从未改过的项上它是必然无效果的空操作
        （与图书封面的「恢复默认」同一取舍）。容器里两项的直接顺序就是视觉顺序：
        DOM 在前 = 左边，因此按钮写在控制件之前，不靠 `order` / `row-reverse` 之类的魔法。
      */}
      <div className="settings-row-value">
        {changedFromDefault && (
          <button
            className="menu-item small settings-reset"
            onClick={() => onReset(decl)}
            title={t("settings.reset")}
          >
            {t("settings.reset")}
          </button>
        )}
        <div className="settings-row-control">{control()}</div>
      </div>
    </div>
  );
}

/** 设置注册表里的全部大类（供门禁与诊断展示）。 */
export const SETTINGS_CATEGORIES = SETTING_CATEGORIES;

/** 注册表规模（供诊断：设置项总数）。 */
export function settingsDeclCount(): number {
  return allSettingDecls().length;
}
