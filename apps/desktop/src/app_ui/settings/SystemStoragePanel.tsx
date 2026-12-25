/**
 * 「全部设置 → 系统与存储」面板。
 *
 * 涵盖两部分：
 * 1. 运行时缓存治理（`manga-pages` / `thumbnails` / `player_cache` / `debug_log`）：
 *    实时占用统计、配额/TTL 设置与一键清理；
 * 2. FFmpeg / FFprobe 动态路径配置：展示当前生效路径、来源与版本，支持浏览选择、
 *    测试连通性与一键恢复自动解析。
 */

import { useCallback, useEffect, useState, type JSX } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { SETTING_KEYS } from "@hamster-pouch/config";
import type {
  CacheStatsResponseDto,
  FfmpegStatusDto,
} from "@hamster-pouch/shared-types";

import * as api from "../shared/api";
import { errorTextOf } from "../shared/api/response";
import { useApp } from "../core/AppContext";
import type { Translate, TranslationKey } from "../i18n";

export interface SystemStoragePanelProps {
  t: Translate;
  values: Record<string, string>;
  onReloadSettings: () => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function numVal(values: Record<string, string>, key: string, fallback: number): number {
  const raw = values[key];
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function SystemStoragePanel({
  t,
  values,
  onReloadSettings,
}: SystemStoragePanelProps): JSX.Element {
  const app = useApp();
  const [cacheStats, setCacheStats] = useState<CacheStatsResponseDto | null>(null);
  const [cleaning, setCleaning] = useState<string | null>(null);
  const [ffmpegStatus, setFfmpegStatus] = useState<FfmpegStatusDto | null>(null);
  const [ffmpegInput, setFfmpegInput] = useState(values[SETTING_KEYS.ffmpegPath] ?? "");
  const [ffprobeInput, setFfprobeInput] = useState(values[SETTING_KEYS.ffprobePath] ?? "");
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setFfmpegInput(values[SETTING_KEYS.ffmpegPath] ?? "");
  }, [values]);

  useEffect(() => {
    setFfprobeInput(values[SETTING_KEYS.ffprobePath] ?? "");
  }, [values]);

  const refreshStats = useCallback(async () => {
    try {
      const stats = await api.cacheStats();
      setCacheStats(stats);
    } catch (e) {
      app.status(t("settings.system.statsFailed", { err: errorTextOf(t, e) }), "error");
    }
  }, [app, t]);

  const refreshFfmpeg = useCallback(async () => {
    try {
      const status = await api.mediaFfmpegStatus();
      setFfmpegStatus(status);
    } catch (e) {
      app.status(t("settings.system.ffmpegStatusFailed", { err: errorTextOf(t, e) }), "error");
    }
  }, [app, t]);

  useEffect(() => {
    void refreshStats();
    void refreshFfmpeg();
  }, [refreshStats, refreshFfmpeg]);

  const saveNumber = useCallback(
    async (key: string, next: number, min: number, max: number) => {
      const clamped = Math.min(max, Math.max(min, Math.round(next)));
      try {
        await api.settingSet({ key, value: clamped });
        await onReloadSettings();
        await refreshStats();
      } catch (e) {
        app.status(t("settings.loadFailed", { err: errorTextOf(t, e) }), "error");
      }
    },
    [app, onReloadSettings, refreshStats, t],
  );

  const handleClean = useCallback(
    async (partition: string) => {
      setCleaning(partition);
      try {
        const res = await api.cacheClean(partition);
        app.status(
          t("settings.system.cleaned", {
            count: String(res.deleted_files),
            size: formatBytes(res.freed_bytes),
          }),
          "ok",
        );
        await refreshStats();
      } catch (e) {
        app.status(t("settings.system.cleanFailed", { err: errorTextOf(t, e) }), "error");
      } finally {
        setCleaning(null);
      }
    },
    [app, refreshStats, t],
  );

  const saveFfmpegPath = useCallback(
    async (key: string, value: string) => {
      try {
        if (value.trim() === "") {
          await api.settingReset({ key });
        } else {
          await api.settingSet({ key, value: value.trim() });
        }
        await onReloadSettings();
        await refreshFfmpeg();
      } catch (e) {
        app.status(t("settings.loadFailed", { err: errorTextOf(t, e) }), "error");
      }
    },
    [app, onReloadSettings, refreshFfmpeg, t],
  );

  const browseBin = useCallback(
    async (key: string, setLocal: (v: string) => void) => {
      try {
        const picked = await open({ directory: false, multiple: false });
        if (typeof picked === "string" && picked.trim() !== "") {
          setLocal(picked);
          await saveFfmpegPath(key, picked);
        }
      } catch {
        /* 取消选择忽略 */
      }
    },
    [saveFfmpegPath],
  );

  const handleTest = useCallback(async () => {
    setTesting(true);
    setTestMsg(null);
    try {
      const res = await api.mediaFfmpegTest({
        ffmpegPath: ffmpegInput.trim() || undefined,
        ffprobePath: ffprobeInput.trim() || undefined,
      });
      if (res.ok) {
        setTestMsg({
          ok: true,
          text: res.ffmpeg_version ?? t("settings.system.testOk"),
        });
      } else {
        setTestMsg({
          ok: false,
          text: res.error ?? t("settings.system.testFailed"),
        });
      }
    } catch (e) {
      setTestMsg({ ok: false, text: errorTextOf(t, e) });
    } finally {
      setTesting(false);
    }
  }, [ffmpegInput, ffprobeInput, t]);

  const handleResetFfmpeg = useCallback(async () => {
    setFfmpegInput("");
    setFfprobeInput("");
    setTestMsg(null);
    await api.settingReset({ key: SETTING_KEYS.ffmpegPath });
    await api.settingReset({ key: SETTING_KEYS.ffprobePath });
    await onReloadSettings();
    await refreshFfmpeg();
  }, [onReloadSettings, refreshFfmpeg]);

  const partitionTitle = (id: string): string => {
    switch (id) {
      case "manga_pages":
        return t("settings.system.partition.manga");
      case "thumbnails":
        return t("settings.system.partition.thumbnails");
      case "player_cache":
        return t("settings.system.partition.player");
      case "debug_log":
        return t("settings.system.partition.log");
      default:
        return id;
    }
  };

  const sourceLabel = (source: string): string => {
    const key = `settings.system.ffmpegSource.${source}` as TranslationKey;
    return t(key);
  };

  return (
    <>
      <section className="settings-section">
        <div className="section-title">{t("settings.section.systemCache")}</div>
        <hr className="settings-divider" />
        <div className="settings-row">
          <div className="settings-row-label">
            <label>{t("settings.system.totalUsage")}</label>
          </div>
          <div className="settings-row-control">
            <span className="dim">{formatBytes(cacheStats?.total_bytes ?? 0)}</span>
            <button
              type="button"
              className="settings-reset"
              disabled={cleaning !== null}
              onClick={() => void handleClean("all")}
            >
              {t("settings.system.cleanAll")}
            </button>
          </div>
        </div>
        {(cacheStats?.partitions ?? []).map((part) => (
          <div key={part.id} className="settings-row">
            <div className="settings-row-label">
              <label>{partitionTitle(part.id)}</label>
            </div>
            <div className="settings-row-control">
              <span className="dim">
                {formatBytes(part.total_bytes)} / {formatBytes(part.max_bytes)} ({part.file_count})
              </span>
              <button
                type="button"
                className="settings-reset"
                disabled={cleaning !== null}
                onClick={() => void handleClean(part.id)}
              >
                {t("settings.system.clean")}
              </button>
            </div>
          </div>
        ))}
        <div className="settings-row">
          <div className="settings-row-label">
            <label>{t("settings.system.cacheMangaMaxMB")}</label>
          </div>
          <div className="settings-row-control">
            <input
              type="number"
              min={64}
              max={32768}
              step={64}
              value={numVal(values, SETTING_KEYS.cacheMangaMaxMB, 512)}
              onChange={(e) =>
                void saveNumber(SETTING_KEYS.cacheMangaMaxMB, Number(e.target.value), 64, 32768)
              }
            />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-label">
            <label>{t("settings.system.cacheMangaTtlDays")}</label>
          </div>
          <div className="settings-row-control">
            <input
              type="number"
              min={1}
              max={365}
              value={numVal(values, SETTING_KEYS.cacheMangaTtlDays, 7)}
              onChange={(e) =>
                void saveNumber(SETTING_KEYS.cacheMangaTtlDays, Number(e.target.value), 1, 365)
              }
            />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-label">
            <label>{t("settings.system.cacheThumbMaxMB")}</label>
          </div>
          <div className="settings-row-control">
            <input
              type="number"
              min={128}
              max={65536}
              step={128}
              value={numVal(values, SETTING_KEYS.cacheThumbMaxMB, 1024)}
              onChange={(e) =>
                void saveNumber(SETTING_KEYS.cacheThumbMaxMB, Number(e.target.value), 128, 65536)
              }
            />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-label">
            <label>{t("settings.system.cacheThumbTtlDays")}</label>
          </div>
          <div className="settings-row-control">
            <input
              type="number"
              min={1}
              max={365}
              value={numVal(values, SETTING_KEYS.cacheThumbTtlDays, 30)}
              onChange={(e) =>
                void saveNumber(SETTING_KEYS.cacheThumbTtlDays, Number(e.target.value), 1, 365)
              }
            />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-label">
            <label>{t("settings.system.cachePlayerMaxMB")}</label>
          </div>
          <div className="settings-row-control">
            <input
              type="number"
              min={64}
              max={16384}
              step={64}
              value={numVal(values, SETTING_KEYS.cachePlayerMaxMB, 256)}
              onChange={(e) =>
                void saveNumber(SETTING_KEYS.cachePlayerMaxMB, Number(e.target.value), 64, 16384)
              }
            />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-label">
            <label>{t("settings.system.cachePlayerTtlDays")}</label>
          </div>
          <div className="settings-row-control">
            <input
              type="number"
              min={1}
              max={365}
              value={numVal(values, SETTING_KEYS.cachePlayerTtlDays, 7)}
              onChange={(e) =>
                void saveNumber(SETTING_KEYS.cachePlayerTtlDays, Number(e.target.value), 1, 365)
              }
            />
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-label">
            <label>{t("settings.system.cacheLogMaxMB")}</label>
          </div>
          <div className="settings-row-control">
            <input
              type="number"
              min={1}
              max={100}
              value={numVal(values, SETTING_KEYS.cacheLogMaxMB, 5)}
              onChange={(e) =>
                void saveNumber(SETTING_KEYS.cacheLogMaxMB, Number(e.target.value), 1, 100)
              }
            />
          </div>
        </div>
      </section>

      <section className="settings-section">
        <div className="section-title">{t("settings.section.systemFfmpeg")}</div>
        <hr className="settings-divider" />
        <div className="settings-row">
          <div className="settings-row-label">
            <label>{t("settings.system.ffmpegActive")}</label>
          </div>
          <div className="settings-row-control">
            <span className="dim">
              {ffmpegStatus
                ? `${sourceLabel(ffmpegStatus.ffmpeg_source)} · ${ffmpegStatus.ffmpeg_path ?? t("settings.system.notFound")}`
                : "…"}
            </span>
          </div>
        </div>
        {ffmpegStatus?.ffmpeg_version && (
          <div className="settings-row">
            <div className="settings-row-label">
              <label>{t("settings.system.ffmpegVersion")}</label>
            </div>
            <div className="settings-row-control">
              <span className="dim">{ffmpegStatus.ffmpeg_version}</span>
            </div>
          </div>
        )}
        <div className="settings-row">
          <div className="settings-row-label">
            <label>{t("settings.system.ffmpegPath")}</label>
          </div>
          <div className="settings-row-control">
            <input
              type="text"
              value={ffmpegInput}
              placeholder={t("settings.system.pathAutoPlaceholder")}
              onChange={(e) => setFfmpegInput(e.target.value)}
              onBlur={() => void saveFfmpegPath(SETTING_KEYS.ffmpegPath, ffmpegInput)}
            />
            <button
              type="button"
              className="settings-reset"
              onClick={() => void browseBin(SETTING_KEYS.ffmpegPath, setFfmpegInput)}
            >
              {t("settings.system.browse")}
            </button>
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-label">
            <label>{t("settings.system.ffprobePath")}</label>
          </div>
          <div className="settings-row-control">
            <input
              type="text"
              value={ffprobeInput}
              placeholder={t("settings.system.pathAutoPlaceholder")}
              onChange={(e) => setFfprobeInput(e.target.value)}
              onBlur={() => void saveFfmpegPath(SETTING_KEYS.ffprobePath, ffprobeInput)}
            />
            <button
              type="button"
              className="settings-reset"
              onClick={() => void browseBin(SETTING_KEYS.ffprobePath, setFfprobeInput)}
            >
              {t("settings.system.browse")}
            </button>
          </div>
        </div>
        <div className="settings-row">
          <div className="settings-row-label">
            <label>{t("settings.system.ffmpegActions")}</label>
          </div>
          <div className="settings-row-control">
            <button
              type="button"
              className="settings-reset"
              onClick={() => void handleResetFfmpeg()}
            >
              {t("settings.system.resetAuto")}
            </button>
            <button
              type="button"
              className="settings-reset"
              disabled={testing}
              onClick={() => void handleTest()}
            >
              {t("settings.system.test")}
            </button>
          </div>
        </div>
        {testMsg && (
          <div className="settings-row">
            <div className="settings-row-label" />
            <div className="settings-row-control">
              <span className="dim">{testMsg.text}</span>
            </div>
          </div>
        )}
      </section>
    </>
  );
}
