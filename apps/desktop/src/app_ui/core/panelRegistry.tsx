/**
 * 面板注册表 — 面板 id / 标题 / 渲染函数，供 dockview 与菜单共用。
 *
 * **内置 17 个面板**的组件表在 `PANEL_DEFS`（行为与 RFC 0010 之前完全一致）；
 * **插件注册的面板**（`docs/spec/panel-standard.md`）走 `allPanelDefs()` 的动态路径：
 * 宿主按注册表里的声明生成面板项，内部 UI 仍由控件 schema 与宿主白名单决定
 * （`docs/spec/control-standard.md`），插件不得创建自由 React 组件（D44/RFC 0010 决策 2）。
 */

import { lazy, Suspense, useMemo, useSyncExternalStore, type FC, type JSX } from "react";
import type { IDockviewPanelProps } from "dockview-react";

import {
  BUILTIN_PANEL_SPECS,
  panelsRevision,
  pluginRegisteredPanels,
  subscribePanels,
  type BuiltinPanelId,
  type PanelSpec,
} from "@hamster-pouch/config";

import type { Translate, TranslationKey } from "../i18n";
import { AlbumPanel } from "../panels/AlbumPanel";
import { MediaPreviewPanel } from "../panels/MediaPreviewPanel";
import { MetadataPanel } from "../panels/MetadataPanel";
import { RepoPanel } from "../panels/RepoPanel";
import { SourcePanel } from "../panels/SourcePanel";
import { TagRatingPanel } from "../panels/TagRatingPanel";
import { ViewerPanel } from "../panels/ViewerPanel";

// 非首屏面板按需代码分割（降低启动包体与初始解析内存，完全兼容 dockview-react 与 check:panels）。
const AiAssistantPanel = lazy(() =>
  import("../panels/AiAssistantPanel").then((m) => ({ default: m.AiAssistantPanel })),
);
const BlueprintPanel = lazy(() =>
  import("../panels/BlueprintPanel").then((m) => ({ default: m.BlueprintPanel })),
);
const BookPreviewPanel = lazy(() =>
  import("../panels/bookpreview/BookPreviewPanel").then((m) => ({ default: m.BookPreviewPanel })),
);
const BookProfilePanel = lazy(() =>
  import("../panels/bookprofile/BookProfilePanel").then((m) => ({ default: m.BookProfilePanel })),
);
const BookReaderPanel = lazy(() =>
  import("../panels/bookreader/BookReaderPanel").then((m) => ({ default: m.BookReaderPanel })),
);
const ColorPanel = lazy(() =>
  import("../panels/ColorPanel").then((m) => ({ default: m.ColorPanel })),
);
const ImageViewerPanel = lazy(() =>
  import("../panels/imageviewer/ImageViewerPanel").then((m) => ({ default: m.ImageViewerPanel })),
);
const MangaPreviewPanel = lazy(() =>
  import("../panels/mangapreview/MangaPreviewPanel").then((m) => ({ default: m.MangaPreviewPanel })),
);
const MangaProfilePanel = lazy(() =>
  import("../panels/mangaprofile/MangaProfilePanel").then((m) => ({ default: m.MangaProfilePanel })),
);
const MangaReaderPanel = lazy(() =>
  import("../panels/mangareader/MangaReaderPanel").then((m) => ({ default: m.MangaReaderPanel })),
);
const MediaPlayerPanel = lazy(() =>
  import("../panels/MediaPlayerPanel").then((m) => ({ default: m.MediaPlayerPanel })),
);
const MusicPlayerPanel = lazy(() =>
  import("../panels/MusicPlayerPanel").then((m) => ({ default: m.MusicPlayerPanel })),
);
const MusicPreviewPanel = lazy(() =>
  import("../panels/musicpreview/MusicPreviewPanel").then((m) => ({ default: m.MusicPreviewPanel })),
);
const PluginPanel = lazy(() =>
  import("../panels/PluginPanel").then((m) => ({ default: m.PluginPanel })),
);
const PluginPanelHost = lazy(() =>
  import("../panels/PluginPanelHost").then((m) => ({ default: m.PluginPanelHost })),
);
const ProgramPreviewPanel = lazy(() =>
  import("../panels/programpreview/ProgramPreviewPanel").then((m) => ({
    default: m.ProgramPreviewPanel,
  })),
);
const ProgramProfilePanel = lazy(() =>
  import("../panels/programprofile/ProgramProfilePanel").then((m) => ({
    default: m.ProgramProfilePanel,
  })),
);
const StatsPanel = lazy(() =>
  import("../panels/stats/StatsPanel").then((m) => ({ default: m.StatsPanel })),
);
const TagTablePanel = lazy(() =>
  import("../panels/TagTablePanel").then((m) => ({ default: m.TagTablePanel })),
);
const TaskPanel = lazy(() =>
  import("../panels/TaskPanel").then((m) => ({ default: m.TaskPanel })),
);

/**
 * 面板渲染所需的 dockview 运行时信息。
 *
 * 需要「自己是不是当前激活标签」的面板（如媒体播放器：原生渲染子窗口必须随面板
 * 显隐）不能只靠 React 挂载/卸载判断——dockview 会把非激活标签的组件继续留在 DOM
 * 里，`useEffect` 的清理函数因此不会执行。
 */
export interface PanelRenderCtx {
  /** dockview 面板 API（订阅 `onDidActiveChange` 等）。 */
  api: IDockviewPanelProps["api"];
}

export interface PanelDef {
  id: string;
  titleKey: TranslationKey;
  render: (ctx: PanelRenderCtx) => JSX.Element;
}

/**
 * 内置面板的**渲染函数表**：键是面板 id，值是"怎么渲染"。
 *
 * 面板的 **id / titleKey 不在这里抄**——它们只由 `packages/config/src/panels.ts` 的
 * `BUILTIN_PANEL_SPECS` 提供（唯一真值），本表只补"渲染体是什么"。`Record<BuiltinPanelId, …>`
 * 是**穷尽**的：注册表新增一个内置面板而这里忘了补渲染体，`tsc` 直接报缺键。
 *
 * 需要 dockview 面板 API 的面板多传 `ctx.api`（用于"自己是不是当前激活标签"，
 * 面板设置热加载的第 4 条触发源，以及"退出阅读"这类要关闭自己的动作）。
 */
const RENDERERS: Record<BuiltinPanelId, (ctx: PanelRenderCtx) => JSX.Element> = {
  repo: () => <RepoPanel />,
  sources: () => <SourcePanel />,
  albums: () => <AlbumPanel />,
  // 媒体预览需要 dockview 面板 API：面板设置（缺省视图/排序）的第 4 条热加载触发源
  // 「面板从后台标签回到前台时补读一次」靠它可达（与 `viewer` 同款）。
  media: (ctx) => <MediaPreviewPanel api={ctx.api} />,
  // 图书预览持有面板设置（`bookpreview.view` / `coverSize`），需要激活状态凑齐四条热加载触发源；
  // 同时它是"后台标签冻结"的使用者（不显示就不为看不见的书取封面）。
  bookpreview: (ctx) => <BookPreviewPanel api={ctx.api} />,
  // 查看器持有面板设置（`viewer.infoBarEnabled`），需要激活状态才凑齐四条热加载触发源。
  viewer: (ctx) => <ViewerPanel api={ctx.api} />,
  // 图书阅读器持有面板设置（`bookreader.*` 的 12 项阅读选项）：既需要激活状态凑齐
  // 四条热加载触发源，也需要面板 API 实现「退出阅读」（关闭本面板）。
  bookreader: (ctx) => <BookReaderPanel api={ctx.api} />,
  imageviewer: (ctx) => <ImageViewerPanel api={ctx.api} />,
  // 元数据面板消费宿主设置（体积单位 / 日期格式），同样需要激活状态凑齐四条热加载触发源。
  metadata: (ctx) => <MetadataPanel api={ctx.api} />,
  tags: () => <TagRatingPanel />,
  tagtable: () => <TagTablePanel />,
  // 色彩参考持有面板设置（`color.valueFormat`），同样需要激活状态才凑齐四条热加载触发源。
  color: (ctx) => <ColorPanel api={ctx.api} />,
  // 媒体播放器（视频）持有面板设置（`player.volume` / `autoPauseOnTabSwitch`），
  // 需要激活状态凑齐四条热加载触发源。
  player: (ctx) => <MediaPlayerPanel api={ctx.api} />,
  // 音乐预览面板：默认视图为 1:1 正方形封面卡片，联动音乐播放器。
  musicpreview: (ctx) => <MusicPreviewPanel api={ctx.api} />,
  // 音乐播放器（D166）：**独立面板**，同样持有自己的面板设置（样式 / 音量 / 自动暂停）。
  music: (ctx) => <MusicPlayerPanel api={ctx.api} />,
  // 程序预览（D262）：持有面板设置（视图 / 图标尺寸 / 显示名 / 排序），需要激活状态
  // 凑齐四条热加载触发源；返回 `ctx.api` 与媒体预览同款。
  programpreview: (ctx) => <ProgramPreviewPanel api={ctx.api} />,
  // 程序档案（D262）：持有面板设置（样式 / 统计开关），同样需要激活状态。
  programprofile: (ctx) => <ProgramProfilePanel api={ctx.api} />,
  mangapreview: (ctx) => <MangaPreviewPanel api={ctx.api} />,
  mangaprofile: () => <MangaProfilePanel />,
  mangareader: (ctx) => <MangaReaderPanel api={ctx.api} />,
  bookprofile: () => <BookProfilePanel />,
  stats: (ctx) => <StatsPanel api={ctx.api} />,
  tasks: () => <TaskPanel />,
  plugins: () => <PluginPanel />,
  // 蓝图（D228）：把键盘焦点交给画布——Delete / Backspace 删节点挂在画布上。
  blueprint: (ctx) => <BlueprintPanel api={ctx.api} />,
  aiassistant: (ctx) => <AiAssistantPanel api={ctx.api} />,
};

/**
 * 宿主内置 17 个面板（顺序与 `PANEL_IDS` 一致）。
 *
 * 由注册表 `map` 出来，而不是 17 条字面量——否则 `id` / `titleKey` 会在
 * `panels.ts` 与本文件各存一份，改一边不会有任何门禁变红（D184）。
 */
export const PANEL_DEFS: PanelDef[] = BUILTIN_PANEL_SPECS.map((spec) => ({
  id: spec.id,
  titleKey: spec.titleKey as TranslationKey,
  // `BUILTIN_PANEL_SPECS` 的元素类型是 `PanelSpec`（id 为 string），而渲染表按切片的
  // `BuiltinPanelId` 建键——这里靠注册表自身的完整性（id ∈ PANEL_IDS，见 check:panels）收口。
  render: RENDERERS[spec.id as BuiltinPanelId],
}));

/**
 * 插件面板 → 面板项：渲染体是宿主侧的**受控宿主组件**（不是插件代码）。
 *
 * `title_key` 来自插件的语言资源，宿主 i18n 里没有该键时 `t()` 原样返回键名
 * （不静默变成空白，也不内联文案）。
 */
function pluginPanelDef(spec: PanelSpec): PanelDef {
  return {
    id: spec.id,
    titleKey: spec.titleKey as TranslationKey,
    render: () => <PluginPanelHost panelId={spec.id} />,
  };
}

/** 全部面板项（内置 17 个 + 当前已注册的插件面板）。 */
export function allPanelDefs(): PanelDef[] {
  const pluginSpecs = pluginRegisteredPanels();
  return pluginSpecs.length === 0
    ? PANEL_DEFS
    : [...PANEL_DEFS, ...pluginSpecs.map(pluginPanelDef)];
}

/** 全部面板项（React 订阅版：插件注册表变化时自动重渲染）。 */
export function useAllPanelDefs(): PanelDef[] {
  const revision = useSyncExternalStore(subscribePanels, panelsRevision, panelsRevision);
  // `revision` 是唯一依赖：注册表变化即重建面板项清单。
  return useMemo(() => allPanelDefs(), [revision]);
}

/** 面板标题键（未注册返回 `undefined`）。 */
function titleKeyOf(id: string): TranslationKey | undefined {
  const def = allPanelDefs().find((p) => p.id === id);
  return def?.titleKey;
}

export function panelTitle(id: string, t: Translate): string {
  const key = titleKeyOf(id);
  return key ? t(key) : id;
}

/** 面板渲染（无 dockview 上下文；供独立窗口 `SinglePanelHost` 等宿主使用）。 */
export function panelRender(id: string, ctx: PanelRenderCtx): JSX.Element | null {
  const def = allPanelDefs().find((p) => p.id === id);
  return def ? <Suspense fallback={null}>{def.render(ctx)}</Suspense> : null;
}

/** dockview 组件表（内置 17 个；与 `PANEL_DEFS` 一一对应）。 */
export const DOCK_COMPONENTS: Record<string, FC<IDockviewPanelProps>> = buildComponents(
  PANEL_DEFS,
);

/** dockview 组件表（React 订阅版：含插件面板项）。 */
export function useDockComponents(): Record<string, FC<IDockviewPanelProps>> {
  const defs = useAllPanelDefs();
  return useMemo(() => buildComponents(defs), [defs]);
}

function buildComponents(defs: PanelDef[]): Record<string, FC<IDockviewPanelProps>> {
  return Object.fromEntries(
    defs.map((def) => {
      // dockview 把面板 API 交给组件；这里透传给 `render`，让需要感知
      // 「自己是不是当前激活标签」的面板（媒体播放器）能正确显隐原生子窗口。
      const Component: FC<IDockviewPanelProps> = (props) => (
        <div className="hp-panel-shell" data-panel-id={def.id}>
          <Suspense fallback={null}>{def.render({ api: props.api })}</Suspense>
        </div>
      );
      Component.displayName = `DockPanel_${def.id}`;
      return [def.id, Component];
    }),
  );
}
