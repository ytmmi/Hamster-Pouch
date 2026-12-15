import type { JSX } from "react";
import type { AppContextValue } from "../../core/AppContext";
import type { Translate } from "../../i18n";
import { SwitchToggle } from "../../shared/SwitchToggle";
import type { SourceExclusionItem } from "../../shared/types";

export interface UnexcludeModalProps {
  sourceId: string;
  theme: AppContextValue["theme"];
  exclusions: SourceExclusionItem[];
  checked: Set<string>;
  onToggle: (relativePath: string, next: boolean) => void;
  onRestore: (all: boolean) => void;
  onClose: () => void;
  t: Translate;
}

/** 「取消排除」清单弹窗：逐个勾选恢复（复用任务浮窗的遮罩/卡片样式）。 */
export function UnexcludeModal({
  sourceId,
  theme,
  exclusions,
  checked,
  onToggle,
  onRestore,
  onClose,
  t,
}: UnexcludeModalProps): JSX.Element {
  return (
    <div className="task-overlay" onClick={onClose}>
      <div className="task-card exclude-card" onClick={(e) => e.stopPropagation()}>
        <div className="task-title">{t("source.unexcludeTitle")}</div>
        <div className="exclude-hint">{t("source.unexcludeHint")}</div>
        <div className="exclude-list">
          {exclusions
            .filter((e) => e.source_id === sourceId)
            .map((e) => (
              // 容器必须是 `<span>`：`<label>` 不得包住可交互元素，
              // 勾选框走宿主统一的胶囊开关（原生复选框在 app_ui 内被 check:settings 禁止）
              <span key={e.relative_path} className="exclude-row">
                <SwitchToggle
                  checked={checked.has(e.relative_path)}
                  theme={theme}
                  label={e.relative_path}
                  onChange={(next) => onToggle(e.relative_path, next)}
                />
                <span className="exclude-path" title={e.relative_path}>
                  {e.relative_path}
                </span>
              </span>
            ))}
        </div>
        <div className="task-actions">
          <button className="menu-item" onClick={() => onRestore(false)}>
            {t("source.unexcludeSelected")}
          </button>
          <button className="menu-item" onClick={() => onRestore(true)}>
            {t("source.unexcludeAll")}
          </button>
          <button className="menu-item" onClick={onClose}>
            {t("common.cancel")}
          </button>
        </div>
      </div>
    </div>
  );
}
