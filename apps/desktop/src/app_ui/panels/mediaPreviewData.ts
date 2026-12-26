/**
 * 媒体预览面板：**取数与条目解析**。
 *
 * 从 `MediaPreviewPanel.tsx` 拆出来的（单文件 1200 行硬上限，`pnpm check:line-count`）：
 * 本文件只做数据这一件事——按当前仓库 / 相册 / 媒体源 / 目录 / 类型筛选取回面板
 * **整个来源**的文件，把媒体源的本地路径拼成绝对路径，再解析成可渲染的条目。
 *
 * 排序也在这里完成，且是**前端**的：后端 `file.query` 的排序键固定为
 * `(relative_path, source_id, id)` 升序（D78 键集游标，没有排序参数），
 * 所以前端排序要代表全库，就必须**先把来源翻完**——翻页的纯逻辑在
 * `mediaPreviewPaging.ts`（首屏第一页即渲染，其余页后台继续翻）。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import * as api from "../shared/api";
import type { AlbumItem } from "../shared/types";
import { errorTextOf } from "../shared/api/response";
import { assetUrlOrEmpty } from "../shared/assetUrl";
import { useAlbumStore } from "../core/albumStore";
import { useApp } from "../core/AppContext";
import type { FileItem, SourceItem } from "../shared/types";
import {
  albumCardFacets,
  filesAtTopLevel,
  filesUnderPrefix,
  filterFilesByColors,
  filterFilesByExtensions,
  folderFacet,
  mediaPreviewRequestTypes,
  sortFiles,
  type FolderFacet,
  type MediaSortKey,
  type SortDirection,
} from "./mediaPreviewView";
import { drainPages, MEDIA_PREVIEW_PAGE_LIMIT } from "./mediaPreviewPaging";

/** 一条可渲染条目：文件本体 + 已解析的绝对路径 URL（无绝对路径时为空串）。 */
export interface MediaPreviewItem {
  file: FileItem;
  url: string;
}

/** 拼接本地绝对路径（按 base 的分隔符风格）。 */
function joinPath(base: string, rel: string): string {
  const sep = base.includes("\\") ? "\\" : "/";
  const normalized = rel.replace(/[\\/]/g, sep);
  return base.endsWith(sep) ? `${base}${normalized}` : `${base}${sep}${normalized}`;
}

/** 面板当前这一页的取数结果。 */
export interface MediaPreviewData {
  /** 后端返回的原始条目（滚动恢复等副作用只取它的"是否为空"信号）。 */
  files: FileItem[];
  /** 排序并解析 URL 之后的条目（三种视图共用）。 */
  items: MediaPreviewItem[];
  /**
   * 是否仍在**后台翻页**。
   *
   * 首屏第一页到手即可渲染，其余页继续翻；`loading` 为真时界面上的条目还**不是**全库，
   * 因此此时的前端排序（名称/时间/大小/类型）只代表已加载的部分。面板据此给出提示。
   */
  loading: boolean;
  /**
   * **第一层**子树（含各自的条目数，D241）。
   *
   * 由**已过后缀筛选**的条目算出，且**不受**「显示子树文件」影响：取消勾选只是把
   * 文件区收敛到当前层级，子树分区必须原地不动——否则一点取消勾选，文件夹卡片
   * 自己就消失了，用户再也没有入口点回去。
   */
  folders: FolderFacet[];
  /**
   * 子树卡片是不是**相册卡片**（D246）。
   *
   * 为真时 `folders[].folder` 是**相册 id**：点击卡片 = 切到那个相册（相册嵌套就是
   * 相册树的层），而不是"把面板的目录前缀推一层"。用户在相册视图里点 `mrito`，看到的
   * 应当是相册 `mrito` 本身。
   */
  albumCards: boolean;
  /** 当前相册的**父相册 id**（`null` = 顶级相册 / 目录视图）。相册视图的"上一级"。 */
  albumParentId: string | null;
}

/**
 * 取回面板当前这一页文件与媒体源，并解析成可渲染条目。
 *
 * `extensions` 是工具条勾选的后缀（空数组 = 不筛）：过滤在**前端**、
 * 发生在排序之前，因此"排序代表全库"的前提不变，也不会因为勾选后缀而重新翻页。
 * 注意它**不进** `load` 的依赖数组——勾后缀只改哪几条可见，不需要重新取数。
 *
 * `scopePath` / `includeNested` / `albumScoped` 是子树分区（D241 / D244 / D245）的输入：
 * `scopePath` = **面板自己的导航层级**（目录视图是 `app.dirPath`、相册视图是面板内的
 * `treeScopePath`，两者都相对各自的根），决定"第一层子树"相对谁、文件区收在哪棵子树里；
 * `includeNested` = 「显示子树文件」的勾选态（缺省 `true`，保持既有行为）；
 * `albumScoped` = 当前是不是**相册**视图。为真时层级改用**相册树**：子树卡片是子相册，
 * 文件区按成员的**归属**（`album_id`）切而不是按路径切——相册自己的文件与子相册的
 * 文件是**平行**的两拨（D246，缺陷 0053）。
 * 三者同样**不进** `load` 的依赖数组：它们只改"哪些条目进文件区"，不改变取数范围。
 */
export function useMediaPreviewData(
  sortKey: MediaSortKey,
  sortDir: SortDirection,
  extensions: readonly string[] = [],
  scopePath: string | null = null,
  includeNested = true,
  albumScoped = false,
  selectedColors: readonly string[] = [],
  foreground = true,
): MediaPreviewData {
  const app = useApp();
  const [files, setFiles] = useState<FileItem[]>([]);
  const [sources, setSources] = useState<SourceItem[]>([]);
  const [loading, setLoading] = useState(false);
  /**
   * 仓库下的**全部相册**（D246）：相册视图的子树卡片来自**相册树**而不是文件路径。
   *
   * 只在相册视图里取（`albumScoped`），并且与文件取数**并行**——两者互不依赖，
   * 串行会让面板多等一个往返。失败时保持空数组：卡片区不出现，文件区照常工作。
   */
  const [albums, setAlbums] = useState<AlbumItem[]>([]);

  /**
   * 取数只依赖"**看的是哪个来源**"这四个值，**不依赖 `app` 整个对象**。
   *
   * 为什么必须拆开：`app` 的上下文对象在**每次选中变化**时都会换身份
   * （`selectedIds` / `selectedFile` 是 `AppUiApp` 里那个 `useMemo` 的依赖项）。
   * 若把 `app` 放进依赖数组，用户**每点一下缩略图**都会重跑整个取数——
   * 在"翻完全库"的语义下就是每次点击都重发上百次游标请求。这是不可接受的。
   */
  const repoId = app.repoId;
  const albumId = app.albumId;
  const sourceId = app.sourceId;
  const dirPath = app.dirPath;
  // 刷新信号要在依赖里（刷新必须重取）；状态回调只要"最新实现"，不进依赖。
  const refreshKey = app.refreshKey;
  const appRef = useRef(app);
  appRef.current = app;

  /**
   * 取数世代号：每次重新取数自增，旧世代的翻页在下一个检查点自行退出。
   *
   * 用世代号而不是 `let cancelled` 闭包，是因为翻页是**长时间**的（全库可能上百次往返）：
   * 卸载或切换来源后，旧世代必须**立刻**停止发请求，而不是等它自然跑完。
   */
  const generationRef = useRef(0);
  const loadedKeyRef = useRef("");
  const loadKey = `${repoId ?? ""}|${albumId ?? ""}|${sourceId ?? ""}|${dirPath ?? ""}|${refreshKey}`;

  const load = useCallback(
    async (isCancelled: () => boolean): Promise<boolean> => {
      const current = appRef.current;
      // 没有仓库就没有可取的来源（effect 里已拦一次；这里再拦一次是为了让
      // TypeScript 收窄下面这些 `string | null`——闭包里不会继承调用点的收窄）。
      if (!repoId) return false;
      setLoading(true);
      try {
        const srcsPromise = api.sourceList({ repoId });
        const fetchPage = albumId
          ? // 相册走**游标分页**（缺陷 0018）：翻到末页为止。
            (cursor: string | null) =>
              api.albumMembers({ repoId, albumId, cursor, limit: MEDIA_PREVIEW_PAGE_LIMIT })
          : (cursor: string | null) =>
              api.fileQuery({
                repoId,
                filter: {
                  sourceId: sourceId ?? undefined,
                  dirPrefix: dirPath ?? undefined,
                  // 请求的媒体类型恒为**图片/视频/音频这三个**（不是"不筛"）：文本类自
                  // 2026-10 起已进索引，但它是**图书预览**的内容（用户口径 2026-10-08）；
                  // 后缀筛选（D239）只在前端过一层，不改变这条请求口径。
                  mediaTypes: mediaPreviewRequestTypes(),
                },
                cursor,
                limit: MEDIA_PREVIEW_PAGE_LIMIT,
              });

        // 逐页推进：**首屏第一页到手即渲染**，其余页在后台继续翻。
        let firstPageRendered = false;
        const all = await drainPages<FileItem>(fetchPage, {
          onPage: (_added, accumulated) => {
            if (firstPageRendered) return;
            firstPageRendered = true;
            if (isCancelled()) return;
            setFiles(accumulated.filter((f) => f.media_type !== "program"));
          },
          isCancelled,
        });

        const srcs = await srcsPromise;
        if (isCancelled()) return false;
        setFiles(all.filter((f) => f.media_type !== "program"));
        setSources(srcs);
        return true;
      } catch (e) {
        if (isCancelled()) return false;
        current.status(current.t("media.loadFailed", { err: errorTextOf(current.t, e) }), "error");
        return false;
      } finally {
        if (!isCancelled()) setLoading(false);
      }
    },
    [repoId, albumId, sourceId, dirPath, refreshKey],
  );

  useEffect(() => {
    if (!repoId) {
      loadedKeyRef.current = "";
      setFiles([]);
      setSources([]);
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
    // 卸载（或依赖变化重跑）即取消：旧世代的下一次翻页检查点会直接退出。
    return () => {
      if (generationRef.current === generation) generationRef.current += 1;
    };
  }, [repoId, foreground, loadKey, load]);

  /**
   * 相册树（D246）：优先复用全局 `useAlbumStore`，仅在 store 未就绪且为空时回退直调。
   */
  const albumStore = useAlbumStore(foreground && albumScoped ? repoId : null, refreshKey);

  useEffect(() => {
    if (!repoId || !albumScoped) {
      setAlbums([]);
      return;
    }
    if (!foreground) {
      return;
    }
    if (!albumStore.loading && albumStore.albums.length > 0) {
      setAlbums([...albumStore.albums]);
      return;
    }
    if (albumStore.loading) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const list = await api.albumList({ repoId });
        if (!cancelled) setAlbums(list);
      } catch {
        if (!cancelled) setAlbums([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [repoId, albumScoped, foreground, albumStore.loading, albumStore.albums, refreshKey]);

  /**
   * 每个相册**自己的**条目数（D246）：卡片上的数字由整棵子树累加得出，而不是再发一遍
   * 查询——已经拿到的成员就带 `album_id`，按它分组即可。
   *
   * 用**未过后缀筛选**的 `files`：台账式的数字（相册里有几条）不该随后缀筛选跳动，
   * 与 `folders` 的计数口径（筛选后）分开——后者回答的是"这张卡片现在能点出几条"。
   */
  const albumCounts = useMemo(() => {
    const map = new Map<string, number>();
    if (!albumScoped) return map;
    for (const file of files) {
      const owner = file.album_id;
      if (!owner) continue;
      map.set(owner, (map.get(owner) ?? 0) + 1);
    }
    return map;
  }, [albumScoped, files]);

  const sourceMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of sources) {
      map.set(s.id, s.local_path);
    }
    return map;
  }, [sources]);

  /**
   * 排序后的文件（翻页**完成**后即代表全库）。
   *
   * 后台翻页途中 `files` 只是"已取到的部分"，此时排序只代表这一部分——
   * 面板用 `loading` 给出提示（`mediaPreviewView.ts` 不再声称"只作用于已加载的一页"）。
   */
  /**
   * 后缀筛选（D239）：**在排序之前**过一层。
   *
   * 放在排序前而不是渲染时：三种视图（平铺 / 自适应 / 瀑布流）与列表都从 `items` 取数，
   * 若在渲染处过滤，等于每条渲染路径各写一次筛选，行/列模型的输入也会与实际可见条目错位
   * （虚拟化的行数与网格容器对不上 → 行错位、空白行）。
   */
  const extFilteredFiles = useMemo(
    () => filterFilesByExtensions(files, extensions),
    [files, extensions],
  );

  const filteredFiles = useMemo(
    () => filterFilesByColors(extFilteredFiles, selectedColors),
    [extFilteredFiles, selectedColors],
  );

  // 当用户启用色彩筛选时，为尚未缓存调色板的图片/视频按批补齐调色板（一次会话内每个文件只尝试一次）。
  const attemptedColorIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    attemptedColorIdsRef.current.clear();
  }, [repoId, refreshKey]);

  useEffect(() => {
    if (!foreground || !repoId || selectedColors.length === 0) return;
    const missingIds = files
      .filter(
        (f) =>
          (f.media_type === "image" || f.media_type === "video") &&
          (!f.colors || f.colors.length === 0) &&
          !attemptedColorIdsRef.current.has(f.id),
      )
      .map((f) => f.id);
    if (missingIds.length === 0) return;

    let cancelled = false;
    for (const id of missingIds) {
      attemptedColorIdsRef.current.add(id);
    }

    void (async () => {
      const BATCH_SIZE = 60;
      for (let i = 0; i < missingIds.length; i += BATCH_SIZE) {
        if (cancelled) return;
        const batch = missingIds.slice(i, i + BATCH_SIZE);
        try {
          const map = await api.colorEnsureBatch({ repoId, fileIds: batch });
          if (cancelled) return;
          const entries = Object.entries(map);
          if (entries.length === 0) continue;
          setFiles((prev) =>
            prev.map((file) => {
              const nextColors = map[file.id];
              return nextColors && nextColors.length > 0 ? { ...file, colors: nextColors } : file;
            }),
          );
        } catch {
          // 单批提取失败不阻塞其余批次
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [foreground, repoId, files, selectedColors]);

  const sortedFiles = useMemo(
    () => sortFiles(filteredFiles, sortKey, sortDir),
    [filteredFiles, sortKey, sortDir],
  );

  /**
   * 相册视图把树的**层级**交给相册树而不是文件路径（D246）。
   *
   * 用户口径：「相册 a 挂载到 b 作为 b 的子树时，a 和 b 的文件是**平行**的」——b 的子树
   * 结构就是相册树本身。用路径求根（D245）在嵌套相册上必然失败：b 自己的文件在 `b/` 下、
   * 子相册的在 `mrito/` 下，共同目录是 `""`，于是 b 自己被画成一张卡片（缺陷 0053）。
   *
   * 因此相册视图里 `files` 只保留**本相册自己的成员**（`album_id === app.albumId`），
   * 子树卡片由子相册列表给出；"显示子树文件"勾选时才把整棵子树的成员也列进来。
   */
  const ownFiles = useMemo(
    () =>
      albumScoped ? filteredFiles.filter((f) => (f.album_id ?? null) === albumId) : filteredFiles,
    [albumScoped, filteredFiles, albumId],
  );

  /**
   * 目录视图的层级前缀 = 面板自己的导航路径（`app.dirPath`，本来就相对源根）。
   *
   * **相册视图不用它**（D246）：相册的层级是**相册树**，不是文件路径。
   */
  const basePrefix = useMemo(() => (albumScoped ? "" : (scopePath ?? "")), [albumScoped, scopePath]);

  /**
   * 子树卡片（D246）。两种浏览范围的数据源完全不同：
   *
   * - **目录视图**：按路径第一段聚合（`folderFacet`，D241）——文件夹就是磁盘上的目录；
   * - **相册视图**：按**相册树**的下级（`albumCardFacets`）——卡片是**子相册**，不是路径
   *   目录。用户口径：「相册 a 挂载到 b 作为 b 的子树时，a 和 b 的文件是**平行**的」：
   *   `age fx` 自己的图在 `age fx/` 下、子相册的图在 `mrito/`、`鬼针草/` 下，按路径求卡片
   *   只会把 `age fx` 自己画出来（缺陷 0053）；按相册树求，卡片是 `mrito` 与 `鬼针草`。
   *
   * 两者都**不受**「显示子树文件」影响：取消勾选只收敛文件区，卡片是点进去的入口。
   */
  const folders = useMemo<FolderFacet[]>(() => {
    if (!albumScoped) return folderFacet(sortedFiles, basePrefix);
    return albumCardFacets(albums, albumCounts, albumId).map((card) => ({
      folder: card.key,
      label: card.label,
      count: card.count,
    }));
  }, [albumScoped, sortedFiles, basePrefix, albums, albumCounts, albumId]);

  /**
   * 目录视图：先收进子树，再决定要不要连更深层一起列。
   *
   * 两级分开是必需的：`filesUnderPrefix` 回答"哪些条目属于这棵子树"，`filesAtTopLevel`
   * 回答"其中哪些直接躺在这一层"。合并成一步就表达不出"整棵子树 / 只看这一层"两种状态。
   */
  const scopedFiles = useMemo(
    () => filesUnderPrefix(sortedFiles, basePrefix),
    [sortedFiles, basePrefix],
  );

  /**
   * 文件区实际列出的条目（D246）。
   *
   * **相册视图按"归属"切，不按路径切**：`album.members` 返回的已经是整棵子树的成员，
   * 每条都带 `album_id`（它真正挂在哪个相册上）。因此：
   * - 勾选「显示子树文件」（缺省）= 整棵子树，子相册的成员与自己的**平行**列出；
   * - 取消勾选 = **排除式筛选**，只留 `album_id === 当前相册` 的那些（用户口径：
   *   「age fx 的图像应该是通过取消『显示子树文件』来进行排除式筛选的」）。
   *
   * 目录视图仍走前缀：后端已按 `dirPrefix` 筛过，这里只是一层防御。
   */
  const visibleFiles = useMemo(() => {
    if (albumScoped) {
      // 勾选 = 整棵子树（后端已按子树聚合）；取消 = 只留**归属本相册**的成员。
      // **不能**再套 `filesAtTopLevel`：那按路径切，会把本相册放在子目录里的自有文件
      // 一起滤掉（`age fx/a.jpg` 本身就含分隔符）——归属才是相册的坐标系。
      return includeNested ? sortedFiles : ownFiles;
    }
    return includeNested ? scopedFiles : filesAtTopLevel(scopedFiles, basePrefix);
  }, [albumScoped, includeNested, sortedFiles, ownFiles, scopedFiles, basePrefix]);

  /** 文件区实际渲染的条目。 */
  const shownFiles = visibleFiles;

  const items = useMemo(
    () =>
      shownFiles.map((file) => {
        const base = sourceMap.get(file.source_id) ?? "";
        const full = base ? joinPath(base, file.relative_path) : "";
        return { file, url: assetUrlOrEmpty(full) };
      }),
    [shownFiles, sourceMap],
  );

  /**
   * 当前相册的**父相册 id**（D246：相册视图的"上一级"是相册树上的父级，不是路径）。
   *
   * `null` = 顶级相册或列表还没到；面板据此决定要不要画"上一级"卡片。
   */
  const albumParentId = useMemo(() => {
    if (!albumScoped || !albumId) return null;
    const current = albums.find((a) => a.id === albumId);
    return current?.parent_album_id ?? null;
  }, [albumScoped, albumId, albums]);

  return {
    files,
    items,
    loading,
    folders,
    albumParentId,
    /** 相册视图的子树卡片是否为**相册**（`folder` 字段是相册 id，点击要切相册）。 */
    albumCards: albumScoped,
  };
}
