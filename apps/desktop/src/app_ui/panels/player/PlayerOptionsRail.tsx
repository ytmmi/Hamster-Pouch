/**
 * 媒体播放器右侧单边「更多」参数侧栏：
 * 严格复用图书阅读器的 `.br-rail.br-rail-right` 视觉体系、主题变量与 160ms 动画，
 * 底部停在控制栏上方（`bottom: 0`，决策 A3）。
 * 内部为 5 个可折叠手风琴分组，顶部提供全局「全部重置」，每组标题提供独立「重置」。
 */

import type { CSSProperties, JSX, ReactNode } from "react";
import type { ThemeName } from "@hamster-pouch/ui";
import type { TranslationKey, Translate } from "../../i18n";
import { SwitchToggle } from "../../shared/SwitchToggle";
import { ChevronIcon } from "../shared/icons";
import { formatClock } from "../shared/time";
import type { PlayerAudioTrack, PlayerMediaTracksResult } from "../../shared/api/player";
import type { VideoPipelineTelemetry } from "../../render/video/types";
import type { PlayerSettingsHandle } from "./usePlayerSettings";
import type { PlayerRuntimeStats } from "./usePlayerStats";
import { PlayerEnhanceSection } from "./PlayerEnhanceSection";
import { PlayerPipelineSection } from "./PlayerPipelineSection";
import {
  PLAYER_ASPECT_RATIOS,
  PLAYER_ENHANCE_PRESETS,
  PLAYER_EQ_BANDS,
  PLAYER_EQ_PRESETS,
  PLAYER_RANGES,
  PLAYER_SPEED_PRESETS,
  formatBitrate,
  formatCodecUpper,
  type PlayerRailSectionKey,
  type PlayerRotation,
} from "./playerSettings";

export interface AbLoopState {
  pointA: number | null;
  pointB: number | null;
  enabled: boolean;
}

export interface PlayerOptionsRailProps {
  closing?: boolean;
  onClose: () => void;
  theme: ThemeName;
  handle: PlayerSettingsHandle;
  // 会话态控制（不落库）
  abLoop: AbLoopState;
  onSetPointA: () => void;
  onSetPointB: () => void;
  onToggleAbLoop: () => void;
  onClearAbLoop: () => void;
  audioDelayMs: number;
  onAudioDelayChange: (ms: number) => void;
  subtitleDelayMs: number;
  onSubtitleDelayChange: (ms: number) => void;
  rotation: PlayerRotation;
  onRotationChange: (deg: PlayerRotation) => void;
  flipH: boolean;
  flipV: boolean;
  onToggleFlipH: () => void;
  onToggleFlipV: () => void;
  onResetGeometry: () => void;
  // 字幕类型与媒体信息
  activeSubtitleKind: "text" | "ass" | "pgs" | null;
  tracksInfo: PlayerMediaTracksResult | null;
  activeAudioTrack: PlayerAudioTrack | null;
  decodeLabel: string;
  stats: PlayerRuntimeStats;
  telemetry: VideoPipelineTelemetry;
  t: Translate;
}

function RangeRow({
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
}: {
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
}): JSX.Element {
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

function AccordionSection({
  title,
  expanded,
  onToggle,
  onReset,
  resetLabel,
  children,
}: {
  title: string;
  expanded: boolean;
  onToggle: () => void;
  onReset?: () => void;
  resetLabel: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <section className={`player-acc${expanded ? " is-open" : ""}`}>
      <div className="player-acc-head">
        <button type="button" className="player-acc-toggle" onClick={onToggle} aria-expanded={expanded}>
          <span className={`tree-arrow${expanded ? " on" : ""}`}>
            <ChevronIcon />
          </span>
          <span className="player-acc-title">{title}</span>
        </button>
        {onReset && (
          <button type="button" className="player-acc-reset" onClick={onReset}>
            {resetLabel}
          </button>
        )}
      </div>
      {expanded && <div className="player-acc-body">{children}</div>}
    </section>
  );
}

export function PlayerOptionsRail({
  closing = false,
  onClose,
  theme,
  handle,
  abLoop,
  onSetPointA,
  onSetPointB,
  onToggleAbLoop,
  onClearAbLoop,
  audioDelayMs,
  onAudioDelayChange,
  subtitleDelayMs,
  onSubtitleDelayChange,
  rotation,
  onRotationChange,
  flipH,
  flipV,
  onToggleFlipH,
  onToggleFlipV,
  onResetGeometry,
  activeSubtitleKind,
  tracksInfo,
  activeAudioTrack,
  decodeLabel,
  stats,
  telemetry,
  t,
}: PlayerOptionsRailProps): JSX.Element {
  const {
    settings,
    update,
    reset,
    resetGroup,
    resetAll,
    applyVideoPreset,
    applyEqPreset,
    railSections,
    toggleSection,
  } = handle;

  const isOpen = (key: PlayerRailSectionKey) => railSections[key];
  const primaryVideo = tracksInfo?.video_tracks[0] ?? null;
  const backendBadge =
    telemetry.backend === "webgpu"
      ? `${t("player.pipeline.backend.gpu")} ${telemetry.intermediateFormat === "rgba16float" ? "16F" : "8U"}`
      : telemetry.backend === "dom-fallback"
        ? t("player.pipeline.backend.fallback")
        : t("player.pipeline.backend.passthrough");

  return (
    <aside className={`br-rail br-rail-right player-rail${closing ? " br-rail-closing" : ""}`}>
      <div className="br-rail-tabs">
        <span className="br-rail-title">{t("player.controlsTitle")}</span>
        <button
          type="button"
          className="player-rail-reset-all"
          onClick={() => {
            resetAll();
            onClearAbLoop();
            onAudioDelayChange(0);
            onSubtitleDelayChange(0);
            onResetGeometry();
          }}
        >
          {t("player.resetAll")}
        </button>
        <button
          type="button"
          className="br-rail-close"
          onClick={onClose}
          aria-label={t("common.close")}
          title={t("common.close")}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
            <path
              d="M4 4l8 8M12 4l-8 8"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>

      <div className="br-rail-body player-rail-body">
        {/* 分组 1：播放控制 */}
        <AccordionSection
          title={t("player.section.playback")}
          expanded={isOpen("playback")}
          onToggle={() => toggleSection("playback")}
          onReset={() => {
            resetGroup("playback");
            onClearAbLoop();
            onAudioDelayChange(0);
          }}
          resetLabel={t("player.resetGroup")}
        >
          <div className="br-opt">
            <div className="br-opt-head">
              <span>{t("player.playback.speed")}</span>
              <span className="br-opt-value">{settings.playbackRate.toFixed(2)}x</span>
            </div>
            <div className="br-choice">
              {PLAYER_SPEED_PRESETS.map((rate) => (
                <button
                  key={rate}
                  type="button"
                  className={`br-choice-item player-chip${Math.abs(settings.playbackRate - rate) < 0.01 ? " br-choice-item-active" : ""}`}
                  onClick={() => update("playbackRate", rate)}
                >
                  {rate}x
                </button>
              ))}
            </div>
          </div>
          <RangeRow
            label={t("player.playback.speed")}
            value={settings.playbackRate}
            min={PLAYER_RANGES.playbackRate.min}
            max={PLAYER_RANGES.playbackRate.max}
            step={PLAYER_RANGES.playbackRate.step}
            displayValue={`${settings.playbackRate.toFixed(2)}x`}
            onChange={(v) => update("playbackRate", v)}
            onReset={() => reset("playbackRate")}
            t={t}
          />

          <div className="br-opt">
            <div className="br-opt-head">
              <span>{t("player.playback.abLoop")}</span>
              <span className="mono player-ab-times">
                {abLoop.pointA !== null ? formatClock(abLoop.pointA * 1000) : "--:--"} /{" "}
                {abLoop.pointB !== null ? formatClock(abLoop.pointB * 1000) : "--:--"}
              </span>
            </div>
            <div className="br-choice">
              <button type="button" className="br-choice-item player-chip" onClick={onSetPointA}>
                {t("player.playback.setA")}
              </button>
              <button type="button" className="br-choice-item player-chip" onClick={onSetPointB}>
                {t("player.playback.setB")}
              </button>
              <button
                type="button"
                className={`br-choice-item player-chip${abLoop.enabled ? " br-choice-item-active" : ""}`}
                disabled={abLoop.pointA === null || abLoop.pointB === null}
                onClick={onToggleAbLoop}
              >
                {t("player.playback.abEnable")}
              </button>
              <button type="button" className="br-choice-item player-chip" onClick={onClearAbLoop}>
                {t("player.playback.clearAb")}
              </button>
            </div>
          </div>

          <RangeRow
            label={t("player.playback.audioDelay")}
            value={audioDelayMs}
            min={PLAYER_RANGES.audioDelayMs.min}
            max={PLAYER_RANGES.audioDelayMs.max}
            step={PLAYER_RANGES.audioDelayMs.step}
            displayValue={`${audioDelayMs > 0 ? "+" : ""}${audioDelayMs}ms`}
            onChange={onAudioDelayChange}
            onReset={() => onAudioDelayChange(0)}
            t={t}
          />
          {audioDelayMs < 0 && (
            <div className="player-note dim">{t("player.playback.audioDelayNegHint")}</div>
          )}
        </AccordionSection>

        {/* 分组 2：视频增强（Anime4K / 通用增强 FSR 1.0 & Adaptive Sharpen） */}
        <AccordionSection
          title={t("player.section.enhance")}
          expanded={isOpen("enhance")}
          onToggle={() => toggleSection("enhance")}
          onReset={() => resetGroup("enhance")}
          resetLabel={t("player.resetGroup")}
        >
          <PlayerEnhanceSection
            handle={handle}
            activeEnhance={telemetry.activeEnhance}
            theme={theme}
            t={t}
          />
        </AccordionSection>

        {/* 分组 3：渲染与画质链路（首批） */}
        <AccordionSection
          title={t("player.section.pipeline")}
          expanded={isOpen("pipeline")}
          onToggle={() => toggleSection("pipeline")}
          onReset={() => resetGroup("pipeline")}
          resetLabel={t("player.resetGroup")}
        >
          <PlayerPipelineSection
            handle={handle}
            backendBadge={backendBadge}
            theme={theme}
            t={t}
          />
        </AccordionSection>

        {/* 分组 3：画面与视频增强 */}
        <AccordionSection
          title={t("player.section.video")}
          expanded={isOpen("video")}
          onToggle={() => toggleSection("video")}
          onReset={() => {
            resetGroup("video");
            onResetGeometry();
          }}
          resetLabel={t("player.resetGroup")}
        >
          <div className="br-opt">
            <div className="br-opt-head">
              <span>{t("player.video.aspectRatio")}</span>
            </div>
            <div className="br-choice">
              {PLAYER_ASPECT_RATIOS.map((ratio) => {
                const key = ratio === "16:9" ? "16x9" : ratio === "4:3" ? "4x3" : ratio;
                return (
                  <button
                    key={ratio}
                    type="button"
                    className={`br-choice-item player-chip${settings.aspectRatio === ratio ? " br-choice-item-active" : ""}`}
                    onClick={() => update("aspectRatio", ratio)}
                  >
                    {t(`player.aspect.${key}` as TranslationKey)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="br-opt">
            <div className="br-opt-head">
              <span>{t("player.video.rotation")}</span>
              <span className="br-opt-value">{rotation}°</span>
            </div>
            <div className="br-choice">
              {([0, 90, 180, 270] as PlayerRotation[]).map((deg) => (
                <button
                  key={deg}
                  type="button"
                  className={`br-choice-item player-chip${rotation === deg ? " br-choice-item-active" : ""}`}
                  onClick={() => onRotationChange(deg)}
                >
                  {deg}°
                </button>
              ))}
            </div>
          </div>

          <div className="br-opt">
            <div className="br-opt-head">
              <span>{t("player.video.flip")}</span>
            </div>
            <div className="br-choice">
              <button
                type="button"
                className={`br-choice-item player-chip${flipH ? " br-choice-item-active" : ""}`}
                onClick={onToggleFlipH}
              >
                {t("player.video.flipH")}
              </button>
              <button
                type="button"
                className={`br-choice-item player-chip${flipV ? " br-choice-item-active" : ""}`}
                onClick={onToggleFlipV}
              >
                {t("player.video.flipV")}
              </button>
            </div>
          </div>

          <div className="br-opt-divider" />

          <div className="br-opt player-switch-row">
            <span>{t("player.enhance.enable")}</span>
            <SwitchToggle
              checked={settings.videoEnhanceEnabled}
              theme={theme}
              onChange={(v) => update("videoEnhanceEnabled", v)}
              label={t("player.enhance.enable")}
            />
          </div>

          <div className="br-opt">
            <div className="br-opt-head">
              <span>{t("player.enhance.preset")}</span>
            </div>
            <div className="br-choice">
              {PLAYER_ENHANCE_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={`br-choice-item player-chip${settings.videoEnhancePreset === preset ? " br-choice-item-active" : ""}`}
                  onClick={() => applyVideoPreset(preset)}
                >
                  {t(`player.enhance.preset.${preset}` as TranslationKey)}
                </button>
              ))}
            </div>
          </div>

          <RangeRow
            label={t("player.enhance.brightness")}
            value={settings.brightness}
            min={PLAYER_RANGES.brightness.min}
            max={PLAYER_RANGES.brightness.max}
            step={1}
            unit="%"
            onChange={(v) => update("brightness", v)}
            onReset={() => reset("brightness")}
            t={t}
          />
          <RangeRow
            label={t("player.enhance.contrast")}
            value={settings.contrast}
            min={PLAYER_RANGES.contrast.min}
            max={PLAYER_RANGES.contrast.max}
            step={1}
            unit="%"
            onChange={(v) => update("contrast", v)}
            onReset={() => reset("contrast")}
            t={t}
          />
          <RangeRow
            label={t("player.enhance.saturation")}
            value={settings.saturation}
            min={PLAYER_RANGES.saturation.min}
            max={PLAYER_RANGES.saturation.max}
            step={1}
            unit="%"
            onChange={(v) => update("saturation", v)}
            onReset={() => reset("saturation")}
            t={t}
          />
          <RangeRow
            label={t("player.enhance.hue")}
            value={settings.hue}
            min={PLAYER_RANGES.hue.min}
            max={PLAYER_RANGES.hue.max}
            step={1}
            unit="°"
            onChange={(v) => update("hue", v)}
            onReset={() => reset("hue")}
            t={t}
          />
          <RangeRow
            label={t("player.enhance.gamma")}
            value={settings.gamma}
            min={PLAYER_RANGES.gamma.min}
            max={PLAYER_RANGES.gamma.max}
            step={1}
            displayValue={(settings.gamma / 100).toFixed(2)}
            onChange={(v) => update("gamma", v)}
            onReset={() => reset("gamma")}
            t={t}
          />
          <RangeRow
            label={t("player.enhance.sharpen")}
            value={settings.sharpen}
            min={PLAYER_RANGES.sharpen.min}
            max={PLAYER_RANGES.sharpen.max}
            step={1}
            unit="%"
            onChange={(v) => update("sharpen", v)}
            onReset={() => reset("sharpen")}
            t={t}
          />
        </AccordionSection>

        {/* 分组 3：音频与均衡器 */}
        <AccordionSection
          title={t("player.section.audio")}
          expanded={isOpen("audio")}
          onToggle={() => toggleSection("audio")}
          onReset={() => resetGroup("audio")}
          resetLabel={t("player.resetGroup")}
        >
          <RangeRow
            label={t("player.audio.gain")}
            value={settings.volumeGain}
            min={PLAYER_RANGES.volumeGain.min}
            max={PLAYER_RANGES.volumeGain.max}
            step={1}
            unit="%"
            onChange={(v) => update("volumeGain", v)}
            onReset={() => reset("volumeGain")}
            t={t}
          />
          {settings.volumeGain > 100 && (
            <div className="player-note dim">{t("player.audio.limiterHint")}</div>
          )}

          <div className="br-opt player-switch-row">
            <span>{t("player.eq.enable")}</span>
            <SwitchToggle
              checked={settings.eqEnabled}
              theme={theme}
              onChange={(v) => update("eqEnabled", v)}
              label={t("player.eq.enable")}
            />
          </div>

          <div className="br-opt">
            <div className="br-opt-head">
              <span>{t("player.eq.preset")}</span>
            </div>
            <div className="br-choice">
              {PLAYER_EQ_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={`br-choice-item player-chip${settings.eqPreset === preset ? " br-choice-item-active" : ""}`}
                  onClick={() => applyEqPreset(preset)}
                >
                  {t(`player.eq.preset.${preset}` as TranslationKey)}
                </button>
              ))}
            </div>
          </div>

          <div className="player-eq-grid">
            {PLAYER_EQ_BANDS.map((band) => {
              const val = settings[band.key];
              return (
                <RangeRow
                  key={band.key}
                  label={band.label}
                  value={val}
                  min={PLAYER_RANGES.eqBand.min}
                  max={PLAYER_RANGES.eqBand.max}
                  step={PLAYER_RANGES.eqBand.step}
                  displayValue={`${val > 0 ? "+" : ""}${val}dB`}
                  onChange={(v) => update(band.key, v)}
                  onReset={() => reset(band.key)}
                  t={t}
                />
              );
            })}
          </div>
        </AccordionSection>

        {/* 分组 4：字幕设置 */}
        <AccordionSection
          title={t("player.section.subtitle")}
          expanded={isOpen("subtitle")}
          onToggle={() => toggleSection("subtitle")}
          onReset={() => {
            resetGroup("subtitle");
            onSubtitleDelayChange(0);
          }}
          resetLabel={t("player.resetGroup")}
        >
          <RangeRow
            label={t("player.subtitle.delay")}
            value={subtitleDelayMs}
            min={PLAYER_RANGES.subtitleDelayMs.min}
            max={PLAYER_RANGES.subtitleDelayMs.max}
            step={PLAYER_RANGES.subtitleDelayMs.step}
            displayValue={`${subtitleDelayMs > 0 ? "+" : ""}${subtitleDelayMs}ms`}
            onChange={onSubtitleDelayChange}
            onReset={() => onSubtitleDelayChange(0)}
            t={t}
          />
          <RangeRow
            label={t("player.subtitle.scale")}
            value={settings.subtitleScale}
            min={PLAYER_RANGES.subtitleScale.min}
            max={PLAYER_RANGES.subtitleScale.max}
            step={PLAYER_RANGES.subtitleScale.step}
            unit="%"
            onChange={(v) => update("subtitleScale", v)}
            onReset={() => reset("subtitleScale")}
            t={t}
          />
          {activeSubtitleKind === "ass" && (
            <div className="player-note dim">{t("player.subtitle.scaleNoteAss")}</div>
          )}
          {activeSubtitleKind === "pgs" && (
            <div className="player-note dim">{t("player.subtitle.scaleNotePgs")}</div>
          )}

          <RangeRow
            label={t("player.subtitle.offsetY")}
            value={settings.subtitleOffsetY}
            min={PLAYER_RANGES.subtitleOffsetY.min}
            max={PLAYER_RANGES.subtitleOffsetY.max}
            step={1}
            unit="%"
            onChange={(v) => update("subtitleOffsetY", v)}
            onReset={() => reset("subtitleOffsetY")}
            t={t}
          />
          <RangeRow
            label={t("player.subtitle.opacity")}
            value={settings.subtitleOpacity}
            min={PLAYER_RANGES.subtitleOpacity.min}
            max={PLAYER_RANGES.subtitleOpacity.max}
            step={1}
            unit="%"
            onChange={(v) => update("subtitleOpacity", v)}
            onReset={() => reset("subtitleOpacity")}
            t={t}
          />
          <RangeRow
            label={t("player.subtitle.bgOpacity")}
            value={settings.subtitleBgOpacity}
            min={PLAYER_RANGES.subtitleBgOpacity.min}
            max={PLAYER_RANGES.subtitleBgOpacity.max}
            step={1}
            unit="%"
            disabled={activeSubtitleKind === "ass" || activeSubtitleKind === "pgs"}
            onChange={(v) => update("subtitleBgOpacity", v)}
            onReset={() => reset("subtitleBgOpacity")}
            t={t}
          />
          {activeSubtitleKind === "ass" && (
            <div className="player-note dim">{t("player.subtitle.bgNoteAss")}</div>
          )}
          {activeSubtitleKind === "pgs" && (
            <div className="player-note dim">{t("player.subtitle.bgNotePgs")}</div>
          )}
        </AccordionSection>

        {/* 分组 5：媒体与性能信息 */}
        <AccordionSection
          title={t("player.section.stats")}
          expanded={isOpen("stats")}
          onToggle={() => toggleSection("stats")}
          onReset={() => resetGroup("stats")}
          resetLabel={t("player.resetGroup")}
        >
          <div className="player-stats-list mono">
            <div className="player-stats-row">
              <span className="dim">{t("player.stats.format")}</span>
              <span>{tracksInfo?.format_name ?? "—"}</span>
            </div>
            <div className="player-stats-row">
              <span className="dim">{t("player.stats.videoCodec")}</span>
              <span>
                {primaryVideo
                  ? `${formatCodecUpper(primaryVideo.codec)}${primaryVideo.bit_depth ? ` ${primaryVideo.bit_depth}-bit` : ""}`
                  : "—"}
              </span>
            </div>
            <div className="player-stats-row">
              <span className="dim">{t("player.stats.resolution")}</span>
              <span>
                {primaryVideo?.width && primaryVideo?.height
                  ? `${primaryVideo.width}×${primaryVideo.height}`
                  : stats.videoWidth > 0
                    ? `${stats.videoWidth}×${stats.videoHeight}`
                    : "—"}
              </span>
            </div>
            <div className="player-stats-row">
              <span className="dim">{t("player.stats.bitrate")}</span>
              <span>{formatBitrate(tracksInfo?.bit_rate)}</span>
            </div>
            <div className="player-stats-row">
              <span className="dim">{t("player.stats.audioCodec")}</span>
              <span>{activeAudioTrack ? formatCodecUpper(activeAudioTrack.codec) : "—"}</span>
            </div>
            <div className="player-stats-row">
              <span className="dim">{t("player.stats.decodeMode")}</span>
              <span>{decodeLabel}</span>
            </div>
            <div className="player-stats-row">
              <span className="dim">{t("player.stats.renderBackend")}</span>
              <span>{backendBadge}</span>
            </div>
            <div className="player-stats-row">
              <span className="dim">{t("player.stats.scaler")}</span>
              <span>{telemetry.activeScaler}</span>
            </div>
            {telemetry.activeEnhance !== "off" && (
              <div className="player-stats-row">
                <span className="dim">{t("player.stats.enhance")}</span>
                <span>{telemetry.activeEnhance}</span>
              </div>
            )}
            <div className="player-stats-row">
              <span className="dim">{t("player.stats.dither")}</span>
              <span>{telemetry.ditherActive}</span>
            </div>
            <div className="player-stats-row">
              <span className="dim">{t("player.stats.pacing")}</span>
              <span>
                {telemetry.nominalFps > 0
                  ? `${telemetry.nominalFps.toFixed(2)} → ${telemetry.displayHz || "—"}Hz · ${t(`player.pipeline.pacingState.${telemetry.pacingState}` as TranslationKey)}`
                  : t(`player.pipeline.pacingState.${telemetry.pacingState}` as TranslationKey)}
              </span>
            </div>
            <div className="player-stats-row">
              <span className="dim">{t("player.stats.jitter")}</span>
              <span>{`${telemetry.jitterMs.toFixed(1)} ms`}</span>
            </div>
            <div className="player-stats-row">
              <span className="dim">{t("player.stats.fps")}</span>
              <span>{stats.fps}</span>
            </div>
            <div className="player-stats-row">
              <span className="dim">{t("player.stats.dropped")}</span>
              <span>{stats.droppedFrames}</span>
            </div>
          </div>

          <div className="br-opt player-switch-row" style={{ marginTop: 8 }}>
            <span>{t("player.stats.showOsd")}</span>
            <SwitchToggle
              checked={settings.showPerformanceOsd}
              theme={theme}
              onChange={(v) => update("showPerformanceOsd", v)}
              label={t("player.stats.showOsd")}
            />
          </div>
        </AccordionSection>
      </div>
    </aside>
  );
}
