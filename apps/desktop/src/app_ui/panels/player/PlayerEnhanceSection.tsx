/**
 * 媒体播放器右侧选项栏「视频增强（超分与复原）」分组内容组件。
 */

import type { CSSProperties, JSX } from "react";
import type { ThemeName } from "@hamster-pouch/ui";
import type { Translate, TranslationKey } from "../../i18n";
import { SwitchToggle } from "../../shared/SwitchToggle";
import type { PlayerSettingsHandle } from "./usePlayerSettings";
import {
  PLAYER_ANIME4K_MODES,
  PLAYER_GENERAL_ENHANCE_MODES,
  PLAYER_RANGES,
  PLAYER_SUPER_RES_ENGINES,
} from "./playerSettings";

export interface PlayerEnhanceSectionProps {
  handle: PlayerSettingsHandle;
  activeEnhance: string;
  theme: ThemeName;
  t: Translate;
}

function EnhanceRange({
  label,
  value,
  min,
  max,
  step,
  onChange,
  onReset,
  t,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  onReset: () => void;
  t: Translate;
}): JSX.Element {
  const span = max - min;
  const pct = span > 0 ? Math.min(100, Math.max(0, ((value - min) / span) * 100)) : 0;
  return (
    <div className="br-opt">
      <div className="br-opt-head">
        <span>{label}</span>
        <button
          type="button"
          className="br-opt-value"
          onClick={onReset}
          title={t("player.optionReset")}
        >
          {value}
        </button>
      </div>
      <input
        type="range"
        className="br-range"
        style={{ "--range-pct": `${pct}%` } as CSSProperties}
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}

export function PlayerEnhanceSection({
  handle,
  activeEnhance,
  theme,
  t,
}: PlayerEnhanceSectionProps): JSX.Element {
  const { settings, update, reset } = handle;
  const engine = settings.superResEngine;

  return (
    <>
      <div className="br-opt">
        <div className="br-opt-head">
          <span>{t("player.settings.superResEngine")}</span>
          {activeEnhance !== "off" && (
            <span className="br-opt-value mono">{activeEnhance}</span>
          )}
        </div>
        <div className="br-choice">
          {PLAYER_SUPER_RES_ENGINES.map((item) => (
            <button
              key={item}
              type="button"
              className={`br-choice-item player-chip${engine === item ? " br-choice-item-active" : ""}`}
              onClick={() => update("superResEngine", item)}
            >
              {t(`player.enhance.engine.${item}` as TranslationKey)}
            </button>
          ))}
        </div>
      </div>

      {engine === "anime4k" && (
        <>
          <div className="br-opt">
            <div className="br-opt-head">
              <span>{t("player.settings.anime4kMode")}</span>
            </div>
            <div className="br-choice">
              {PLAYER_ANIME4K_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={`br-choice-item player-chip${settings.anime4kMode === mode ? " br-choice-item-active" : ""}`}
                  onClick={() => update("anime4kMode", mode)}
                >
                  {t(`player.enhance.anime4k.${mode}` as TranslationKey)}
                </button>
              ))}
            </div>
          </div>

          <div className="br-opt player-switch-row">
            <span>{t("player.settings.anime4kClampHighlights")}</span>
            <SwitchToggle
              checked={settings.anime4kClampHighlights}
              theme={theme}
              onChange={(v) => update("anime4kClampHighlights", v)}
              label={t("player.settings.anime4kClampHighlights")}
            />
          </div>
        </>
      )}

      {engine === "general" && (
        <>
          <div className="br-opt">
            <div className="br-opt-head">
              <span>{t("player.settings.generalEnhanceMode")}</span>
            </div>
            <div className="br-choice">
              {PLAYER_GENERAL_ENHANCE_MODES.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={`br-choice-item player-chip${settings.generalEnhanceMode === mode ? " br-choice-item-active" : ""}`}
                  onClick={() => update("generalEnhanceMode", mode)}
                >
                  {t(`player.enhance.general.${mode}` as TranslationKey)}
                </button>
              ))}
            </div>
          </div>

          <EnhanceRange
            label={t("player.settings.generalEnhanceStrength")}
            value={settings.generalEnhanceStrength}
            min={PLAYER_RANGES.generalEnhanceStrength.min}
            max={PLAYER_RANGES.generalEnhanceStrength.max}
            step={PLAYER_RANGES.generalEnhanceStrength.step}
            onChange={(v) => update("generalEnhanceStrength", v)}
            onReset={() => reset("generalEnhanceStrength")}
            t={t}
          />

          <EnhanceRange
            label={t("player.settings.generalEnhanceClarity")}
            value={settings.generalEnhanceClarity}
            min={PLAYER_RANGES.generalEnhanceClarity.min}
            max={PLAYER_RANGES.generalEnhanceClarity.max}
            step={PLAYER_RANGES.generalEnhanceClarity.step}
            onChange={(v) => update("generalEnhanceClarity", v)}
            onReset={() => reset("generalEnhanceClarity")}
            t={t}
          />
        </>
      )}
    </>
  );
}
