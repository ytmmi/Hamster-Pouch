/**
 * 音视频播放时长统计跟踪器：
 * 精准累计实际播放秒数（排除暂停），每 30 秒心跳落库并在暂停/结束/切歌/卸载时结算。
 * 跨午夜时自动按自然日拆分，保证日历统计归属准确。
 */

import { useCallback, useEffect, useRef } from "react";

import { statsRecordPlayback } from "../../shared/api";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** 格式化为带本地时区偏移的 ISO-8601 字符串，确保 substr(0, 10) 与 substr(11, 2) 为本地日期与小时。 */
export function toLocalIsoString(date: Date): string {
  const y = date.getFullYear();
  const m = pad2(date.getMonth() + 1);
  const d = pad2(date.getDate());
  const hh = pad2(date.getHours());
  const mm = pad2(date.getMinutes());
  const ss = pad2(date.getSeconds());
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const oh = pad2(Math.floor(abs / 60));
  const om = pad2(abs % 60);
  return `${y}-${m}-${d}T${hh}:${mm}:${ss}${sign}${oh}:${om}`;
}

function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function splitAndRecord(
  repoId: string,
  fileId: string,
  mediaType: "audio" | "video",
  startMs: number,
  endMs: number,
  completed: boolean,
): void {
  let cursor = startMs;
  while (cursor < endMs) {
    const startDate = new Date(cursor);
    const nextMidnight = new Date(
      startDate.getFullYear(),
      startDate.getMonth(),
      startDate.getDate() + 1,
      0,
      0,
      0,
      0,
    ).getTime();
    const sliceEnd = Math.min(endMs, nextMidnight);
    const secs = Math.round((sliceEnd - cursor) / 1000);
    const isLastSlice = sliceEnd >= endMs;
    if (secs >= 1) {
      void statsRecordPlayback({
        repoId,
        fileId,
        mediaType,
        startedAt: toLocalIsoString(new Date(cursor)),
        endedAt: toLocalIsoString(new Date(sliceEnd)),
        durationSeconds: secs,
        completed: completed && isLastSlice,
      }).catch(() => undefined);
    } else if (completed && isLastSlice && localDateKey(startDate) === localDateKey(new Date(endMs))) {
      // 极短完播（不足 1 秒）仍记 1 次完播事件（0 秒）
      void statsRecordPlayback({
        repoId,
        fileId,
        mediaType,
        startedAt: toLocalIsoString(new Date(cursor)),
        endedAt: toLocalIsoString(new Date(sliceEnd)),
        durationSeconds: 0,
        completed: true,
      }).catch(() => undefined);
    }
    cursor = sliceEnd;
  }
}

export interface PlaybackStatsTrackerOptions {
  repoId: string | null;
  fileId: string | null;
  mediaType: "audio" | "video";
  enabled?: boolean;
}

export function usePlaybackStatsTracker({
  repoId,
  fileId,
  mediaType,
  enabled = true,
}: PlaybackStatsTrackerOptions) {
  const activeStartMsRef = useRef<number | null>(null);
  const currentTargetRef = useRef({ repoId, fileId, mediaType, enabled });

  const flush = useCallback((completed: boolean, keepActive: boolean) => {
    const startMs = activeStartMsRef.current;
    const { repoId: rId, fileId: fId, mediaType: mt, enabled: en } = currentTargetRef.current;
    const nowMs = Date.now();
    activeStartMsRef.current = keepActive ? nowMs : null;

    if (startMs === null || !en || !rId || !fId) {
      return;
    }
    if (nowMs > startMs) {
      splitAndRecord(rId, fId, mt, startMs, nowMs, completed);
    }
  }, []);

  // 目标文件/仓库/开关变化时，先结算上一段
  useEffect(() => {
    const prev = currentTargetRef.current;
    if (
      prev.repoId !== repoId ||
      prev.fileId !== fileId ||
      prev.mediaType !== mediaType ||
      prev.enabled !== enabled
    ) {
      flush(false, false);
      currentTargetRef.current = { repoId, fileId, mediaType, enabled };
    }
  }, [repoId, fileId, mediaType, enabled, flush]);

  // 30 秒心跳：防止长时间播放时意外关闭丢失数据
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (activeStartMsRef.current !== null) {
        flush(false, true);
      }
    }, 30_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [flush]);

  // 卸载或页面关闭时结算
  useEffect(() => {
    const handleUnload = () => flush(false, false);
    window.addEventListener("beforeunload", handleUnload);
    return () => {
      window.removeEventListener("beforeunload", handleUnload);
      flush(false, false);
    };
  }, [flush]);

  const onPlay = useCallback(() => {
    if (activeStartMsRef.current === null) {
      activeStartMsRef.current = Date.now();
    }
  }, []);

  const onPause = useCallback(() => {
    flush(false, false);
  }, [flush]);

  const onEnded = useCallback(() => {
    flush(true, false);
  }, [flush]);

  return { onPlay, onPause, onEnded };
}
