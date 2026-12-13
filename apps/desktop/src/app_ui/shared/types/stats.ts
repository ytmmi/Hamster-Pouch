/** `stats.*` 域前后端共享类型。 */

export type {
  StatsBucketBreakdown,
  StatsCalendarDay,
  StatsCalendarResult,
  StatsDayDetailResult,
  StatsDayImportedFile,
  StatsDayPlaySession,
  StatsDayProgramRun,
  StatsMediaTypeItem,
  StatsOverviewResult,
  StatsRankingItem,
  StatsRankingResult,
  StatsRecentActivity,
  StatsRecordPlaybackResult,
  StatsTimeseriesPoint,
  StatsTimeseriesResult,
  StatsWeekdayHourCell,
} from "@hamster-pouch/shared-types";

export type StatsCategory = "import" | "audio" | "video" | "program" | "annotation";
export type StatsGranularity = "day" | "week" | "month";
export type StatsCalendarCategory = "all" | StatsCategory;
export type StatsRankingKind =
  | "audio"
  | "video"
  | "program"
  | "mediaType"
  | "source"
  | "tag"
  | "rating"
  | "mark";

export interface StatsTimeseriesArgs {
  repoId: string;
  category: StatsCategory;
  granularity: StatsGranularity;
  startDate?: string;
  endDate?: string;
  mediaTypes?: string[];
}

export interface StatsCalendarArgs {
  repoId: string;
  category: StatsCalendarCategory;
  startDate?: string;
  endDate?: string;
}

export interface StatsHeatmapArgs {
  repoId: string;
  category: "import" | "audio" | "video" | "program";
  startDate?: string;
  endDate?: string;
}

export interface StatsRankingArgs {
  repoId: string;
  kind: StatsRankingKind;
  startDate?: string;
  endDate?: string;
  limit?: number;
}

export interface StatsRecordPlaybackArgs {
  repoId: string;
  fileId: string;
  mediaType: "audio" | "video";
  startedAt: string;
  endedAt: string;
  durationSeconds: number;
  completed: boolean;
}
