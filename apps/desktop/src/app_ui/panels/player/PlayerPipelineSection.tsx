/**
 * 媒体播放器右侧控制栏「渲染与画质链路」分组（从 `PlayerOptionsRail.tsx` 拆出，保持单文件远低于 1200 行上限）。
 */

import type { CSSProperties, JSX } from "react";
import type { ThemeName } from "@hamster-pouch/ui";
import type { TranslationKey, Translate } from "../../i18n";
import { SwitchToggle } from "../../shared/SwitchToggle";
import type { PlayerSettingsHandle } from "./usePlayerSettings";
import {
  PLAYER_COLOR_RANGES,
  PLAYER_DEBAND_PRESETS,
  PLAYER_DECODE_MODES,
  PLAYER_DEINTERLACE_MODES,
  PLAYER_DITHER_DEPTHS,
  PLAYER_DITHER_MODES,
  PLAYER_DOWNSCALERS,
  PLAYER_FRAME_PACING_MODES,
  PLAYER_QUALITY_PRESETS,
  PLAYER_RANGES,
  PLAYER_UPSCALERS,
} from "./playerSettings";

export interface PlayerPipelineRangeRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  displayValue?: string;
  disabled?: boolean;
  onChange: (value: number) => void;
  onReset: () => void;
  t: Translate;
}

export function PlayerRangeRow({
  label,
  value,
  min,
  max,
  step,
  unit,
  displayValue,
  disabled = false,
  onChange,
  onReset,
  t,
}: PlayerPipelineRangeRowProps): JSX.Element {
  const span = max - min;
  const pct = span > 0 ? Math.min(100, Math.max(0, ((value - min) / span) * 100)) : 0;
  return (
    <div className={`br-opt${disabled ? " player-opt-disabled" : ""}`}>
      <div className="br-opt-head">
        <span>{label}</span>
        <button
          type="button"
          className="br-opt-value"
          disabled={disabled}
          onClick={onReset}
          title={t("player.optionReset")}
        >
          {displayValue ?? `${value}${unit ?? ""}`}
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
        disabled={disabled}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}

export interface PlayerPipelineSectionProps {
  handle: PlayerSettingsHandle;
  backendBadge: string;
  theme: ThemeName;
  t: Translate;
}

export function PlayerPipelineSection({
  handle,
  backendBadge,
  theme,
  t,
}: PlayerPipelineSectionProps): JSX.Element {
  const { settings, applyQualityPreset, applyDebandPreset, updatePipelineParam, reset } = handle;
  return (
    <>
      <div className="br-opt">
        <div className="br-opt-head">
          <span>{t("player.settings.qualityPreset")}</span>
          <span className="player-badge mono">{backendBadge}</span>
        </div>
        <div className="br-choice">
          {PLAYER_QUALITY_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              className={`br-choice-item player-chip${settings.qualityPreset === preset ? " br-choice-item-active" : ""}`}
              onClick={() => applyQualityPreset(preset)}
            >
              {t(`player.pipeline.preset.${preset}` as TranslationKey)}
            </button>
          ))}
        </div>
      </div>

      <div className="br-opt-divider" />
      <div className="player-subhead dim">{t("player.pipeline.sub.decode")}</div>
      <div className="br-opt">
        <div className="br-opt-head">
          <span>{t("player.settings.decodeMode")}</span>
        </div>
        <div className="br-choice">
          {PLAYER_DECODE_MODES.map((m) => (
            <button
              key={m}
              type="button"
              className={`br-choice-item player-chip${settings.decodeMode === m ? " br-choice-item-active" : ""}`}
              onClick={() => updatePipelineParam("decodeMode", m)}
            >
              {t(`player.pipeline.decode.${m}` as TranslationKey)}
            </button>
          ))}
        </div>
      </div>
      <div className="br-opt">
        <div className="br-opt-head">
          <span>{t("player.settings.deinterlace")}</span>
        </div>
        <div className="br-choice">
          {PLAYER_DEINTERLACE_MODES.map((m) => (
            <button
              key={m}
              type="button"
              className={`br-choice-item player-chip${settings.deinterlace === m ? " br-choice-item-active" : ""}`}
              onClick={() => updatePipelineParam("deinterlace", m)}
            >
              {t(`player.pipeline.deint.${m}` as TranslationKey)}
            </button>
          ))}
        </div>
      </div>

      <div className="br-opt-divider" />
      <div className="player-subhead dim">{t("player.pipeline.sub.deband")}</div>
      <div className="br-opt">
        <div className="br-opt-head">
          <span>{t("player.settings.debandPreset")}</span>
        </div>
        <div className="br-choice">
          {PLAYER_DEBAND_PRESETS.map((p) => (
            <button
              key={p}
              type="button"
              className={`br-choice-item player-chip${settings.debandPreset === p ? " br-choice-item-active" : ""}`}
              onClick={() => applyDebandPreset(p)}
            >
              {t(`player.pipeline.deband.${p}` as TranslationKey)}
            </button>
          ))}
        </div>
      </div>
      <PlayerRangeRow
        label={t("player.settings.debandIterations")}
        value={settings.debandIterations}
        min={PLAYER_RANGES.debandIterations.min}
        max={PLAYER_RANGES.debandIterations.max}
        step={1}
        disabled={settings.debandPreset === "off"}
        onChange={(v) => updatePipelineParam("debandIterations", v)}
        onReset={() => reset("debandIterations")}
        t={t}
      />
      <PlayerRangeRow
        label={t("player.settings.debandThreshold")}
        value={settings.debandThreshold}
        min={PLAYER_RANGES.debandThreshold.min}
        max={PLAYER_RANGES.debandThreshold.max}
        step={1}
        disabled={settings.debandPreset === "off"}
        onChange={(v) => updatePipelineParam("debandThreshold", v)}
        onReset={() => reset("debandThreshold")}
        t={t}
      />
      <PlayerRangeRow
        label={t("player.settings.debandRange")}
        value={settings.debandRange}
        min={PLAYER_RANGES.debandRange.min}
        max={PLAYER_RANGES.debandRange.max}
        step={1}
        disabled={settings.debandPreset === "off"}
        onChange={(v) => updatePipelineParam("debandRange", v)}
        onReset={() => reset("debandRange")}
        t={t}
      />
      <PlayerRangeRow
        label={t("player.settings.debandGrain")}
        value={settings.debandGrain}
        min={PLAYER_RANGES.debandGrain.min}
        max={PLAYER_RANGES.debandGrain.max}
        step={1}
        disabled={settings.debandPreset === "off"}
        onChange={(v) => updatePipelineParam("debandGrain", v)}
        onReset={() => reset("debandGrain")}
        t={t}
      />

      <div className="br-opt-divider" />
      <div className="player-subhead dim">{t("player.pipeline.sub.scale")}</div>
      <div className="br-opt">
        <div className="br-opt-head">
          <span>{t("player.settings.upscaler")}</span>
        </div>
        <div className="br-choice">
          {PLAYER_UPSCALERS.map((u) => (
            <button
              key={u}
              type="button"
              className={`br-choice-item player-chip${settings.upscaler === u ? " br-choice-item-active" : ""}`}
              onClick={() => updatePipelineParam("upscaler", u)}
            >
              {t(`player.pipeline.upscaler.${u}` as TranslationKey)}
            </button>
          ))}
        </div>
      </div>
      <div className="br-opt">
        <div className="br-opt-head">
          <span>{t("player.settings.downscaler")}</span>
        </div>
        <div className="br-choice">
          {PLAYER_DOWNSCALERS.map((d) => (
            <button
              key={d}
              type="button"
              className={`br-choice-item player-chip${settings.downscaler === d ? " br-choice-item-active" : ""}`}
              onClick={() => updatePipelineParam("downscaler", d)}
            >
              {t(`player.pipeline.downscaler.${d}` as TranslationKey)}
            </button>
          ))}
        </div>
      </div>
      <div className="br-opt player-switch-row">
        <span>{t("player.settings.antiRinging")}</span>
        <SwitchToggle
          checked={settings.antiRinging}
          theme={theme}
          onChange={(v) => updatePipelineParam("antiRinging", v)}
          label={t("player.settings.antiRinging")}
        />
      </div>
      <div className="br-opt player-switch-row">
        <span>{t("player.settings.sigmoidUpscaling")}</span>
        <SwitchToggle
          checked={settings.sigmoidUpscaling}
          theme={theme}
          onChange={(v) => updatePipelineParam("sigmoidUpscaling", v)}
          label={t("player.settings.sigmoidUpscaling")}
        />
      </div>
      <div className="br-opt player-switch-row">
        <span>{t("player.settings.linearDownscaling")}</span>
        <SwitchToggle
          checked={settings.linearDownscaling}
          theme={theme}
          onChange={(v) => updatePipelineParam("linearDownscaling", v)}
          label={t("player.settings.linearDownscaling")}
        />
      </div>

      <div className="br-opt-divider" />
      <div className="player-subhead dim">{t("player.pipeline.sub.dither")}</div>
      <div className="br-opt">
        <div className="br-opt-head">
          <span>{t("player.settings.colorRange")}</span>
        </div>
        <div className="br-choice">
          {PLAYER_COLOR_RANGES.map((c) => (
            <button
              key={c}
              type="button"
              className={`br-choice-item player-chip${settings.colorRange === c ? " br-choice-item-active" : ""}`}
              onClick={() => updatePipelineParam("colorRange", c)}
            >
              {t(`player.pipeline.colorRange.${c}` as TranslationKey)}
            </button>
          ))}
        </div>
      </div>
      <div className="br-opt">
        <div className="br-opt-head">
          <span>{t("player.settings.ditherMode")}</span>
        </div>
        <div className="br-choice">
          {PLAYER_DITHER_MODES.map((d) => (
            <button
              key={d}
              type="button"
              className={`br-choice-item player-chip${settings.ditherMode === d ? " br-choice-item-active" : ""}`}
              onClick={() => updatePipelineParam("ditherMode", d)}
            >
              {t(`player.pipeline.dither.${d}` as TranslationKey)}
            </button>
          ))}
        </div>
      </div>
      <div className="br-opt">
        <div className="br-opt-head">
          <span>{t("player.settings.ditherDepth")}</span>
        </div>
        <div className="br-choice">
          {PLAYER_DITHER_DEPTHS.map((d) => (
            <button
              key={d}
              type="button"
              className={`br-choice-item player-chip${settings.ditherDepth === d ? " br-choice-item-active" : ""}`}
              onClick={() => updatePipelineParam("ditherDepth", d)}
            >
              {t(`player.pipeline.ditherDepth.${d}` as TranslationKey)}
            </button>
          ))}
        </div>
      </div>

      <div className="br-opt-divider" />
      <div className="player-subhead dim">{t("player.pipeline.sub.pacing")}</div>
      <div className="br-opt">
        <div className="br-opt-head">
          <span>{t("player.settings.framePacingMode")}</span>
        </div>
        <div className="br-choice">
          {PLAYER_FRAME_PACING_MODES.map((m) => (
            <button
              key={m}
              type="button"
              className={`br-choice-item player-chip${settings.framePacingMode === m ? " br-choice-item-active" : ""}`}
              onClick={() => updatePipelineParam("framePacingMode", m)}
            >
              {t(`player.pipeline.pacing.${m}` as TranslationKey)}
            </button>
          ))}
        </div>
      </div>
      <PlayerRangeRow
        label={t("player.settings.sceneCutThreshold")}
        value={settings.sceneCutThreshold}
        min={PLAYER_RANGES.sceneCutThreshold.min}
        max={PLAYER_RANGES.sceneCutThreshold.max}
        step={1}
        unit="%"
        disabled={settings.framePacingMode !== "oversample_auto"}
        onChange={(v) => updatePipelineParam("sceneCutThreshold", v)}
        onReset={() => reset("sceneCutThreshold")}
        t={t}
      />
      <div className="br-opt player-switch-row">
        <span>{t("player.settings.audioClockSync")}</span>
        <SwitchToggle
          checked={settings.audioClockSync}
          theme={theme}
          disabled={settings.framePacingMode === "off"}
          onChange={(v) => updatePipelineParam("audioClockSync", v)}
          label={t("player.settings.audioClockSync")}
        />
      </div>
    </>
  );
}