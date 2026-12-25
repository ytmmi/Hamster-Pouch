/**
 * 作品档案与阅读会话命令封装（`work.*`）。
 */

import { invokeApi } from "./call";
import type { ReadingSessionItem, RelatedWorkItem, WorkProfileView, WorkReadingStats } from "../types";

export function workProfile(repoId: string, fileId: string): Promise<WorkProfileView> {
  return invokeApi<WorkProfileView>("work_profile", { repoId, fileId });
}

export function workUpdateProfile(
  repoId: string,
  fileId: string,
  patch: { displayTitle?: string | null; description?: string | null },
): Promise<WorkProfileView> {
  return invokeApi<WorkProfileView>("work_update_profile", {
    repoId,
    fileId,
    displayTitle: patch.displayTitle ?? null,
    description: patch.description ?? null,
  });
}

export function workRecordReading(args: {
  repoId: string;
  fileId: string;
  kind: "manga" | "book";
  chapterKey?: string | null;
  pageIndex: number;
  pageCount?: number | null;
  progress: number;
  durationSec: number;
}): Promise<ReadingSessionItem> {
  return invokeApi<ReadingSessionItem>("work_record_reading", {
    repoId: args.repoId,
    fileId: args.fileId,
    kind: args.kind,
    chapterKey: args.chapterKey ?? null,
    pageIndex: args.pageIndex,
    pageCount: args.pageCount ?? null,
    progress: args.progress,
    durationSec: args.durationSec,
  });
}

export function workReadingSessions(
  repoId: string,
  fileId: string,
  limit = 20,
): Promise<ReadingSessionItem[]> {
  return invokeApi<ReadingSessionItem[]>("work_reading_sessions", {
    repoId,
    fileId,
    limit,
  });
}

export function workReadingStatsBatch(
  repoId: string,
  fileIds: string[],
): Promise<Record<string, WorkReadingStats>> {
  return invokeApi<Record<string, WorkReadingStats>>("work_reading_stats_batch", {
    repoId,
    fileIds,
  });
}

export function workRelated(
  repoId: string,
  fileId: string,
  kind: "manga" | "book",
  limit = 10,
): Promise<RelatedWorkItem[]> {
  return invokeApi<RelatedWorkItem[]>("work_related", {
    repoId,
    fileId,
    kind,
    limit,
  });
}

export function workReveal(repoId: string, fileId: string): Promise<void> {
  return invokeApi<void>("work_reveal", { repoId, fileId });
}
