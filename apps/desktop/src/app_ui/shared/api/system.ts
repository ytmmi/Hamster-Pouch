/**
 * 系统存储与运行时媒体工具命令封装（`cache.*` / `media.ffmpeg*`）。
 */

import { invokeApi } from "./call";
import type {
  CacheCleanResponseDto,
  CacheStatsResponseDto,
  FfmpegStatusDto,
  FfmpegTestResponseDto,
} from "@hamster-pouch/shared-types";

export function cacheStats(): Promise<CacheStatsResponseDto> {
  return invokeApi<CacheStatsResponseDto>("cache_stats");
}

export function cacheClean(partition: string): Promise<CacheCleanResponseDto> {
  return invokeApi<CacheCleanResponseDto>("cache_clean", { partition });
}

export function mediaFfmpegStatus(): Promise<FfmpegStatusDto> {
  return invokeApi<FfmpegStatusDto>("media_ffmpeg_status");
}

export function mediaFfmpegTest(params: {
  ffmpegPath?: string;
  ffprobePath?: string;
}): Promise<FfmpegTestResponseDto> {
  return invokeApi<FfmpegTestResponseDto>("media_ffmpeg_test", {
    ffmpegPath: params.ffmpegPath,
    ffprobePath: params.ffprobePath,
  });
}
