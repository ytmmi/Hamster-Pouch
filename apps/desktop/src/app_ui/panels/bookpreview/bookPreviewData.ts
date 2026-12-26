/**
 * 图书预览面板：**取数与条目解析**。
 *
 * 与媒体预览面板（`mediaPreviewData.ts`）的差别只有一处，其余口径完全一致：
 * - 过滤条件写死 `mediaTypes: ['text', 'pdf']`（面板看的就是"书"：`txt` / `md` / `epub`
 *   与 `pdf`），按**当前仓库 + 当前源 + 当前目录**取——**媒体预览则显式只要三种媒体类型**，
 *   两边各取所需、互不重叠（2026-10-08 用户口径「媒体预览不包含 text 类型，
 *   text 类型在图书预览显示」；2026-10-11 PDF 沿同一条口径落进图书预览）；
 * - **不按相册取**：相册的成员分页 SQL 只认 `image` / `video` / `audio` 三个字面量
 *   （`hp-store` 的 `query_album_members_page`），文本类与 PDF 进不了相册成员列表。
 *   因此在相册被选中时，本面板仍按源/目录列"书"——而不是显示一个空列表，
 *   把"相册不支持书"伪装成"这里没有书"。
 *
 * 游标翻页复用**同一份**纯逻辑（`mediaPreviewPaging.drainPages`）：首屏第一页到手即渲染，
 * 其余页后台继续翻（严格前进 + 页数上限两道循环安全闸门都在这份实现里，不重写第二套）。
 */

import { useCallback, useEffect, useRef, useState } from "react";

import * as api from "../../shared/api";
import { errorTextOf } from "../../shared/api/response";
import { useApp } from "../../core/AppContext";
import type { FileItem } from "../../shared/types";
import { drainPages } from "../mediaPreviewPaging";

/** 每页条数（"书"库比图库小得多，页大小取整百即可）。 */
const BOOK_PREVIEW_PAGE_LIMIT = 200;

/**
 * 本面板收录的**类目**（`media_type`）——"书"就是这两个。
 *
 * 与 `hp-core` 的 `MediaType::is_book()` **逐项一致**：后端那个谓词还管着相册的排除集
 * （相册不含"书"），两边必须是同一件事。写成常量而不是内联字面量，是为了让
 * "图书预览收录哪些类目"只有一处定义。
 */
const BOOK_MEDIA_TYPES = ["text", "pdf"] as const;

/** 面板当前这一批取数结果。 */
export interface BookPreviewData {
  /** 排序前的原始条目（顺序即 `file.query` 的键：相对路径升序）。 */
  items: FileItem[];
  /** 是否仍在**后台翻页**（提示"列表还不是全部"）。 */
  loading: boolean;
}

/**
 * 取回"书"列表（文本类 + PDF）。
 *
 * 依赖只看"看的是哪个来源"这四个值，**不看 `app` 整个对象**——`app` 在每次选中变化时
 * 都会换身份，把它放进依赖会让"点一下别人"就重跑整轮翻页（`mediaPreviewData.ts` 的
 * 同一处坑，理由见那里的长注释）。
 */
export function useBookPreviewData(foreground = true): BookPreviewData {
  const app = useApp();
  const [items, setItems] = useState<FileItem[]>([]);
  const [loading, setLoading] = useState(false);

  const repoId = app.repoId;
  const sourceId = app.sourceId;
  const dirPath = app.dirPath;
  const refreshKey = app.refreshKey;
  const appRef = useRef(app);
  appRef.current = app;

  /** 取数世代号：旧世代的翻页在下一个检查点自行退出（切换来源后立刻停，不空跑完）。 */
  const generationRef = useRef(0);
  const loadedKeyRef = useRef("");
  const loadKey = `${repoId ?? ""}|${sourceId ?? ""}|${dirPath ?? ""}|${refreshKey}`;

  const load = useCallback(
    async (isCancelled: () => boolean): Promise<boolean> => {
      if (!repoId) return false;
      setLoading(true);
      try {
        let firstPageRendered = false;
        const all = await drainPages<FileItem>(
          (cursor) =>
            api.fileQuery({
              repoId,
              filter: {
                mediaTypes: [...BOOK_MEDIA_TYPES],
                sourceId: sourceId ?? undefined,
                dirPrefix: dirPath ?? undefined,
              },
              cursor,
              limit: BOOK_PREVIEW_PAGE_LIMIT,
            }),
          {
            // 仅首屏第一页立即渲染，其余页合并至末尾一次性落地，避免每 200 本触发一次全量排序与批量 IPC。
            onPage: (_added, accumulated) => {
              if (firstPageRendered) return;
              firstPageRendered = true;
              if (isCancelled()) return;
              setItems([...accumulated]);
            },
            isCancelled,
          },
        );
        if (isCancelled()) return false;
        setItems(all);
        return true;
      } catch (e) {
        if (isCancelled()) return false;
        appRef.current.status(
          appRef.current.t("book.loadFailed", { err: errorTextOf(appRef.current.t, e) }),
          "error",
        );
        return false;
      } finally {
        if (!isCancelled()) setLoading(false);
      }
    },
    [repoId, sourceId, dirPath, refreshKey],
  );

  useEffect(() => {
    if (!repoId) {
      loadedKeyRef.current = "";
      setItems([]);
      setLoading(false);
      return;
    }
    if (!foreground) {
      generationRef.current += 1;
      setLoading(false);
      return;
    }
    if (loadedKeyRef.current === loadKey) {
      return;
    }
    const generation = ++generationRef.current;
    const isCancelled = () => generationRef.current !== generation;
    void load(isCancelled).then((ok) => {
      if (ok && !isCancelled()) {
        loadedKeyRef.current = loadKey;
      }
    });
    return () => {
      if (generationRef.current === generation) generationRef.current += 1;
    };
  }, [repoId, foreground, loadKey, load]);

  return { items, loading };
}
