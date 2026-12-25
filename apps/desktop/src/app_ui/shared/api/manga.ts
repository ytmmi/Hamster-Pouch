/**
 * 漫画命令封装（`manga.*`）：列表、元信息、页列表、单页图像与封面。
 */

import { invokeApi } from "./call";
import type { MangaMetaView, MangaPageImageView, MangaPageListView } from "../types";

export interface MangaListItem {
  id: string;
  source_id: string;
  relative_path: string;
  media_type: string;
  display_name: string;
  marks: string[];
  size: number;
  mtime: string;
}

export function mangaList(
  repoId: string,
  sourceId?: string | null,
  dirPrefix?: string | null,
): Promise<MangaListItem[]> {
  return invokeApi<MangaListItem[]>("manga_list", {
    repoId,
    sourceId: sourceId ?? null,
    dirPrefix: dirPrefix ?? null,
  });
}

export function mangaMeta(repoId: string, fileId: string): Promise<MangaMetaView> {
  return invokeApi<MangaMetaView>("manga_meta", { repoId, fileId });
}

export function mangaPages(
  repoId: string,
  fileId: string,
  chapterKey?: string | null,
): Promise<MangaPageListView> {
  return invokeApi<MangaPageListView>("manga_pages", {
    repoId,
    fileId,
    chapterKey: chapterKey ?? null,
  });
}

export function mangaPageImage(
  repoId: string,
  fileId: string,
  pageKey: string,
  chapterKey?: string | null,
  maxSidePx?: number,
): Promise<MangaPageImageView> {
  return invokeApi<MangaPageImageView>("manga_page_image", {
    repoId,
    fileId,
    chapterKey: chapterKey ?? null,
    pageKey,
    maxSidePx: maxSidePx ?? null,
  });
}

export function mangaCover(repoId: string, fileId: string): Promise<MangaPageImageView | null> {
  return invokeApi<MangaPageImageView | null>("manga_cover", { repoId, fileId });
}

export function mangaSetCover(
  repoId: string,
  fileId: string,
  imagePath: string,
): Promise<MangaPageImageView | null> {
  return invokeApi<MangaPageImageView | null>("manga_set_cover", {
    repoId,
    fileId,
    imagePath,
  });
}

export function mangaClearCover(repoId: string, fileId: string): Promise<void> {
  return invokeApi<void>("manga_clear_cover", { repoId, fileId });
}

export function mangaSetCoverFromPage(
  repoId: string,
  fileId: string,
  chapterKey: string | null,
  pageKey: string,
): Promise<MangaPageImageView | null> {
  return invokeApi<MangaPageImageView | null>("manga_set_cover_from_page", {
    repoId,
    fileId,
    chapterKey,
    pageKey,
  });
}
