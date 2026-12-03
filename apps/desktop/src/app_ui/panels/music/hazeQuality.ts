/**
 * 音乐播放器面板的**色晕渲染档位**（面板设置 `hazeQuality`，纯逻辑、无 React / Tauri 依赖）。
 *
 * ## 为什么需要一档设置
 *
 * 用户 2026-12-04：「优化 gpu 选择，如在音乐播放器面板的压力下，使用独立显卡（如果有独显）
 * 进行渲染（当前音乐播放器动态模糊背景对于集显压力大）」。
 *
 * 色晕已经按 D175 做过一次性能重做——形状不再每帧求值滤镜（噪声纹理离线烘成三张
 * data-URI，运行时只剩 `mask-image` + `transform`/`opacity`）。剩下的每帧成本是
 * **六层 mask 的重采样**（三团 × 两层交叉淡入，最大一团 92%×108%）+ 歌词非活动行的
 * 逐行 `filter: blur()`。这部分不是"换个更快的卡"就能消掉的，它随图层数与面积线性增长，
 * 集显上尤其明显。
 *
 * 因此给一档**用户可选的降级**，与 RFC 0013 的图像后端设置同一种思路：默认保持现状
 * （`full`），有压力的人自己往下调，而不是由一个全局开关替所有人决定。
 *
 * ## 三档的判据
 *
 * | 档位 | 变化 | 代价 |
 * | --- | --- | --- |
 * | `full` | 与以前**逐像素一致** | 无 |
 * | `balanced` | 每团只留**一层** blob（去掉 `-alt` 兄弟），淡入节奏不变 | 轮廓的"一直在变"变弱：单张静态纹理怎么淡都还是那张图（D177 的原始问题会部分回来） |
 * | `off` | 不渲染色团，只留 `--player-haze-base` 底色与暗角 | 没有动态背景，仍是同一套配色 |
 *
 * 取值域与设置声明（`packages/config/src/panels.ts` 的 `music` 面板 `settings`）
 * **逐项一致**，门禁会拿两边对账；非法取值一律回落缺省（失败方向 = 画得出来，
 * 而不是空白面板）。
 */

/** 面板设置键的短名（落库键 = `panel.music.hazeQuality`）。 */
export const HAZE_QUALITY_SETTING_KEY = "hazeQuality";

/** 取值域（顺序即设置界面里的顺序）。 */
export const HAZE_QUALITIES = ["full", "full-gpu", "balanced", "off"] as const;

/** 色晕档位取值。 */
export type HazeQuality = (typeof HAZE_QUALITIES)[number];

/** 缺省档位（与设置声明的 `default` 同源）：完整渲染，行为与引入本设置之前一致。 */
export const DEFAULT_HAZE_QUALITY: HazeQuality = "full";

/** 归一化：只认取值域内的字符串，其余回落缺省。 */
export function normalizeHazeQuality(raw: unknown): HazeQuality {
  return typeof raw === "string" && (HAZE_QUALITIES as readonly string[]).includes(raw)
    ? (raw as HazeQuality)
    : DEFAULT_HAZE_QUALITY;
}

/** 档位 → i18n 键（设置项候选文案）。 */
export function hazeQualityTitleKey(quality: HazeQuality): string {
  return `music.settings.hazeQuality.${quality}`;
}

/**
 * 该档位下每团渲染几层 blob。
 *
 * `balanced` 的 1 层不是"随便砍一半"：两层是 D177 为了解决"看出来还是原来那个形状"
 * 才拆的，砍回一层等于**有意**退回到那个观感——这是档位该付的代价，不是回归。
 */
export function hazeBlobLayersPerCluster(quality: HazeQuality): number {
  return quality === "balanced" ? 1 : 2;
}

/** 该档位下是否渲染色团（`off` 只留底色与暗角）。 */
export function hazeBlobsVisible(quality: HazeQuality): boolean {
  return quality !== "off";
}

/**
 * 该档位是否走 **WebGPU** 渲染（D255）。
 *
 * `full-gpu` 是**显式选择**，不是自动升级：解析噪声生成的轮廓与烘焙的 SVG 遮罩不可能
 * 逐像素一致，切过去外观会变。没有 WebGPU / 设备丢失时由调用方回落 `full`（CSS 版）。
 */
export function hazeUsesGpu(quality: HazeQuality): boolean {
  return quality === "full-gpu";
}

/**
 * 暗角强度（交给 WebGPU 的 `meta.z`）。
 *
 * CSS 版的暗角强度由 ``.player-haze::after` 的 `opacity: 0.9` 与渐变色阶共同决定；
 * 这里取 0.9 让两版的"四角压暗"落在同一档，`off` 档不需要暗角（底色本来就是平的）。
 */
export function hazeVignetteOf(quality: HazeQuality): number {
  return quality === "off" ? 0 : 0.9;
}

/** 回落用的档位：GPU 版失败时按哪一档画（CSS 完整档，观感最接近）。 */
export function hazeFallbackQuality(quality: HazeQuality): HazeQuality {
  return hazeUsesGpu(quality) ? "full" : quality;
}
