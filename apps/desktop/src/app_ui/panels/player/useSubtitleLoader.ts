/**
 * 字幕加载与后台增量升级 Hook：
 * - 外挂字幕直接返回全量内容
 * - 内封字幕首窗返回（`partial: true`）后自动非阻塞轮询升级为全片字幕
 * - PGS 分窗期间用户拖动超出已加载区间时支持按新时间点刷新窗口
 * - 切轨/切文件/卸载时自动取消过期请求与轮询定时器
 */

import { useCallback, useEffect, useRef, useState } from "react";

import * as api from "../../shared/api";
import { errorTextOf } from "../../shared/api/response";
import type { PlayerPgsCue, PlayerSubtitleTrack } from "../../shared/api/player";
import type { Translate } from "../../i18n";
import { pickExternalSubtitleFile } from "./playerActions";

const TEXT_POLL_INTERVAL_MS = 2000;
const TEXT_POLL_MAX_ATTEMPTS = 60;
const PGS_POLL_INTERVAL_MS = 3000;
const PGS_POLL_MAX_ATTEMPTS = 40;

export interface UseSubtitleLoaderParams {
  repoId: string | null;
  activeFileIdRef: { current: string | null };
  getCurrentSec: () => number;
  status: (msg: string, kind?: "ok" | "error") => void;
  t: Translate;
}

export interface SubtitleLoaderHandle {
  customSubtitles: PlayerSubtitleTrack[];
  activeSubtitleId: string | null;
  subKind: "text" | "ass" | "pgs" | null;
  subContent: string | null;
  subFontUrls: string[];
  pgsCues: PlayerPgsCue[];
  handleSelectSubtitle: (track: PlayerSubtitleTrack | null) => Promise<void>;
  handleImportSubtitle: () => Promise<void>;
  resetSubtitles: () => void;
  reloadPgsWindowAt: (targetSec: number) => void;
}

export function useSubtitleLoader({
  repoId,
  activeFileIdRef,
  getCurrentSec,
  status,
  t,
}: UseSubtitleLoaderParams): SubtitleLoaderHandle {
  const [customSubtitles, setCustomSubtitles] = useState<PlayerSubtitleTrack[]>([]);
  const [activeSubtitleId, setActiveSubtitleId] = useState<string | null>(null);
  const [subKind, setSubKind] = useState<"text" | "ass" | "pgs" | null>(null);
  const [subContent, setSubContent] = useState<string | null>(null);
  const [subFontUrls, setSubFontUrls] = useState<string[]>([]);
  const [pgsCues, setPgsCues] = useState<PlayerPgsCue[]>([]);

  const tokenRef = useRef(0);
  const pollTimerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeTrackRef = useRef<PlayerSubtitleTrack | null>(null);
  const isPartialRef = useRef(false);
  const subKindRef = useRef<"text" | "ass" | "pgs" | null>(null);
  const pgsCuesRef = useRef<PlayerPgsCue[]>([]);

  subKindRef.current = subKind;
  pgsCuesRef.current = pgsCues;

  const cancelPending = useCallback(() => {
    tokenRef.current += 1;
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  const resetSubtitles = useCallback(() => {
    cancelPending();
    activeTrackRef.current = null;
    isPartialRef.current = false;
    setCustomSubtitles([]);
    setActiveSubtitleId(null);
    setSubKind(null);
    setSubContent(null);
    setSubFontUrls([]);
    setPgsCues([]);
  }, [cancelPending]);

  useEffect(() => {
    return () => cancelPending();
  }, [cancelPending]);

  const scheduleTextUpgrade = useCallback((token: number, completeUrl: string) => {
    let attempts = 0;
    const tick = () => {
      if (tokenRef.current !== token || attempts >= TEXT_POLL_MAX_ATTEMPTS) {
        return;
      }
      attempts += 1;
      const controller = new AbortController();
      abortRef.current = controller;
      void fetch(completeUrl, { signal: controller.signal })
        .then(async (resp) => {
          if (tokenRef.current !== token) return;
          if (resp.ok) {
            const fullText = await resp.text();
            if (tokenRef.current !== token) return;
            if (fullText.trim().length > 0) {
              isPartialRef.current = false;
              setSubContent(fullText);
              return;
            }
          }
          pollTimerRef.current = window.setTimeout(tick, TEXT_POLL_INTERVAL_MS);
        })
        .catch(() => {
          if (tokenRef.current !== token) return;
          pollTimerRef.current = window.setTimeout(tick, TEXT_POLL_INTERVAL_MS);
        });
    };
    pollTimerRef.current = window.setTimeout(tick, TEXT_POLL_INTERVAL_MS);
  }, []);

  const schedulePgsUpgrade = useCallback(
    (token: number, track: PlayerSubtitleTrack, fileId: string, activeRepoId: string) => {
      let attempts = 0;
      const tick = () => {
        if (tokenRef.current !== token || attempts >= PGS_POLL_MAX_ATTEMPTS) {
          return;
        }
        attempts += 1;
        void api
          .playerLoadSubtitle({
            repoId: activeRepoId,
            fileId,
            source: track.source === "external" ? "external" : "embedded",
            subIndex: track.sub_index,
            kind: "pgs",
            externalPath: track.file_path,
            startSec: getCurrentSec(),
          })
          .then((res) => {
            if (tokenRef.current !== token) return;
            if (!res.partial) {
              isPartialRef.current = false;
              setPgsCues(res.pgs_cues);
              return;
            }
            pollTimerRef.current = window.setTimeout(tick, PGS_POLL_INTERVAL_MS);
          })
          .catch(() => {
            if (tokenRef.current !== token) return;
            pollTimerRef.current = window.setTimeout(tick, PGS_POLL_INTERVAL_MS);
          });
      };
      pollTimerRef.current = window.setTimeout(tick, PGS_POLL_INTERVAL_MS);
    },
    [getCurrentSec],
  );

  const loadTrackAt = useCallback(
    async (track: PlayerSubtitleTrack, startSec: number, showLoading: boolean) => {
      const fileId = activeFileIdRef.current;
      if (!repoId || !fileId) return;
      cancelPending();
      const token = tokenRef.current;
      activeTrackRef.current = track;
      setActiveSubtitleId(track.id);
      if (showLoading) {
        status(t("player.tracks.subtitleLoading"), "ok");
      }
      try {
        const res = await api.playerLoadSubtitle({
          repoId,
          fileId,
          source: track.source === "external" ? "external" : "embedded",
          subIndex: track.sub_index,
          kind: track.kind === "ass" || track.kind === "pgs" ? track.kind : "text",
          externalPath: track.file_path,
          startSec: Math.max(0, startSec),
        });
        if (tokenRef.current !== token) return;
        const nextKind: "text" | "ass" | "pgs" =
          res.kind === "ass" || res.kind === "pgs" ? res.kind : "text";
        setSubKind(nextKind);
        setSubContent(res.content);
        setSubFontUrls(res.font_urls);
        setPgsCues(res.pgs_cues);
        isPartialRef.current = res.partial;
        if (showLoading) {
          const name = track.title?.trim() || track.language || track.codec.toUpperCase();
          status(t("player.tracks.subtitleLoaded", { name }), "ok");
        }

        if (res.partial) {
          if ((nextKind === "text" || nextKind === "ass") && res.complete_url) {
            scheduleTextUpgrade(token, res.complete_url);
          } else if (nextKind === "pgs") {
            schedulePgsUpgrade(token, track, fileId, repoId);
          }
        }
      } catch (e) {
        if (tokenRef.current !== token) return;
        status(t("player.tracks.subtitleFailed", { err: errorTextOf(t, e) }), "error");
      }
    },
    [activeFileIdRef, cancelPending, repoId, schedulePgsUpgrade, scheduleTextUpgrade, status, t],
  );

  const handleSelectSubtitle = useCallback(
    async (track: PlayerSubtitleTrack | null) => {
      if (!track) {
        cancelPending();
        activeTrackRef.current = null;
        isPartialRef.current = false;
        setActiveSubtitleId(null);
        setSubKind(null);
        setSubContent(null);
        setSubFontUrls([]);
        setPgsCues([]);
        status(t("player.tracks.subtitleCleared"), "ok");
        return;
      }
      await loadTrackAt(track, getCurrentSec(), true);
    },
    [cancelPending, getCurrentSec, loadTrackAt, status, t],
  );

  const handleImportSubtitle = useCallback(async () => {
    const track = await pickExternalSubtitleFile();
    if (!track) return;
    setCustomSubtitles((prev) => [track, ...prev]);
    await handleSelectSubtitle(track);
  }, [handleSelectSubtitle]);

  const reloadPgsWindowAt = useCallback(
    (targetSec: number) => {
      if (subKindRef.current !== "pgs" || !isPartialRef.current) return;
      const track = activeTrackRef.current;
      if (!track || track.source !== "embedded") return;
      const cues = pgsCuesRef.current;
      const targetMs = targetSec * 1000;
      if (cues.length > 0) {
        const minMs = cues[0].start_ms;
        const maxMs = cues[cues.length - 1].end_ms;
        if (targetMs >= minMs && targetMs <= maxMs) {
          return;
        }
      }
      void loadTrackAt(track, targetSec, false);
    },
    [loadTrackAt],
  );

  return {
    customSubtitles,
    activeSubtitleId,
    subKind,
    subContent,
    subFontUrls,
    pgsCues,
    handleSelectSubtitle,
    handleImportSubtitle,
    resetSubtitles,
    reloadPgsWindowAt,
  };
}
