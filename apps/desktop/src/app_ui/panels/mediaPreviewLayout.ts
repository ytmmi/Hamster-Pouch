import { useMemo, type CSSProperties, type RefObject } from "react";
import { getCachedRatio } from "../shared/ratioCache";
import type { MediaPreviewItem } from "./mediaPreviewData";
import {
  AUDIO_CARD_RATIO,
  MASONRY_GAP,
  distributeColumns,
  masonryColumnCount,
  resolveRatio,
  type MediaViewMode,
} from "./mediaPreviewView";
import {
  adaptiveRowLayout,
  chunkRows,
  listRowHeight,
  masonryCellHeight,
  masonryColumnLayout,
  masonryVisibleRange,
  MEDIA_ADAPTIVE_GAP,
  MEDIA_ADAPTIVE_ROW_MAX_FACTOR,
  MEDIA_LIST_ROW_GAP,
  MEDIA_NAME_LINE_HEIGHT,
  MEDIA_TILE_ROW_GAP,
  tileRowHeight,
} from "./mediaPreviewVirtual";
import {
  useMeasuredRowVirtualizer,
  useScrollWindow,
  useVariableRowVirtualizer,
} from "./mediaPreviewVirtualRows";

export interface UseMediaLayoutGeometryArgs {
  items: readonly MediaPreviewItem[];
  view: MediaViewMode;
  viewMode: "thumb" | "name";
  imageSize: number;
  masonryColumns: number;
  gridWidth: number;
  ratioVersion: number;
  gridRef: RefObject<HTMLDivElement | null>;
  listRef: RefObject<HTMLDivElement | null>;
  gridVersion: number;
  listVersion: number;
  showFileNameFor: (mediaType: string) => boolean;
}

/**
 * 集中计算媒体预览面板的四种布局几何与虚拟化窗口（平铺 / 自适应 / 瀑布流 / 文件名列表）。
 */
export function useMediaLayoutGeometry({
  items,
  view,
  viewMode,
  imageSize,
  masonryColumns,
  gridWidth,
  ratioVersion,
  gridRef,
  listRef,
  gridVersion,
  listVersion,
  showFileNameFor,
}: UseMediaLayoutGeometryArgs) {
  const containerStyle = useMemo(
    () =>
      ({
        "--mp-image-size": `${imageSize}px`,
        "--mp-tile-columns": String(Math.max(1, masonryColumns)),
      }) as CSSProperties,
    [imageSize, masonryColumns],
  );

  const columns = useMemo(
    () => (view === "masonry" && viewMode === "thumb" ? distributeColumns(items, masonryColumns) : []),
    [items, masonryColumns, view, viewMode],
  );

  const masonry = useMemo(() => {
    void ratioVersion;
    if (view !== "masonry" || viewMode !== "thumb") {
      return {
        offsets: [] as number[][],
        heights: [] as number[][],
        columnHeights: [] as number[],
        total: 0,
      };
    }
    const layout = masonryColumnLayout(columns, (item) =>
      masonryCellHeight(
        imageSize,
        item.file.media_type === "audio"
          ? AUDIO_CARD_RATIO
          : resolveRatio(item.file, getCachedRatio(item.file.id)),
        showFileNameFor(item.file.media_type),
      ),
    );
    return {
      offsets: layout.offsets,
      heights: layout.heights,
      columnHeights: layout.columnHeights,
    };
  }, [columns, imageSize, showFileNameFor, view, viewMode, ratioVersion]);

  const masonryWindow = useScrollWindow(gridRef, gridVersion);

  const masonryRanges = useMemo(
    () =>
      masonry.offsets.map((offsets, index) =>
        masonryVisibleRange(
          offsets,
          masonry.heights[index] ?? [],
          masonryWindow.scrollTop,
          masonryWindow.viewportHeight,
          Math.max(200, masonryWindow.viewportHeight / 2),
        ),
      ),
    [masonry, masonryWindow],
  );

  const adaptive = useMemo(() => {
    void ratioVersion;
    if (view !== "adaptive" || viewMode !== "thumb") {
      return { rows: [] as number[][], rowHeights: [] as number[], ratios: [] as number[] };
    }
    const ratios = items.map((item) =>
      item.file.media_type === "audio"
        ? AUDIO_CARD_RATIO
        : resolveRatio(item.file, getCachedRatio(item.file.id)),
    );
    const layout = adaptiveRowLayout(
      ratios,
      gridWidth,
      imageSize,
      MEDIA_ADAPTIVE_GAP,
      MEDIA_ADAPTIVE_ROW_MAX_FACTOR,
      items.map((item) =>
        showFileNameFor(item.file.media_type) ? 4 + MEDIA_NAME_LINE_HEIGHT : 0,
      ),
    );
    return { rows: layout.rows, rowHeights: layout.rowHeights, ratios };
  }, [items, gridWidth, imageSize, showFileNameFor, view, viewMode, ratioVersion]);

  const adaptiveVirtual = useVariableRowVirtualizer(
    gridRef,
    view === "adaptive" && viewMode === "thumb" ? adaptive.rowHeights : [],
    gridVersion,
    MEDIA_ADAPTIVE_GAP,
  );

  const listVirtual = useMeasuredRowVirtualizer(
    listRef,
    viewMode === "name" ? items.length : 0,
    listRowHeight(),
    listVersion,
    MEDIA_LIST_ROW_GAP,
  );

  const tilePerRow = masonryColumnCount(gridWidth, imageSize, MASONRY_GAP);
  const tileRows = useMemo(
    () => (view === "tile" && viewMode === "thumb" ? chunkRows(items, tilePerRow) : []),
    [items, tilePerRow, view, viewMode],
  );
  const tileRowHeights = useMemo(
    () =>
      tileRows.map((row) =>
        Math.max(
          ...row.map(({ file }) => tileRowHeight(imageSize, showFileNameFor(file.media_type))),
        ),
      ),
    [tileRows, imageSize, showFileNameFor],
  );
  const tileVirtual = useVariableRowVirtualizer(
    gridRef,
    view === "tile" && viewMode === "thumb" ? tileRowHeights : [],
    gridVersion,
    MEDIA_TILE_ROW_GAP,
  );

  return {
    containerStyle,
    columns,
    masonry,
    masonryRanges,
    adaptive,
    adaptiveVirtual,
    listVirtual,
    tileRows,
    tileVirtual,
  };
}
