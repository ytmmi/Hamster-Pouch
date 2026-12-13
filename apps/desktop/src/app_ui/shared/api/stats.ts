/** 数据统计命令封装（`stats.*`）。 */

import { invokeApi } from "./call";
import type {
  StatsCalendarArgs,
  StatsCalendarResult,
  StatsDayDetailResult,
  StatsHeatmapArgs,
  StatsOverviewResult,
  StatsRankingArgs,
  StatsRankingResult,
  StatsRecordPlaybackArgs,
  StatsRecordPlaybackResult,
  StatsTimeseriesArgs,
  StatsTimeseriesResult,
  StatsWeekdayHourCell,
} from "../types";

export function statsOverview(repoId: string): Promise<StatsOverviewResult> {
  return invokeApi<StatsOverviewResult>("stats_overview", { repoId });
}

export function statsTimeseries(args: StatsTimeseriesArgs): Promise<StatsTimeseriesResult> {
  return invokeApi<StatsTimeseriesResult>("stats_timeseries", {
    repoId: args.repoId,
    category: args.category,
    granularity: args.granularity,
    startDate: args.startDate,
    endDate: args.endDate,
    mediaTypes: args.mediaTypes,
  });
}

export function statsCalendar(args: StatsCalendarArgs): Promise<StatsCalendarResult> {
  return invokeApi<StatsCalendarResult>("stats_calendar", {
    repoId: args.repoId,
    category: args.category,
    startDate: args.startDate,
    endDate: args.endDate,
  });
}

export function statsHeatmap(args: StatsHeatmapArgs): Promise<StatsWeekdayHourCell[]> {
  return invokeApi<StatsWeekdayHourCell[]>("stats_heatmap", {
    repoId: args.repoId,
    category: args.category,
    startDate: args.startDate,
    endDate: args.endDate,
  });
}

export function statsDayDetail(repoId: string, date: string): Promise<StatsDayDetailResult> {
  return invokeApi<StatsDayDetailResult>("stats_day_detail", { repoId, date });
}

export function statsRanking(args: StatsRankingArgs): Promise<StatsRankingResult> {
  return invokeApi<StatsRankingResult>("stats_ranking", {
    repoId: args.repoId,
    kind: args.kind,
    startDate: args.startDate,
    endDate: args.endDate,
    limit: args.limit,
  });
}

export function statsRecordPlayback(
  args: StatsRecordPlaybackArgs,
): Promise<StatsRecordPlaybackResult> {
  return invokeApi<StatsRecordPlaybackResult>("stats_record_playback", {
    repoId: args.repoId,
    fileId: args.fileId,
    mediaType: args.mediaType,
    startedAt: args.startedAt,
    endedAt: args.endedAt,
    durationSeconds: args.durationSeconds,
    completed: args.completed,
  });
}
