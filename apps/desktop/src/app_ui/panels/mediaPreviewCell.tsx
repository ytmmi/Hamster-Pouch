/**
 * 已**显式预热**过缩略图的 fileId。
 *
 * 为什么需要显式预热，而不是"设了 `<img src>` 浏览器就会取"：`.mp-cell` 带
 * `content-visibility: auto`（样式表的基础规则），**被跳过渲染的单元里的 `<img>` 不会触发取图**。
 * 而虚拟窗口里除视口之外的那一圈（overscan 带）正是最容易被跳过的地方——
 * 于是"取图时机"又落回浏览器的渲染启发式，不再等于那条对称窗口，
 * 表现为方向性差异（用户 2026-10-07 报的"向上不预加载"）。
 *
 * 这里用 `new Image()` 主动取一次，把取图与"该单元是否被渲染"解耦：
 * 只要单元**挂载**（= 在对称窗口内）就取，两个方向完全一致。
 * 结果进浏览器缓存，随后 `<img src>` 直接命中，不重复下载。
 *
 * 用**模块级** Set 而不是组件内的 ref：单元会随滚动反复卸载/重挂，
 * 组件级记录会随之丢失并重复预热。
 */
const warmedThumbs = new Set<string>();
const WARMED_THUMBS_MAX = 400;

/**
 * 媒体预览面板：**缩略图单元**（含音频波形、缩略图加载与宽高比测量）。
 *
 * 从 `MediaPreviewPanel.tsx` 拆出来的（单文件 1200 行硬上限，`pnpm check:line-count`）：
 * 单元的职责只有两件事——取缩略图（音频那份即波形图）、量宽高比。
 *
 * ## 缩略图（图片/视频/音频）：**挂载即预热**
 *
 * 本面板三种视图（平铺 / 自适应 / 瀑布流）都已按行/列**虚拟化**（缺陷 0018 P1-A），
 * 因此"被挂载" ⟺ "在虚拟化窗口内"。窗口以 `scrollTop` 为中心、**上下同余量**
 * （`masonryVisibleRange` 的 `overscan` 上下各一份；行虚拟化同理），
 * 所以窗口**就是**一条对称的预加载带：在这里就把缩略图取回来，滚到该单元时已经就位。
 *
 * 此前这条链路上有两道**多余且会破坏对称性**的闸门，现均已移除：
 *
 * 1. 共享 `IntersectionObserver`（`rootMargin: "200px"`）把请求推迟到"真的进入视口"
 *    ——那是**虚拟化之前**（全量渲染）的做法；
 * 2. `<img loading="lazy">` 又交给浏览器的懒加载启发式。
 *
 * 并且补上**显式预热**（`warmedThumbs` + `new Image()`）：`.mp-cell` 的
 * `content-visibility: auto` 会让被跳过渲染的单元不触发 `<img>` 取图，而 overscan 带
 * 恰恰最容易被跳过——不显式预热的话，取图时机仍不等于那条对称窗口。
 *
 * ## 音频：波形图也是"一张缩略图"，**同一道闸门一并移除**
 *
 * 2026-10-17（D115）：波形改由**后端**生成（`thumb.get` → ffmpeg `showwavespic`），
 * 前端只是 `<img src>`。因此音频不再有"解码"这件事——此前那道共享
 * `IntersectionObserver`（"等真的可见才 `decodeAudioData`"）失去了存在理由：
 * 它保护的是**实打实的 CPU 解码**，而现在取回的只是缓存里的一张 PNG
 * （与图片缩略图同一条 `thumbUrl.ts` 缓存）。于是**本模块不再有任何观察器**，
 * 三种媒体类型走完全同一条"挂载即预热"路径——这才是对称窗口该有的样子。
 *
 * 缩略图 URL 走 `shared/thumbUrl.ts` 的**共享**缓存与请求去重（图像查看器胶片栏、
 * 查看器音频舞台、播放器波形同源）；宽高比走共享的 `shared/ratioCache`（两个面板同一份）。
 *
 * 三种视图的差异**只在容器与样式表上**（`.mp-view-tile` / `.mp-view-adaptive` /
 * `.mp-masonry`）：本组件只额外下发一个宽高比变量 `--mp-cell-ratio`——**只有自适应会消费它**
 * （`flex-grow` / `flex-basis` 按宽高比分配行内宽度，`aspect-ratio` 由它推出缩略图高度），
 * 另外两个视图不设相关规则，因此同一个变量在那里是惰性的。
 */

import { memo, useEffect, useRef, useState, type JSX } from "react";
import type { CSSProperties, DragEvent, MouseEvent as ReactMouseEvent } from "react";

import { AudioWaveform } from "../shared/AudioWaveform";
import { peekThumbUrl, resolveThumbUrl } from "../shared/thumbUrl";
import { thumbBucket } from "../shared/thumbSize";
import { registerRepoCacheCleaner } from "../shared/urlCache";

registerRepoCacheCleaner(() => {
  warmedThumbs.clear();
});
import { getCachedRatio, ratioCacheVersion, setCachedRatio, subscribeRatioChange as subscribeRatioWrites } from "../shared/ratioCache";
import type { Translate } from "../i18n";
import type { FileItem } from "../shared/types";
import {
  AUDIO_CARD_RATIO,
  fileName,
  imageRatio,
  resolveRatio,
} from "./mediaPreviewView";
import { masonryCellHeight } from "./mediaPreviewVirtual";
import { useProgramIcons } from "./useProgramIcons";
import { TextCover } from "./programpreview/ProgramIcon";

/**
 * 宽高比的**写入与合并通知**（缓存本体在 `../shared/ratioCache`，D206）。
 *
 * 为什么这里还有一层：自适应视图的"逐行两端对齐"与瀑布流的行高都由宽高比推出，
 * 而宽高比是**异步**到来的（`<img>` 解码后）。一次滚动会同时解码几十张，5 万张的库
 * 整个浏览过程会解码上万张——若每次写入都通知，面板就要重算上万次布局（每次
 * O(条目数)），把虚拟化省下的成本又花回去。因此**同一帧内的多次写入只通知一次**。
 *
 * 缓存本体与写入纪律在共享模块里：同一张图的宽高比不再由两个面板各量一次、各存一份
 *（图像查看器的胶片栏读的就是这一份）。
 */
const mergedListeners = new Set<() => void>();
let ratioNotifyScheduled = false;

// 订阅**共享缓存的写入**，合并成每帧一次通知。用微任务而不是 rAF：布局重算本身不依赖
// 绘制时机，越早合并完越好；且 rAF 在后台标签会暂停，导致面板切回前台时布局仍是旧的。
subscribeRatioWrites(() => {
  if (ratioNotifyScheduled) return;
  ratioNotifyScheduled = true;
  queueMicrotask(() => {
    ratioNotifyScheduled = false;
    for (const listener of [...mergedListeners]) listener();
  });
});

/** 当前版本号（面板放进依赖数组用）。 */
export function getRatioCacheVersion(): number {
  return ratioCacheVersion();
}

/** 订阅宽高比变化（**已按帧合并**）；返回退订函数。 */
export function subscribeRatioChange(listener: () => void): () => void {
  mergedListeners.add(listener);
  return () => {
    mergedListeners.delete(listener);
  };
}

/** 写入一个量到的宽高比（**唯一的写入口**；校验 / 版本号 / 通知都在共享模块里）。 */
export function setRatioCache(fileId: string, ratio: number): void {
  setCachedRatio(fileId, ratio);
}

/**
 * 缩略图单元。
 *
 * **用 `memo` 包住**：一屏可能有 300 个单元，而"选中项变化"是最高频的交互——不 memo 的话
 * 每点一下就重渲 300 个组件。要让 memo 真正生效，**父级传下来的 props 必须稳定**：
 * 面板侧把回调收敛为恒定引用（`useStableCallback`），`file` 来自稳定的 memo 列表，
 * 于是选中变化只重渲 `selected` 真的变了的那一两格。
 */
export const ThumbCell = memo(function ThumbCell({
  file,
  repoId,
  url,
  selected,
  showName,
  onSelect,
  onDoubleClick,
  onDragStart,
  onContextMenu,
  t,
  intrinsicHeight,
  thumbRequestSize,
}: {
  file: FileItem;
  repoId: string;
  url: string;
  selected: boolean;
  /**
   * 是否显示缩略图下的文件名。
   *
   * 由面板按**媒体类型**算好再传进来（面板设置 `showFileName` 是总开关，
   * `showImageFileName` / `showVideoFileName` / `showAudioFileName` 各自独立）；
   * 关掉就只剩图，行更干净。
   */
  showName: boolean;
  onSelect: (file: FileItem, mods: { shift: boolean; ctrl: boolean }) => void;
  /** 双击：**以文件为参数**（由单元内部传回），这样父级可以传一个恒定引用的回调。 */
  onDoubleClick: (file: FileItem) => void;
  /** 拖拽起始：父级负责写入 dataTransfer 载荷并按需更新选中集。 */
  onDragStart: (file: FileItem, e: DragEvent) => void;
  /** 右键菜单：父级负责定位、选中和渲染菜单。 */
  onContextMenu: (file: FileItem, e: ReactMouseEvent) => void;
  /** 翻译函数（供占位/降级文案使用）。 */
  t: Translate;
  /**
   * `content-visibility: auto` 的占位高度（px）——**跳过渲染时**该单元在滚动中占多高。
   *
   * 样式表里写死的 `contain-intrinsic-size: auto 140px` 对"行高由宽高比推出"的视图
   * 是错的（自适应/瀑布流的真实高度与 140 无关），跳过渲染会让滚动高度随滚动变化
   * ——滚动条抖动、位置漂移。这是那两个视图此前**显式关掉** `content-visibility` 的原因。
   * 由面板按当前视图算一个**接近真实**的值下发，就可以把跳过渲染打开。
   */
  intrinsicHeight?: number;
  /**
   * 本单元这一档需要的**设备像素长边**（px，缺陷 0046：自适应分辨率）。
   *
   * 面板按"图片宽度 × 视图倍率 × 设备像素比"算好（见 `thumbPixelSize`），
   * 后端再向上吸附到档梯（320 / 480 / 640 / 960 / 1280）生成或命中缓存。
   * 值变化（拖图片宽度滑条、换到 DPR 不同的屏幕）会让本单元**按新档重新取图**；
   * 旧图留在界面上直到新图解析完成，不会先闪成占位。
   */
  thumbRequestSize: number;
}): JSX.Element {
  const cellRef = useRef<HTMLButtonElement>(null);
  /** 宽高比：缓存优先；音频没有宽高比，用固定卡片比例（否则是一张方块）。 */
  const [ratio, setRatio] = useState<number>(() =>
    file.media_type === "audio"
      ? AUDIO_CARD_RATIO
      : resolveRatio(file, getCachedRatio(file.id)),
  );

  /**
   * 需要取缩略图的三种媒体类型——**包含音频**（2026-10-17 / D115）。
   *
   * 音频那一格显示的是后端的**波形图 PNG**（`thumb.get` → ffmpeg `showwavespic`），
   * 因此它与图片/视频走**完全同一条**取图路径：同一个 `thumbUrl.ts` 缓存、
   * 同一道"挂载即预热"闸门、同一个 `<img>`。此前音频是唯一的例外（懒加载 +
   * `decodeAudioData`），那条例外随波形改由后端生成而消失。
   */
  const needsThumb =
    file.media_type === "image" || file.media_type === "video" || file.media_type === "audio";
  /**
   * 程序行的图标（D272 / 规划 §15.8.6 A2）。
   *
   * **只在程序行上取**（其余媒体类型恒 `undefined`，这个钩子对它们完全惰性）。
   * 走 `useProgramIcons` 的**进程内缓存**：程序预览里每个格子自己取一次可行（90+ 量级），
   * 相册里一次几百个程序行就不可行——必须有共享缓存与请求去重。
   *
   * 失败 / 取不到图标时 `iconUrl` 恒 `undefined`，下面画 `TextCover`
   * （**复用** `ProgramIcon.tsx` 导出的那一个，不复制一份）。
   */
  const iconUrl = useProgramIcons(repoId, file.media_type === "program" ? file.id : "");
  // undefined=尚未请求；null=请求了但不可用；string=已就绪（同步读缓存消除滚动复挂白闪）
  const [thumbUrl, setThumbUrl] = useState<string | null | undefined>(() =>
    needsThumb ? peekThumbUrl(repoId, file.id, thumbRequestSize) : undefined,
  );

  // 缩略图（图片 / 视频 / **音频波形图**）：**挂载即预热**。
  //
  // 三种视图都已按行/列虚拟化，"被挂载" ⟺ "在虚拟化窗口内"（窗口以 scrollTop 为中心、
  // 上下同余量），窗口**就是**预加载带。在这里就把图取回来，滚到该单元时已经就位；
  // 不再等观察器回调、也不交给 `<img loading="lazy">` 的启发式（那会让取图时机不再对称）。
  //
  // 请求走 `thumbUrl.ts` 的模块级缓存 + in-flight 去重，重复挂载不会重复发命令；
  // **请求带尺寸档**（缺陷 0046）：放大图片宽度后要按新档重新取图，否则一直是第一档的糊图。
  useEffect(() => {
    if (!needsThumb) return;
    let cancelled = false;
    void resolveThumbUrl(repoId, file.id, thumbRequestSize).then((resolved) => {
      if (cancelled) return;
      setThumbUrl((prev) => (prev === resolved ? prev : resolved));
      // **显式预热**：`.mp-cell` 的 `content-visibility: auto` 会让被跳过渲染的单元
      // 不触发 `<img>` 取图，而 overscan 带恰恰最容易被跳过——只设 `src` 不够，
      // 取图时机仍会落回渲染启发式（正是"向上不预加载"的来源）。
      // 用 `new Image()` 主动取一次，把取图与"该单元是否被渲染"解耦。
      // 预热键**带仓库与档位**：防止跨库污染，且换档后要再预热一次。
      const warmKey = `${repoId}/${file.id}@${thumbBucket(thumbRequestSize)}`;
      if (resolved && !warmedThumbs.has(warmKey)) {
        warmedThumbs.add(warmKey);
        if (warmedThumbs.size > WARMED_THUMBS_MAX) {
          const oldest = warmedThumbs.values().next().value;
          if (oldest !== undefined) warmedThumbs.delete(oldest);
        }
        const image = new Image();
        image.decoding = "async";
        image.src = resolved;
        // 不持有引用：结果交由浏览器缓存管理，随后 `<img src>` 直接命中。
      }
    });
    return () => {
      cancelled = true;
    };
  }, [needsThumb, repoId, file.id, thumbRequestSize]);

  return (
    <button
      ref={cellRef}
      className={`mp-cell ${selected ? "selected" : ""}`}
      style={
        {
          "--mp-cell-ratio": String(ratio),
          // 跳过渲染时的占位高度：由面板按当前视图给出**接近真实**的值
          // （自适应 = 图片尺寸、瀑布流 = 按宽高比算出的单元高）。不传就沿用样式表缺省。
          //
          // 带 `auto` 关键字：该单元一旦被渲染过，浏览器会记住它的真实尺寸并在再次
          // 跳过渲染时优先使用——滚动回去时占位高度是**量到的真值**，越滚越准。
          ...(intrinsicHeight
            ? { containIntrinsicBlockSize: `auto ${intrinsicHeight}px` }
            : {}),
        } as CSSProperties
      }
      draggable
      onClick={(e) =>
        onSelect(file, { shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey })
      }
      onDoubleClick={() => onDoubleClick(file)}
      onDragStart={(e) => onDragStart(file, e)}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu(file, e);
      }}
      title={file.relative_path}
    >
      <div className="mp-thumb">
        {!url ? (
          <span className="mp-fallback">{t("media.noPath")}</span>
        ) : file.media_type === "program" ? (
          /* 程序行：不再落到 `mp-thumb-placeholder` 的「program」三个灰字（D272）。
             取到图标画图标，取不到 / 加载期画**文字封面**（复用 `ProgramIcon.tsx`
             导出的 `TextCover`——不复制一份，否则两处的色相算法会各自漂移）。 */
          iconUrl !== undefined ? (
            <img className="mp-program-icon" src={iconUrl} alt="" decoding="async" draggable={false} />
          ) : (
            <TextCover name={fileName(file.relative_path)} size={96} />
          )
        ) : file.media_type === "audio" ? (
          /* 音频：**后端的波形图**（同一张 `thumb.get` 缩略图，D115）。
             不再走 `decodeAudioData` —— 那张图由 ffmpeg 画好并缓存，
             前端只是把它显示出来（失败时组件内部渲染"波形不可用"占位）。
             传 `thumbUrl`：本单元已经按"挂载即预热"取过一次图（还做了显式预热），
             再让组件自己解析一遍就是同一 fileId 的第二次订阅——三种媒体类型
             **在代码里**也该走同一条取图路径，而不是靠缓存兜住。 */
          <AudioWaveform
            repoId={repoId}
            fileId={file.id}
            url={thumbUrl}
            className="mp-wave-image"
            t={t}
          />
        ) : thumbUrl === undefined ? (
          <span className="mp-thumb-placeholder">{file.media_type}</span>
        ) : thumbUrl === null ? (
          <span className="mp-fallback">{t("media.unavailable")}</span>
        ) : (
          <img
            src={thumbUrl}
            alt={file.relative_path}
            decoding="async"
            // **不用 `loading="lazy"`**：窗口已是"视口 ± 对称 overscan"的**有界**集合，
            // 再叠一层浏览器懒加载只会把取图时机交给它的启发式（与那条对称窗口无关），
            // 而这正是"向上不预加载"的来源之一。这里要的是确定性：窗口内一律取。
            onLoad={(e) => {
              // 解码后量一次真实宽高比：自适应/瀑布流据此重新配平（并推进版本号，
              // 让面板重算行/列偏移——见 `setRatioCache` 的说明）。
              const { naturalWidth, naturalHeight } = e.currentTarget;
              const next = imageRatio(naturalWidth, naturalHeight, ratio);
              if (next !== ratio) {
                setRatioCache(file.id, next);
                setRatio(next);
              }
            }}
          />
        )}
      </div>
      {showName && <span className="mp-name">{fileName(file.relative_path)}</span>}
    </button>
  );
});
