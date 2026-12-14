/**
 * 程序档案的启动与备用项控制区：主启动按钮、主 exe 内联切换、备用启动项增删。
 */

import type { JSX } from "react";

import { useApp } from "../../core/AppContext";
import type { ProgramLaunchItem } from "../../shared/types";

export interface ProgramLaunchSectionProps {
  running: boolean;
  busy: boolean;
  mainExe: string | null;
  launches: readonly ProgramLaunchItem[];
  exeCandidates: readonly ProgramLaunchItem[];
  launchCandidates: readonly ProgramLaunchItem[] | null;
  onLaunch: (index?: number) => Promise<void>;
  onSetMainExe: (path: string) => Promise<void>;
  onRemoveAltLaunch: (path: string) => Promise<void>;
  onOpenAltMenu: (x: number, y: number) => void;
}

export function ProgramLaunchSection({
  running,
  busy,
  mainExe,
  launches,
  exeCandidates,
  launchCandidates,
  onLaunch,
  onSetMainExe,
  onRemoveAltLaunch,
  onOpenAltMenu,
}: ProgramLaunchSectionProps): JSX.Element {
  const { t } = useApp();
  const altLaunches = launches.slice(1);
  const hasMoreAlts = exeCandidates.some(
    (item) =>
      item.path !== mainExe && !altLaunches.some((alt) => alt.path === item.path),
  );

  return (
    <div className="pf-launch-group">
      <div className="pf-launch-row">
        <button
          type="button"
          className={`pf-launch${running ? " running" : ""}`}
          onClick={() => void onLaunch(0)}
          disabled={busy}
        >
          {running && <span className="pf-launch-dot" aria-hidden="true" />}
          {running ? t("program.profile.running") : t("program.profile.launch")}
        </button>

        <label className="pf-exe-picker" title={t("program.profile.exeHint")}>
          <span className="pf-exe-label">{t("program.profile.exe")}</span>
          <select
            className="pf-select"
            value={mainExe ?? ""}
            disabled={busy}
            onChange={(e) => void onSetMainExe(e.currentTarget.value)}
          >
            <option value="">{t("program.profile.noExeSet")}</option>
            {exeCandidates.map((item) => (
              <option key={item.path} value={item.path}>
                {item.path}
              </option>
            ))}
          </select>
        </label>

        {hasMoreAlts && (
          <button
            type="button"
            className="pf-btn"
            disabled={busy}
            title={t("program.profile.addAltHint")}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              onOpenAltMenu(rect.left, rect.bottom + 4);
            }}
          >
            + {t("program.profile.addAlt")}
          </button>
        )}
      </div>

      {launchCandidates !== null && launchCandidates.length > 0 && (
        <div className="pf-launch-alt">
          {launchCandidates.map((item, index) => (
            <button
              key={item.path}
              type="button"
              className="pf-btn"
              onClick={() => void onLaunch(index)}
              disabled={busy}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}

      {altLaunches.length > 0 && (
        <div className="pf-launch-alt">
          {altLaunches.map((item) => (
            <span key={item.path} className="pf-alt-chip">
              <button
                type="button"
                className="pf-alt-run"
                onClick={() => void onLaunch(launches.indexOf(item))}
                disabled={busy}
                title={item.path}
              >
                {item.label}
              </button>
              <button
                type="button"
                className="pf-alt-x"
                onClick={() => void onRemoveAltLaunch(item.path)}
                disabled={busy}
                title={t("program.profile.removeAlt")}
                aria-label={t("program.profile.removeAlt")}
              >
                ×
              </button>
            </span>
          ))}
        </div>
      )}

      {launches.length === 0 && launchCandidates === null && (
        <div className="pf-launch-hint">{t("program.profile.noExe")}</div>
      )}
    </div>
  );
}
