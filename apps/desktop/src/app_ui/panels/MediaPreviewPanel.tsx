/**
 * 媒体预览面板：**面板装配与条目容器渲染**。
 *
 * 顶部是**后缀名筛选 / 计数 / 尺寸滑条 / 视图与排序两个下拉**（2026-11-24 起，
 * 原先左侧那对「预览图 / 文件名」**模式开关已删除**，列表并入视图）。
 *
 * ## 视图（一个下拉，四项）
 *
 * - **平铺**（`tile`）：单元格**宽度固定**、缩略图统一**方形并裁剪填满**（`cover`）；
 * - **自适应**（`adaptive`，缺省）：单元格宽度**随面板宽度伸展**、缩略图按**自身宽高比完整显示**；
 * - **瀑布流**（`masonry`）：**固定列宽**、**行高随图像宽高比**变化的多列排布；
 * - **文件名**（`name`）：**列表**——媒体类型徽标 + 相对路径 + 体积，没有缩略图。
 *
 * 四者的取值域、判定与列分配都在 `mediaPreviewView.ts`（纯函数、无框架依赖，
 * 门禁可直接 import 断言），本文件只把各分块装配起来并渲染条目容器。
 *
 * 面板**不再有第二个"模式" state**：容器形态由视图派生（`mediaPreviewMode(view)`，
 * `name` → 列表、其余 → 缩略图网格），因此不存在"模式与视图互相矛盾"的状态组合。
 *
 * ## 排序
 *
 * 排序键（名称 / 时间 / 大小 / 类型）与方向（正序 / 倒序，下拉里由一条横线分隔）
 * 对**四种视图**同时生效。排序是**前端**的：只作用于面板**已加载**的那一页
 * （`file.query` 的 `limit`），后端的查询顺序是分页游标的基准（D78），不在这里改。
 *
 * ## 视图与排序的缺省值来自**面板设置**
 *
 * 声明在 `packages/config/src/panels.ts` 的 `media.settings`（「全部设置 → 面板 → 媒体预览」），
 * 读取与热加载走 `shared/settingValue.ts` 的四条触发源。面板右上角的下拉是**本会话内**的
 * 临时覆盖（模块级变量，与滚动位置同一口径：面板被 dockview 卸载重建后仍保持）。
 * 用户在「全部设置」里改动该项时**放弃**本次会话的覆盖——否则就是
 * `docs/spec/panel-standard.md` 点名的那类缺陷："改了设置没反应"。
 * 这条解析在 `mediaPreviewSession.ts`。
 *
 * ## 本面板的分块（单文件 1200 行硬上限）
 *
 * - `mediaPreviewData.ts`：已加载文件页的取数与条目解析；
 * - `mediaPreviewSession.ts`：视图 / 尺寸 / 排序的有效取值；
 * - `mediaPreviewToolbar.tsx`：顶部工具条；
 * - `mediaPreviewMenu.tsx`：右键上下文菜单；
 * - `mediaPreviewActions.ts`：四类文件操作动作；
 * - `mediaPreviewSelection.ts`：选中集与蓝图事件上报；
 * - `mediaPreviewCell.tsx`：缩略图单元；`mediaPreviewView.ts`：取值域与纯函数。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from "react";
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from "react";

import { resolveSizeUnit, SETTING_KEYS } from "@hamster-pouch/config";

import * as api from "../shared/api";
import { errorTextOf } from "../shared/api/response";
import { formatByteSize } from "../shared/format";
import { usePanelFocusOnActivate } from "../shared/panelFocus";
import { usePanelForeground } from "../shared/panelForeground";
import { useHostSettingValue } from "../shared/settingValue";
import { useStableCallback } from "../shared/stableCallback";
import { THUMB_DIM_BASE } from "../shared/thumbSize";
import { useApp } from "../core/AppContext";
import type { PanelRenderCtx } from "../core/panelRegistry";
import type { FileItem } from "../shared/types";
import { ThumbCell, getRatioCacheVersion, subscribeRatioChange } from "./mediaPreviewCell";
import { getCachedRatio } from "../shared/ratioCache";
import { useMediaFileActions } from "./mediaPreviewActions";
import { useMediaPreviewData } from "./mediaPreviewData";
import { MediaPreviewFolders } from "./mediaPreviewFolders";
import { MediaContextMenu, useMediaContextMenu } from "./mediaPreviewMenu";
import { programBadgeTier, type ProgramBadgeTier } from "./programpreview/programLink";
import { useProgramStore } from "../core/programStore";
import { useMediaSelection } from "./mediaPreviewSelection";
import { createScrollSlot, onScrollEvent, planScrollApply } from "./mediaPreviewScroll";
import { useMediaViewState } from "./mediaPreviewSession";
import { MediaPreviewToolbar } from "./mediaPreviewToolbar";
import {
  AUDIO_CARD_RATIO,
  MASONRY_GAP,
  distributeColumns,
  extensionFacet,
  masonryColumnCount,
  mediaPreviewMode,
  mediaViewClass,
  parentPrefixOf,
  resolveRatio,
  toggleColorFilter,
  toggleExtension,
} from "./mediaPreviewView";
import {
  adaptiveCellIntrinsicHeight,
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
  thumbPixelSize,
  tileRowHeight,
} from "./mediaPreviewVirtual";
import {
  useContainerRef,
  useMeasuredRowVirtualizer,
  useScrollWindow,
  useVariableRowVirtualizer,
} from "./mediaPreviewVirtualRows";

/**
 * 跨挂载保存滚动位置：面板被 dockview 卸载重建时也能恢复浏览进度。
 *
 * 与 `mediaPreviewSession.ts` 的视图/排序**本会话覆盖**同一口径（模块级变量，不落库）。
 *
 * 存的是 [`ScrollSlot`] 而不是一个裸数字：全库**后台翻页**之后，"恢复的时机"与
 * "内容的长度"不再同步，需要额外记住"这个目标现在还到不了、内容变长后要再试"。
 * 判定逻辑全在 `mediaPreviewScroll.ts`（纯函数、门禁直接断言）。
 */
const thumbScroll = createScrollSlot();
const nameScroll = createScrollSlot();

/**
 * 设备像素比（DPR），并**跟随倍率变化**更新（缺陷 0046）。
 *
 * 为什么不能只读一次：把窗口拖到外接屏（DPR 1 → 2）或改系统缩放后，同样的 CSS 宽度
 * 需要**双倍**的设备像素；不跟着变，缩略图就还是按旧倍率选的档，表现为"换了屏就糊"。
 * `matchMedia('(resolution: Xdppx)')` 是唯一能收到"倍率变化"事件的接口
 * （`resize` 在只改系统缩放时不一定触发）；每次变化后重建监听以对准新倍率。
 *
 * 返回值**不封顶**：封顶在 `thumbPixelSize`（`THUMB_DPR_MAX`）里做，
 * 那是唯一需要这个上限的地方（排版不需要知道缓存策略）。
 */
function useDevicePixelRatio(): number {
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1);
  useEffect(() => {
    const media = window.matchMedia(`(resolution: ${dpr}dppx)`);
    const onChange = () => setDpr(window.devicePixelRatio || 1);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [dpr]);
  return dpr;
}

export interface MediaPreviewPanelProps {
  /**
   * dockview 面板 API（可选）。
   *
   * 用途只有一个：面板从后台标签回到前台时补读一次面板设置——用户在后台标签期间改了
   * 缺省视图/排序，切回来必须已经生效。独立单面板窗口传的是恒激活替身，同样可用。
   */
  api?: PanelRenderCtx["api"];
}

export function MediaPreviewPanel({ api: panelApi }: MediaPreviewPanelProps = {}): JSX.Element {
  const app = useApp();
  /**
   * 面板根：**键盘焦点的落点**（D228）。
   *
   * 条目容器的快捷键（Ctrl+A / Esc / Delete）挂在根节点上，从容器或缩略图冒泡上来——
   * 容器是条件渲染的（随视图切换卸载），把监听器挂在那里等于"换了视图快捷键就换了个地方"，
   * 而 dockview 复用的是面板根。根节点另需 `tabIndex={0}`，否则激活时的 `focus()` 无处可去。
   */
  const rootRef = useRef<HTMLDivElement | null>(null);
  /**
   * 工具条勾选的**后缀名**（D239）：空数组 = 不筛，显示全部（用户口径「全部不勾选就是显示全部」）。
   *
   * 与视图 / 排序的"本会话覆盖"同一口径：只活在面板 state 里，不落库。
   */
  const [selectedExtensions, setSelectedExtensions] = useState<string[]>([]);
  /** 工具条勾选的**色彩**（空数组 = 不筛，显示全部）。 */
  const [selectedColors, setSelectedColors] = useState<string[]>([]);
  /**
   * 「显示子树文件」的勾选态（D241，**缺省勾选**；D244 起表述统一为"子树"）。
   *
   * 勾选（缺省）= 文件区列出当前**整棵子树**里的条目，与这个面板此前的行为**完全一致**
   * ——新增的子树分区因此不会让任何用户的既有浏览结果变短。
   * 取消勾选 = 文件区只剩**直接位于当前层级**的文件（`filesAtTopLevel`）。
   *
   * 与后缀勾选、视图覆盖同一口径：**只活在面板 state 里，不落库**。
   */
  const [showNestedFiles, setShowNestedFiles] = useState(true);
  // 网格容器（平铺 / 自适应 / 瀑布流共用）：虚拟化要拿到**滚动容器元素**，
  // 且容器是条件渲染的——`useContainerRef` 用 callback ref 把"容器已就绪"变成可依赖信号。
  const {
    ref: gridContainerRef,
    elementRef: gridRef,
    version: gridVersion,
  } = useContainerRef();
  // 列表容器：虚拟化要**测量真实行高**（文字度量随语言/缩放变化，猜死会越滚越偏），
  // 因此容器与 callback ref 走 `useContainerRef`（挂载/切换后重跑一次测量）。
  const {
    ref: listContainerRef,
    elementRef: listRef,
    version: listVersion,
  } = useContainerRef();

  // 面板设置的**缺省**视图 / 尺寸 / 排序（`usePanelSettingValue` 已按声明归一化，
  // 非法取值回落缺省）叠加本会话覆盖后的**有效取值**，解析全在 `mediaPreviewSession.ts`；
  // 开关型设置「显示文件名」同款读取（`usePanelSwitch`），并按媒体类型分项判定。
  const {
    view,
    imageSize,
    sortKey,
    sortDir,
    showFileNameFor,
    chooseView,
    chooseImageSize,
    chooseSort,
  } = useMediaViewState(panelApi);

  /**
   * 条目容器的形态由**视图**派生（D240）：`name` 视图 = 文件名列表，其余三种 = 缩略图网格。
   *
   * 顶端的「预览图 / 文件名」模式开关已删除——"怎么排"只有一个入口（视图下拉），
   * 因此这里不再有第二个 state，也就不会出现"模式与视图互相矛盾"的状态组合。
   */
  const viewMode = mediaPreviewMode(view);

  // 面板**已加载**的文件与排序 / 解析后的条目（取数在 `mediaPreviewData.ts`）。
  // `loading`：全库可翻之后取数是"首屏第一页 + 后台继续翻完"，翻页期间计数如实提示；
  // 滚动位置恢复也要用它——翻完之后内容不再变长，恢复该收敛而不是永远挂着。
  /**
   * 两种浏览范围（D241 / D244）。
   *
   * - `folderScope = true`：按**目录**浏览（当前选中了源或它的子目录），层级就是
   *   `app.dirPath`，进入子树 = 与源面板同一条 `setDirPath`，两边联动；
   * - `folderScope = false`：按**相册**浏览。相册成员是跨源挑选的一组文件，但它们
   *   同样带 `relative_path`，按路径第一段照样分得出子树。D244 之前这里整块关掉，
   *   理由是"查询不认 `dirPrefix`，点进去什么都不会变"——现在取数也改认前缀了
   *   （见 `useMediaPreviewData` 的相册分支），控件与它管的事才对得上。
   *
   * 相册的"当前层级"从源根算起（`""`）：成员可能来自不同源，用源内相对路径的第一段
   * 作为子树名是唯一一个对所有源都成立的共同坐标。它同时是本面板的会话状态
   * （`treeScopePath`，不落库、切相册即回到根），与源目录的 `app.dirPath` 互不干扰
   * ——否则"进相册的子树"会把用户正在看的源目录一起改掉。
   */
  const folderScope = app.albumId === null;
  const [treeScopePath, setTreeScopePath] = useState<string | null>(null);

  /**
   * 面板**自己的**导航层级（相对各自的根）：目录浏览用 `app.dirPath`，相册浏览用
   * `treeScopePath`。根（相册根 / 源根）由数据层解析，这里只给"在根之内走到哪一层"。
   */
  const scopePath = folderScope ? app.dirPath : treeScopePath;

  /**
   * **切相册即回到源根**：`treeScopePath` 是相册 A 的子树位置，换到相册 B 之后那里
   * 可能根本不存在（B 里没有同名目录），继续沿用等于把用户丢进一个空面板，而他
   * 不知道是自己点进了一个空目录还是切相册没生效。目录浏览不受影响——那条路径由
   * `app.dirPath` 表达，源面板与它本来就是同一份状态。
   */
  useEffect(() => {
    setTreeScopePath(null);
  }, [app.albumId]);

  // 第五、六、七个参数是子树分区的输入（D241 / D245）：`scopePath` 是**面板自己的**
  // 导航层级（相对各自的根），`albumScoped` 告诉数据层这是相册视图——相册的根要由
  // 成员相对路径的**共同目录**推出来，否则相册自己那一层会被画成一张卡片（缺陷 0052）。
  const { files, items, loading, folders, albumCards, albumParentId } = useMediaPreviewData(
    sortKey,
    sortDir,
    selectedExtensions,
    scopePath,
    showNestedFiles,
    !folderScope,
    selectedColors,
  );

  /** 分区要显示的卡片（相册视图同样显示，见上面的 `scopePath` / `albumScoped`）。 */
  const visibleFolders = folders;

  /**
   * 全仓库已登记的程序根（D272 / 规划 §15.8.5 裁决 1 的 (b)）。
   *
   * 目录卡片的角标与源树**同一个判据**（`programBadgeTier`）+ **同一份数据**
   * （`source.programRoots`），因此两个面板对**同一个目录**必然给出**同一档**
   * ——那正是本阶段的出口判据。
   *
   * **只在目录视图取**：相册视图的卡片 `folder` 是**相册 id**（不是路径），
   * 拿它去比程序根毫无意义（见 `badgeTierOf`）。
   *
   * `app.refreshKey` 在依赖里：登记 / 取消登记后源面板会 `app.refresh()`，
   * 这里跟着重取一次，角标不会停在旧快照上。
   */
  const programStore = useProgramStore(app.repoId, app.refreshKey);
  const programRoots = folderScope ? programStore.roots : [];

  /**
   * 这张目录卡片该画哪一档角标（`root` 实心 / `inner` 半透明 / `none` 不画）。
   *
   * 卡片只有"当前层级下的第一段名"，完整相对路径按 `openFolder` **同一套拼接规则**
   * 算出来（当前层级为空时直接是文件夹名，否则 `<前缀>/<folder>`）——两条路径
   * 拼接口径若不同，卡片角标与源树就会对同一目录给出不同的档位。
   *
   * **没有 `isProgram` 这一位**（源树有）：目录卡片拿不到 `source.tree` 的节点，
   * 只靠 `roots` 的相等 / 前缀比对——`programBadgeTier` 本来就按"两条来源任一成立"
   * 设计（见它的文档）。
   *
   * **相册视图恒 `none`**：那里的 `folder` 是相册 id。
   */
  const badgeTierOf = useCallback(
    (folder: string): ProgramBadgeTier => {
      if (albumCards || !folderScope) return "none";
      const prefix = scopePath ?? "";
      return programBadgeTier({
        sourceId: app.sourceId,
        relativePath: prefix ? `${prefix}/${folder}` : folder,
        roots: programRoots,
      });
    },
    [albumCards, folderScope, scopePath, app.sourceId, programRoots],
  );

  /**
   * 当前层级的**上一级**（`null` = 已在根，不画那张卡片；判据在纯函数里）。
   *
   * 输入是**面板自己的导航层级**而不是拼好的完整前缀：相册的根是"成员共同目录"，它上面
   * 的那一层在相册之外——退出去只会看到一片空，所以相册根必须没有"上一级"卡片。
   */
  // 相册视图的"上一级"是**相册的父相册**（相册树），不是路径前缀（D246）；面板只按
  // `albumParentId` 决定要不要画那张卡片，导航本身走 `app.setAlbumId`。
  const parentPrefix = useMemo(
    () => (albumCards ? null : parentPrefixOf(scopePath)),
    [albumCards, scopePath],
  );

  /**
   * 进入一个**第一层**子树：把当前层级落到它身上。
   *
   * 拼接规则固定为 `/`（索引里的相对路径本来就是 `/`）：当前层级为空时直接就是
   * 文件夹名，否则 `<前缀>/<folder>`，子树卡片与上一级卡片走同一套前缀语义。
   *
   * 两条分支分别为：
   * - **目录浏览** → 改 `app.dirPath`（与源面板点目录同一条导航口径，两边联动）；
   * - **相册浏览** → 只推本面板的 `treeScopePath`。相册的子树与"当前选中的源目录"
   *   无关，共用一个 state 会让进相册子树顺手改掉用户在源面板的当前位置。
   */
  const openFolder = useCallback(
    (folder: string) => {
      if (albumCards) {
        // 相册视图：卡片是**子相册**（`folder` 是它的相册 id），点进去 = 切到那个相册。
        // 相册嵌套就是相册树的层，不存在"把路径前缀推一层"这回事（D246）。
        // 顺手清掉源/目录选中：与相册面板点行同一条导航口径，否则源面板会保留一个
        // 与当前视图无关的高亮，两个面板看起来在说两件不同的事。
        app.setAlbumId(folder);
        app.setSourceId(null);
        app.setDirPath(null);
        return;
      }
      app.setDirPath(app.dirPath ? `${app.dirPath}/${folder}` : folder);
    },
    [app, albumCards],
  );

  /**
   * 回到**上一级**（D244，用户口径「进入子文件夹后，在最左边显示上一级文件夹」；
   *
   * 父前缀由纯函数 `parentPrefixOf` 给出（`null` = 没有上一级，卡片本就不渲染），
   * 因此不会出现"点上一级落到一个不存在的层级"这种边界错误：根的前缀是 `""`，
   * 落到 state 上时写回 `null`——两处对"根"的表示不同，转换只在这一点上发生。
   */
  const openParentFolder = useCallback(
    () => {
      if (albumCards) {
        if (albumParentId) app.setAlbumId(albumParentId);
        return;
      }
      if (parentPrefix === null) return;
      app.setDirPath(parentPrefix === "" ? null : parentPrefix);
    },
    [app, albumCards, albumParentId, parentPrefix],
  );

  /**
   * 后缀筛选的**候选清单**：由**当前来源/相册的条目**算出（用户口径：相册 a 只有 png 时
   * 下拉里就只有 png），每项带该后缀的条目数。它由**未筛选**的 `files` 算出——
   * 若从筛选后的条目算，勾掉一种后缀会让它在下次开下拉时凭空消失，用户就没法取消勾选了。
   */
  const extensions = useMemo(() => extensionFacet(files), [files]);

  /** 勾选 / 取消一个后缀（纯函数给出新数组，勾选次序不影响结果）。 */
  const handleToggleExtension = useCallback((ext: string) => {
    setSelectedExtensions((prev) => toggleExtension(prev, ext));
  }, []);

  /** 切换一个色彩筛选（纯函数给出新数组）。 */
  const handleToggleColor = useCallback((hex: string) => {
    setSelectedColors((prev) => toggleColorFilter(prev, hex));
  }, []);

  /** 清空色彩筛选。 */
  const handleClearColors = useCallback(() => {
    setSelectedColors([]);
  }, []);

  /**
   * **丢弃已经不存在的后缀勾选**（切源 / 切相册 / 重新扫描后）。
   *
   * 勾了 png 之后切到一个只有 jpg 的源：png 不在 `extensions` 里，下拉里也就没有它，
   * 于是用户**既看不到也取消不掉**这个勾选，而条目被筛成空——面板看起来"坏了"。
   * 这里在取数结束后把不存在的勾选剔掉（`loading` 期间不判：首帧 `files` 还是空的，
   * 那时剔等于把用户的勾选清空一次）。
   */
  useEffect(() => {
    if (loading) return;
    const available = new Set(extensions.map((facet) => facet.ext));
    setSelectedExtensions((prev) => {
      const kept = prev.filter((ext) => available.has(ext));
      return kept.length === prev.length ? prev : kept;
    });
  }, [extensions, loading]);

  /**
   * **后台标签冻结**：面板内容被同组别的标签盖住时不渲染条目容器（下面三个分支都带这个条件）。
   *
   * 判据只看 `isVisible`（= 本面板是所在组的**激活标签**）；**不能**加 `isActive`
   * ——那表示"本组也是当前聚焦的组"，用户点媒体源/相册时它会变 false，于是"点源不刷新、
   * 非得点一下媒体预览才显示"（实测缺陷，详见 `shared/panelForeground.ts` 的说明）。
   *
   * dockview 会把被盖住的标签组件留在 DOM 里（本面板还被设成 `renderer: "always"`，
   * 为的是切换 tab 不丢滚动位置），于是它会继续参与每一次选中变更的渲染、继续为离屏单元
   * 请求缩略图与解码波形——都是用户看不到的纯浪费。冻结后这部分成本只剩工具栏那一行；
   * 切回该标签时重新渲染（缩略图/波形都有共享缓存），滚动位置由模块级变量恢复。
   */
  const foreground = usePanelForeground(panelApi);
  /**
   * 体积单位制是**宿主设置**（全部设置 → 界面 → 其他设置 → 体积单位），元数据面板已在用；
   * 列表视图这里只**消费**同一份口径（`formatByteSize` + `resolveSizeUnit`），
   * **不**自带同名面板设置——两套单位解析必然漂移（`docs/spec/panel-standard.md` 第 5.3 节）。
   */
  const sizeUnit = resolveSizeUnit(useHostSettingValue(SETTING_KEYS.sizeUnit, panelApi));

  // 点标签切进本面板时把焦点交给根节点（唯一实现见 `shared/panelFocus.ts`，D220/D228）。
  usePanelFocusOnActivate(panelApi, rootRef);

  // 选中集与蓝图事件上报（`mediaPreviewSelection.ts`）：按拆分前的名字解构，
  // 好让条目容器与缩略图单元拿到的回调和原来一致。
  const {
    selectedCount,
    select: handleSelect,
    doubleClick: handleDoubleClick,
    dragStart: handleDragStart,
    ensureSelected,
    selectAll,
    clear,
  } = useMediaSelection(items, selectedExtensions);

  // 四类文件操作（删除选中 / 重命名 / 复制路径 / 重新分析，见 `mediaPreviewActions.ts`）。
  const actions = useMediaFileActions();

  // 右键菜单的开关状态与光标定位（见 `mediaPreviewMenu.tsx`）。
  const menu = useMediaContextMenu();

  // 预览图模式（网格 / 瀑布流共用同一容器引用）：恢复并跟踪滚动位置
  useEffect(() => {
    if (viewMode !== "thumb") return;
    const el = gridRef.current;
    if (!el) return;
    el.scrollTop = planScrollApply(
      thumbScroll,
      el.scrollHeight,
      el.clientHeight,
      !loading,
    );
    const onScroll = () => {
      onScrollEvent(thumbScroll, el.scrollTop, el.scrollHeight, el.clientHeight);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
    // `foreground`：后台冻结时容器不存在，切回前台后要重新挂监听并恢复滚动位置。
    //
    // `items.length` / `loading`：**后台翻页**下内容会一轮轮变长（缺陷 0018 P1-A）。
    // 只依赖"从无到有"这个布尔时，第一页到手就恢复一次、被夹住，之后内容再长也不再重试
    // → 深位置永远恢复不回去。带上这两个值，每翻到新内容就重试一次。
  }, [viewMode, view, foreground, app.repoId, items.length, loading]);

  // 列表模式：恢复并跟踪滚动位置
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = planScrollApply(
      nameScroll,
      el.scrollHeight,
      el.clientHeight,
      !loading,
    );
    const onScroll = () => {
      onScrollEvent(nameScroll, el.scrollTop, el.scrollHeight, el.clientHeight);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [viewMode, foreground, app.repoId, items.length, loading]);

  /**
   * 网格容器的**宽度与列数**（`ResizeObserver` 跟随面板尺寸变化）。
   *
   * 两个视图都要用：
   * - 瀑布流：列数（`masonryColumnCount`）；
   * - 平铺：**切行**用同一套列数公式——虚拟化必须知道"CSS 会排几列"，否则
   *   按错的列数切行会直接表现为行错位/留白。
   *
   * `foreground` 入依赖：后台冻结时容器不在 DOM 里、观察器也没跑，切回来要重新量一次
   * （否则隐藏期间面板被调整过尺寸，列数会是旧的）。
   */
  const [masonryColumns, setMasonryColumns] = useState(1);
  const [gridWidth, setGridWidth] = useState(0);
  /**
   * `ratioCache` 的版本号——**宽高比是异步量到的**，而瀑布流/自适应的行高由它推出。
   *
   * 面板把它读进 state 再放进 `useMemo` 依赖：量到新宽高比就重算行/列偏移。
   * 读法见下面的 `useEffect`（只在尺寸变化或重新挂载时同步一次）。
   */
  const [ratioVersion, setRatioVersion] = useState(getRatioCacheVersion);

  /**
   * 订阅宽高比变化：**量到新比例就重算行/列偏移**。
   *
   * 通知已在写入侧按帧合并（见 `setRatioCache`），这里只做一次 setState。
   * 用函数式更新读最新值，避免闭包读到旧版本号。
   */
  useEffect(() => {
    return subscribeRatioChange(() => setRatioVersion(getRatioCacheVersion()));
  }, []);
  useEffect(() => {
    if (viewMode !== "thumb") return;
    const el = gridRef.current;
    if (!el) return;
    const measure = () => {
      setGridWidth(el.clientWidth);
      setMasonryColumns(masonryColumnCount(el.clientWidth, imageSize, MASONRY_GAP));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [view, viewMode, foreground, imageSize, app.repoId, items.length > 0]);

  /**
   * 图片尺寸以 **CSS 变量**下发（`--mp-image-size`），三种视图各自消费：
   * 平铺 = `grid-template-columns`、瀑布流 = 列宽 `flex-basis`、自适应 = 缩略图**行高**。
   * 一处设置、三种排布同一口径，也就不会再出现"瀑布流比平铺宽一大截"。
   *
   * `--mp-tile-columns` 是**平铺虚拟化的前提**：列数由面板按同一公式算好下发，
   * CSS 与"我们按几列切行"必须一致（`repeat(auto-fill, …)` 的话 JS 无从得知列数）。
   */
  const containerStyle = useMemo(
    () =>
      ({
        "--mp-image-size": `${imageSize}px`,
        "--mp-tile-columns": String(Math.max(1, masonryColumns)),
      }) as CSSProperties,
    [imageSize, masonryColumns],
  );

  /** 分到各列的条目（保持从左到右的序号顺序；见 `distributeColumns` 的口径说明）。 */
  const columns = useMemo(
    () => distributeColumns(items, masonryColumns),
    [items, masonryColumns],
  );

  /**
   * **瀑布流的按列虚拟化**（缺陷 0018 P1-A 第 6 轮）。
   *
   * 瀑布流的"列"是**明确的**（固定列宽 `flex: 0 0 var(--mp-image-size)`），列内按序
   * 线性堆叠，因此每项的偏移可以由纯函数直接算出（`masonryColumnLayout`），
   * 不像自适应要复现 CSS 的 `flex-wrap` 断行。
   *
   * `ratioVersion` 在依赖里：宽高比是**异步**量到的（`<img>` 解码后写入 `ratioCache`），
   * 而行高由它推出——不重算的话列偏移会停在 `DEFAULT_CELL_RATIO` 的估计上，与单元实际
   * 高度错位。这是本视图虚拟化最容易踩的坑。
   */
  const masonry = useMemo(() => {
    void ratioVersion; // 量到新宽高比即重算（见上面说明）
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
        // 瀑布流是**逐格**行高：每个文件按自己的媒体类型判定要不要文件名行。
        showFileNameFor(item.file.media_type),
      ),
    );
    return {
      offsets: layout.offsets,
      heights: layout.heights,
      columnHeights: layout.columnHeights,
    };
  }, [columns, imageSize, showFileNameFor, view, viewMode, ratioVersion]);

  /**
   * 瀑布流容器的滚动窗口（按列虚拟化的输入）。
   *
   * 与平铺/列表不同，这里不用 `useVirtualizer`：瀑布流是 **N 列各自独立**的一维偏移，
   * 一次滚动要同时更新 N 个区间，直接跟踪 `scrollTop` / `clientHeight` 更简单。
   */
  const masonryWindow = useScrollWindow(gridRef, gridVersion);

  /** 每列当前要渲染的条目区间（`[start, end)`）。 */
  const masonryRanges = useMemo(
    () =>
      masonry.offsets.map((offsets, index) =>
        masonryVisibleRange(
          offsets,
          masonry.heights[index] ?? [],
          masonryWindow.scrollTop,
          masonryWindow.viewportHeight,
          // overscan 用"一屏高度的比例"而不是固定像素：单元高度随图片尺寸变化，
          // 固定像素在小尺寸下会多渲染好几屏。
          Math.max(200, masonryWindow.viewportHeight / 2),
        ),
      ),
    [masonry, masonryWindow],
  );

  /**
   * **自适应视图的行布局**（缺陷 0018 P1-A 第 6 轮，路线 2）。
   *
   * 断行与行高都由 JS 算（`adaptiveRowLayout`），但**行内宽度仍交给 CSS 分配**
   * （`.mp-cell` 的 `flex-grow` / `flex-basis` 按宽高比）——于是"逐行两端对齐"的观感
   * 一字不改，只是"谁和谁在同一行"由 JS 决定，虚拟化才有可能。
   *
   * `ratioVersion` 在依赖里：宽高比解码后断行结果与行高都会变（见 `setRatioCache`）。
   * `gridWidth` 在依赖里：容器宽度变了要重新断行。
   */
  const adaptive = useMemo(() => {
    void ratioVersion; // 解码到新宽高比即重新断行（见上面说明）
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
      // 每格除缩略图外的高度：文件名行 + 它与缩略图之间的 gap（不显示则为 0）。
      // **逐格给**：一行里可能混着图像 / 视频 / 音频，三类各有独立的文件名开关，
      // 纯函数会取该行最大值当行高（行内仍等高，两端对齐不破）。
      items.map((item) =>
        showFileNameFor(item.file.media_type) ? 4 + MEDIA_NAME_LINE_HEIGHT : 0,
      ),
    );
    return { rows: layout.rows, rowHeights: layout.rowHeights, ratios };
  }, [items, gridWidth, imageSize, showFileNameFor, view, viewMode, ratioVersion]);

  /** 自适应视图按**行高数组**虚拟化（行高逐行不同，但完全由纯函数给出，不测量）。 */
  const adaptiveVirtual = useVariableRowVirtualizer(
    gridRef,
    view === "adaptive" && viewMode === "thumb" ? adaptive.rowHeights : [],
    gridVersion,
    MEDIA_ADAPTIVE_GAP,
  );

  /**
   * **列表视图的虚拟化**（缺陷 0018 P1-A）。
   *
   * 行高不猜死：`useMeasuredRowVirtualizer` 渲染后用 `measureRef` 量回真实高度，
   * 首帧用 `listRowHeight()` 估计。这样字体度量、语言、系统缩放变化都不会让
   * "行号 × 行高"与实际布局错位。
   */
  const listVirtual = useMeasuredRowVirtualizer(
    listRef,
    viewMode === "name" ? items.length : 0,
    listRowHeight(),
    listVersion,
    MEDIA_LIST_ROW_GAP,
  );

  /**
   * **平铺视图的虚拟化**：一行 `列数` 个单元，行高是常量（缩略图方形 + 可选文件名），
   * 因此内容总高度 = `行数 × 行高`，不依赖测量、滚动条不会抖。
   *
   * 列数用与 CSS `repeat(var(--mp-tile-columns), …)` 相同的公式（`masonryColumnCount`），
   * 于是"CSS 排几列"与"我们按几列切行"永远一致——不一致会表现为行错位/留白。
   */
  const tilePerRow = masonryColumnCount(gridWidth, imageSize, MASONRY_GAP);
  const tileRows = useMemo(
    () => (view === "tile" && viewMode === "thumb" ? chunkRows(items, tilePerRow) : []),
    [items, tilePerRow, view, viewMode],
  );
  /**
   * 平铺视图的**逐行**行高。
   *
   * 文件名开关按媒体类型分项后，同一行可能混着"显示文件名"与"不显示"的条目
   * （图像 / 视频 / 音频各有独立开关），行高不再是一个常量：取该行**最大**值，
   * 于是 CSS 网格的自然行高与虚拟化的预测高度一致（不一致会表现为行错位/留白）。
   */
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

  const repoId = app.repoId;

  /**
   * 缩略图单元的 **`content-visibility: auto` 占位高度**（px，按文件算）。
   *
   * 自适应与瀑布流此前**显式关掉**了跳过渲染，因为样式表里写死的
   * `contain-intrinsic-size: auto 140px` 与它们"行高由宽高比推出"的真实高度无关，
   * 离屏单元塌成 140px 会让滚动高度随滚动变化（滚动条抖动、位置漂移）。
   *
   * 但根因是**占位值写错**，不是"跳过渲染不可用"：按当前视图算一个接近真实的值即可。
   * - 自适应：行高被 `--mp-row-max-factor: 2` 封顶、铺满一行时约等于图片尺寸；
   * - 瀑布流：**逐个文件**算——列宽 ÷ 该文件宽高比（宽高比取自 `ratioCache`，
   *   量过就精确；没量过按 1:1 占位，量完随 `ratio` 状态一起重算）；
   * - 平铺/列表：行高本来就固定，返回 `undefined` 沿用样式表缺省。
   */
  const cellIntrinsicHeight = useCallback(
    (file: FileItem): number | undefined => {
      const showName = showFileNameFor(file.media_type);
      if (view === "adaptive") return adaptiveCellIntrinsicHeight(imageSize, showName);
      if (view === "masonry") {
        const ratio = resolveRatio(file, getCachedRatio(file.id));
        return masonryCellHeight(imageSize, ratio, showName);
      }
      return undefined;
    },
    [view, imageSize, showFileNameFor],
  );

  /**
   * 每格缩略图这一档需要的**设备像素长边**（缺陷 0046：放大后不再糊）。
   *
   * 只有**图片**随"图片宽度 / 视图 / DPR"变化；视频首帧（后端固定 512 宽）与音频
   * 波形图都是单尺寸缓存，一律传首档——给它们传变化的值，只会让同一张图在
   * `thumbUrl` 的缓存里裂成多份、多发几次 IPC 却拿回同一个路径。
   *
   * `ratioVersion` 在依赖里：宽高比是 `<img>` 解码后才量到的，量到之前按 1:1 估算；
   * 量到后必须**按真实比例重新选档**——竖图的长边是高度、横图是宽度，差得远。
   */
  const dpr = useDevicePixelRatio();
  const thumbRequestSize = useCallback(
    (file: FileItem): number => {
      void ratioVersion;
      if (file.media_type !== "image") return THUMB_DIM_BASE;
      const ratio = resolveRatio(file, getCachedRatio(file.id));
      return thumbPixelSize(view, imageSize, ratio, dpr);
    },
    [view, imageSize, dpr, ratioVersion],
  );

  /**
   * 右键菜单：未选中项先单选，已选中则保持多选；
   * 在光标位置打开自定义上下文菜单。
   */
  const handleContextMenu = useCallback(
    (file: FileItem, e: ReactMouseEvent) => {
      ensureSelected(file);
      menu.open(file, e);
    },
    [ensureSelected, menu],
  );

  /**
   * 面板级快捷键（网格 / 瀑布流 / 列表共用）：Ctrl+A 全选、Esc 取消、Delete 删除选中。
   *
   * 挂在**面板根**而不是三个条目容器上：容器随视图切换卸载，根不会；而事件从条目冒泡上来，
   * 三个视图因此共用同一份处理器（挂两处会双触发——根与容器都在同一条冒泡路径上）。
   */
  const handlePanelKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        selectAll();
      } else if (e.key === "Escape") {
        clear();
      } else if (e.key === "Delete" && app.selectedIds.size > 0) {
        e.preventDefault();
        void actions.deleteSelected();
      }
    },
    [app, selectAll, clear, actions],
  );

  /** 点空白处取消选择（网格 / 瀑布流的容器本身，不含单元）。 */
  const handleContainerClick = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>) => {
      if (e.target === e.currentTarget) {
        clear();
        app.setSelectedFile(null);
      }
    },
    [app, clear],
  );

  /**
   * 传给缩略图单元的四个回调：全部收敛为**恒定引用**，`ThumbCell` 的 `memo` 才有意义
   * （见 `useStableCallback` 的说明——`app` 每次都换身份，直接传等于没有 memo）。
   */
  const cellSelect = useStableCallback(handleSelect);
  const cellDoubleClick = useStableCallback(handleDoubleClick);
  const cellDragStart = useStableCallback(handleDragStart);
  const cellContextMenu = useStableCallback(handleContextMenu);

  const renderCell = useCallback(
    (file: FileItem, url: string) => (
      <ThumbCell
        key={file.id}
        file={file}
        repoId={repoId ?? ""}
        url={url}
        selected={app.selectedIds.has(file.id)}
        showName={showFileNameFor(file.media_type)}
        intrinsicHeight={cellIntrinsicHeight(file)}
        thumbRequestSize={thumbRequestSize(file)}
        onSelect={cellSelect}
        onDoubleClick={cellDoubleClick}
        onDragStart={cellDragStart}
        onContextMenu={cellContextMenu}
        t={app.t}
      />
    ),
    [
      repoId,
      app.selectedIds,
      app.t,
      showFileNameFor,
      cellIntrinsicHeight,
      thumbRequestSize,
      cellSelect,
      cellDoubleClick,
      cellDragStart,
      cellContextMenu,
    ],
  );

  const handleDropOnFolder = useCallback(
    (folder: string | null, fileIds: string[], copy: boolean) => {
      if (!folderScope || !app.repoId || !app.sourceId || fileIds.length === 0) return;
      const targetPath =
        folder === null
          ? parentPrefix || undefined
          : scopePath
            ? `${scopePath}/${folder}`
            : folder;
      const op = copy ? api.fsopsCopy : api.fsopsMove;
      void op(app.repoId, fileIds, app.sourceId, targetPath)
        .then(() => {
          app.refresh();
        })
        .catch((err) => {
          app.status(errorTextOf(app.t, err), "error");
        });
    },
    [folderScope, app, parentPrefix, scopePath],
  );

  return (
    <div
      className="panel mp-panel"
      ref={rootRef}
      tabIndex={0}
      onKeyDown={handlePanelKeyDown}
    >
      <MediaPreviewToolbar
        previewMode={viewMode}
        extensions={extensions}
        selectedExtensions={selectedExtensions}
        onToggleExtension={handleToggleExtension}
        selectedColors={selectedColors}
        onToggleColor={handleToggleColor}
        onClearColors={handleClearColors}
        selectedCount={selectedCount}
        totalCount={items.length}
        loading={loading}
        view={view}
        imageSize={imageSize}
        sortKey={sortKey}
        sortDir={sortDir}
        onChooseView={chooseView}
        onChooseImageSize={chooseImageSize}
        onChooseSort={chooseSort}
        t={app.t}
      />

      {!repoId && <span className="placeholder">{app.t("common.pleaseOpenRepo")}</span>}

      {/* 子树分区：**文件之上**、工具条之下，上一级 + 卡片 + 一条横线（横线右端是勾选框）。
          既没有上一级、也没有子树时组件自己返回 `null`——连横线一起消失（用户口径：
          「如果无子文件夹，则显示原样，即无分隔线的样子」；D244 把表述统一成"子树"）。 */}
      {repoId && (
        <MediaPreviewFolders
          folders={visibleFolders}
          hasParent={albumCards ? albumParentId !== null : parentPrefix !== null}
          includeNested={showNestedFiles}
          onToggleNested={setShowNestedFiles}
          onOpen={openFolder}
          onOpenParent={openParentFolder}
          badgeTierOf={badgeTierOf}
          onDropFiles={folderScope && app.sourceId ? handleDropOnFolder : undefined}
          t={app.t}
        />
      )}

      {/* 三个条目容器都在**前台**才渲染（后台标签冻结，见 `foreground` 的说明）。 */}
      {repoId && foreground && viewMode === "thumb" && view === "masonry" && (
        <div
          className="mp-masonry"
          ref={gridContainerRef}
          style={containerStyle}
          onClick={handleContainerClick}
        >
          {items.length === 0 ? (
            <span className="placeholder">{app.t("media.noFiles")}</span>
          ) : (
            /* 瀑布流：**按列虚拟化**（缺陷 0018 P1-A 第 6 轮）。
               列宽固定 → 列内是线性偏移 → 每列只渲染滚动窗口内的条目。
               每列的高度由面板按累计值直接给出（`height`），于是容器总高 = 最高列，
               滚动条长度稳定；单元用 `position: absolute` + `translateY(偏移)` 定位，
               因此**不参与**列内的布局计算（不会与"我们算出的偏移"互相影响）。 */
            columns.map((column, index) => {
              const range = masonryRanges[index] ?? { start: 0, end: 0 };
              const offsets = masonry.offsets[index] ?? [];
              const start = range.start;
              return (
                <div
                  className="mp-masonry-col"
                  key={index}
                  style={{ height: masonry.columnHeights[index] ?? 0 }}
                >
                  {column.slice(start, range.end).map((item, i) => {
                    const at = start + i;
                    // 槽位**同时**拿到预测偏移与预测高度：位置与尺寸都由面板给出，
                    // 于是"图片还没解码"期间单元也精确占住它该占的那一块。
                    //
                    // 为什么必须给高度：宽高比是解码后才知道的，未解码时单元内容很矮
                    // （占位符），而下一个槽位已经按预测值定位——两者之间会出现一个
                    // 很大的空洞（实测瞬时 maxGap 达 259px），解码后又被填上，表现为
                    // 快速滚动时的**跳动**。给出高度后这一段窗口不再可见。
                    return (
                      <div
                        key={item.file.id}
                        className="mp-masonry-slot"
                        style={{
                          transform: `translateY(${offsets[at] ?? 0}px)`,
                          height: masonry.heights[index]?.[at] ?? undefined,
                        }}
                      >
                        {renderCell(item.file, item.url)}
                      </div>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
      )}

      {repoId && foreground && viewMode === "thumb" && view !== "masonry" && (
        <div
          className={`mp-grid ${mediaViewClass(view)}`}
          ref={gridContainerRef}
          style={containerStyle}
          onClick={handleContainerClick}
        >
          {items.length === 0 ? (
            <span className="placeholder">{app.t("media.noFiles")}</span>
          ) : view === "tile" ? (
            /* 平铺：按行虚拟化。行高是常量（缩略图方形 + 可选文件名），
               内容总高度 = 行数 × 行高，不依赖测量，滚动条不会抖。 */
            <div className="mp-virtual" style={{ height: tileVirtual.totalSize }}>
              {tileVirtual.rows.map((row) => (
                <div
                  key={row.index}
                  className="mp-virtual-row mp-virtual-grid"
                  style={{ transform: `translateY(${row.start}px)`, height: row.size }}
                >
                  {(tileRows[row.index] ?? []).map(({ file, url }) => renderCell(file, url))}
                </div>
              ))}
            </div>
          ) : (
            /* 自适应：**按行虚拟化**（缺陷 0018 P1-A 第 6 轮，路线 2）。
               断行与行高由 JS 算（`adaptiveRowLayout`），行内宽度仍交给 CSS
               （`.mp-cell` 的 `flex-grow` / `flex-basis` 按宽高比）——于是"逐行两端对齐"
               的观感一字不改，只是"谁和谁在同一行"由 JS 决定，虚拟化才有可能。

               行容器是 **flex 行**：行内各格等高（行高由 JS 下发），每行左右都顶到面板
               两边（被封顶的稀疏行由 `justify-content: center` 居中）。 */
            <div className="mp-virtual" style={{ height: adaptiveVirtual.totalSize }}>
              {adaptiveVirtual.rows.map((row) => (
                <div
                  key={row.index}
                  className="mp-virtual-row mp-virtual-adaptive"
                  style={{ transform: `translateY(${row.start}px)`, height: row.size }}
                >
                  {(adaptive.rows[row.index] ?? []).map((itemIndex) => {
                    const item = items[itemIndex];
                    return item ? renderCell(item.file, item.url) : null;
                  })}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {repoId && foreground && viewMode === "name" && (
        <div
          className="mp-list"
          ref={listContainerRef}
        >
          {items.length === 0 ? (
            <span className="placeholder">{app.t("media.noFiles")}</span>
          ) : (
            /* 列表：按行虚拟化。行高由文字度量决定，渲染后**测量**回真实高度
               （`measureRef`），因此不把字体行高猜死。 */
            <div className="mp-virtual" style={{ height: listVirtual.totalSize }}>
              {listVirtual.rows.map((row) => {
                const item = items[row.index];
                if (!item) return null;
                const { file } = item;
                return (
                  <div
                    key={file.id}
                    ref={listVirtual.measureRef}
                    // `data-index` 是 `measureElement` 的**必需属性**：虚拟化库靠它把
                    // 被测量的 DOM 节点反查回行号（`indexFromElement` 读的就是这个属性）。
                    // 少了它 `indexFromElement` 返回 -1、`isIndexInRange(-1)` 为假，
                    // 测量被**整条跳过**（元素连观察都不会被观察），行高永远是首帧估计值
                    // ——"测量行高"这个设计就完全失效了。库会在控制台打
                    // `Missing attribute name 'data-index={index}'`。
                    data-index={row.index}
                    className="mp-virtual-row mp-virtual-list"
                    style={{ transform: `translateY(${row.start}px)` }}
                  >
                    <button
                      className={`mp-row ${
                        app.selectedIds.has(file.id) ? "selected" : ""
                      }`}
                      draggable
                      onClick={(e) =>
                        handleSelect(file, {
                          shift: e.shiftKey,
                          ctrl: e.ctrlKey || e.metaKey,
                        })
                      }
                      onDoubleClick={() => handleDoubleClick(file)}
                      onDragStart={(e) => handleDragStart(file, e)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        handleContextMenu(file, e);
                      }}
                    >
                      <span className={`mp-badge ${file.media_type}`}>
                        {file.media_type}
                      </span>
                      <span className="mp-row-name">{file.relative_path}</span>
                      {/* 体积走**宿主设置**的体积单位（二进制 KiB/MiB/GiB ↔ 十进制 KB/MB/GB），
                          与元数据面板同一份格式化函数；此前这里直接印裸字节数。 */}
                      <span className="mp-row-size">{formatByteSize(file.size, sizeUnit)}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 右键上下文菜单（开关与菜单项见 `mediaPreviewMenu.tsx`） */}
      {menu.target && (
        <MediaContextMenu
          target={menu.target}
          selectedCount={selectedCount}
          actions={actions}
          onClose={menu.close}
          t={app.t}
        />
      )}
    </div>
  );
}
