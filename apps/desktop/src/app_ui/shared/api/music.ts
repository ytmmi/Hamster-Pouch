/**
 * 音乐预览与收藏命令封装（`music.*`）。
 */

import { invokeApi } from "./call";
import type {
  MusicCoverResult,
  MusicFavoriteResult,
  MusicTrackMetaItem,
} from "@hamster-pouch/shared-types";

export type {
  MusicCoverResult,
  MusicFavoriteResult,
  MusicTrackMetaItem,
} from "@hamster-pouch/shared-types";

/** 列出当前仓库全部已收藏的文件 ID。 */
export function musicFavorites(args: { repoId: string }): Promise<string[]> {
  return invokeApi<string[]>("music_favorites", {
    repoId: args.repoId,
  });
}

/** 设置单个文件的收藏状态。 */
export function musicSetFavorite(args: {
  repoId: string;
  fileId: string;
  favorited: boolean;
}): Promise<MusicFavoriteResult> {
  return invokeApi<MusicFavoriteResult>("music_set_favorite", {
    repoId: args.repoId,
    fileId: args.fileId,
    favorited: args.favorited,
  });
}

/** 批量设置或取消收藏，返回实际发生变更的行数。 */
export function musicSetFavoritesBatch(args: {
  repoId: string;
  fileIds: string[];
  favorited: boolean;
}): Promise<number> {
  return invokeApi<number>("music_set_favorites_batch", {
    repoId: args.repoId,
    fileIds: args.fileIds,
    favorited: args.favorited,
  });
}

/** 零子进程批量读取音频元数据、收藏态与已缓存/覆盖封面。 */
export function musicMetaBatch(args: {
  repoId: string;
  fileIds: string[];
}): Promise<MusicTrackMetaItem[]> {
  return invokeApi<MusicTrackMetaItem[]>("music_meta_batch", {
    repoId: args.repoId,
    fileIds: args.fileIds,
  });
}

/** 按需解析单首音频的封面（覆盖 → 内嵌缓存/提取 → 同目录同名图）。 */
export function musicCover(args: {
  repoId: string;
  fileId: string;
}): Promise<MusicCoverResult> {
  return invokeApi<MusicCoverResult>("music_cover", {
    repoId: args.repoId,
    fileId: args.fileId,
  });
}

/** 为音频设置自定义封面（`color` = `#rrggbb`，`image` = 本地图片路径）。 */
export function musicSetCover(args: {
  repoId: string;
  fileId: string;
  kind: "color" | "image";
  value: string;
}): Promise<MusicCoverResult> {
  return invokeApi<MusicCoverResult>("music_set_cover", {
    repoId: args.repoId,
    fileId: args.fileId,
    kind: args.kind,
    value: args.value,
  });
}

/** 清除音频自定义封面覆盖，返回回退后的默认封面。 */
export function musicClearCover(args: {
  repoId: string;
  fileId: string;
}): Promise<MusicCoverResult> {
  return invokeApi<MusicCoverResult>("music_clear_cover", {
    repoId: args.repoId,
    fileId: args.fileId,
  });
}
