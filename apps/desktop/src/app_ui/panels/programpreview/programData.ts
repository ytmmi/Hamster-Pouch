/**
 * 程序预览面板的**取数**层（`program.*`，D262）。
 *
 * ## 为什么分页要"翻完"而不是"滚到底再续页"
 *
 * 与媒体预览同一条理由（`mediaPreviewPaging.ts` 的头注释）：面板的排序 / 过滤是
 * **前端**的，而后端 `program.list` 的排序键固定为 `(relative_path, source_id, id)`
 * （D78 键集游标，没有排序参数）。若边滚边取，"按运行时长倒序"就只能看到
 * "已加载部分里最长的"——排序结果会随滚动变化。因此取数必须先于排序完成。
 *
 * 程序的量级是**几十到几百**（`F:\YX` 一个源 90+ 个），翻完很快；P0 不做虚拟化
 * （规划 §7.3 已如实登记）。
 */

import { programList } from "../../shared/api";
import {
  drainPages,
  type MediaPreviewPage,
  type MediaPreviewPageFetcher,
} from "../mediaPreviewPaging";
import { toRowItem, type ProgramRowItem } from "./programTypes";

/**
 * 把某个仓库的**全部程序**翻完。
 *
 * `onPage` 每取到一页回调一次：首屏立刻能显示第一页，不必等全部翻完
 * （与媒体预览的首屏体验一致）。
 */
export async function loadAllPrograms(
  repoId: string,
  options: {
    onPage?: (pageItems: ProgramRowItem[], accumulated: ProgramRowItem[]) => void;
    isCancelled?: () => boolean;
    pageLimit?: number;
  } = {},
): Promise<ProgramRowItem[] & { complete: boolean }> {
  const limit = options.pageLimit ?? 500;
  const fetchPage: MediaPreviewPageFetcher<ProgramRowItem> = async (cursor) => {
    const result = await programList(repoId, cursor, limit);
    const page: MediaPreviewPage<ProgramRowItem> = {
      items: result.items.map(toRowItem),
      nextCursor: result.nextCursor ?? null,
    };
    return page;
  };
  return drainPages(fetchPage, {
    onPage: options.onPage,
    isCancelled: options.isCancelled,
  });
}
