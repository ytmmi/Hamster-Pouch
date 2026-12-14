/**
 * 色晕的**着色器参数**（纯逻辑，无 React / WebGPU / DOM 依赖）。
 *
 * ## 为什么单独一层
 *
 * WebGPU 版色晕要把三团光斑的漂移、淡入、颜色全部交给片元着色器算。这些量在 CSS 版里是
 * 三条 \`@keyframes\` + 六条 \`opacity\` 曲线的**隐式**定义——写进着色器后它们就看不见了，
 * 既不能门禁断言，也没法和 CSS 版对账。所以把它们抽成纯函数：
 *
 * - 门禁可以直接跑（不碰 GPU，Node 里就能验）；
 * - CSS 版与 WebGPU 版**共用同一组常量**，改一处不会只改一半；
 * - 着色器里只剩"把算好的东西画出来"，参数一错立刻能定位到是这里。
 *
 * ## 为什么放在 \`render/\`
 *
 * \`check:render\` 第 ⑧ 条规定**所有绘制入口收在 \`app_ui/render/\`**。参数是"画什么"，
 * 与渲染器同属一层；放在面板目录会让这一层出现跨层的反向依赖。
 *
 * ## 与 CSS 版的对应关系（逐条对齐，不要各改各的）
 *
 * | 这里 | CSS 版 | 语义 |
 * | --- | --- | --- |
 * | \`periodSec\` | \`player-haze-drift-a/b/c\` 的 53s / 71s / 89s | 漂移周期（互质） |
 * | \`fadeSec\` | \`player-haze-fade-a/b/c\` 的 19s / 26s / 31s | 两层交叉淡入周期 |
 * | \`baseOpacity\` | \`.player-haze-cluster-a/b/c\` 的 0.72 / 0.56 / 0.46 | 整团不透明度 |
 * | \`fadeOpacity()\` | \`@keyframes player-haze-fade-*\` | 单层淡入淡出 |
 *
 * **注意**：CSS 的 \`animation: ... infinite alternate\` 是**来回**播的，所以周期是关键帧
 * 时长的 **2 倍**，且相位在 0→1→0 之间往复。这里的 \`triangle()\` 复现的正是"往复"这件事
 * ——写成单向循环会让两层的和不再恒为 ~1，整团会跟着呼吸。
 */

/** 一团光斑的静态参数（与 CSS 的三条 keyframes 一一对应）。 */
export interface HazeClusterSpec {
  /** 漂移周期（秒）。三个互质，保证三团不会同时回到原点。 */
  readonly periodSec: number;
  /** 两层交叉淡入的周期（秒）。 */
  readonly fadeSec: number;
  /** 整团不透明度（CSS 里 `.player-haze-cluster-*` 的混合权重）。 */
  readonly baseOpacity: number;
  /** 舞台归一化几何（与 CSS 的 `left/top/width/height` 与纹理对一一对应）。 */
  readonly box: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
    readonly texPair: readonly [0 | 1 | 2, 0 | 1 | 2];
  };
  /** 漂移位移（**舞台**比例，已按元素尺寸换算，见下表）。 */
  readonly driftX: readonly [number, number, number];
  readonly driftY: readonly [number, number, number];
  /** 缩放的三个关键点（0 / 0.5 / 1）。 */
  readonly scales: readonly [number, number, number];
  /** 旋转的三个关键点（度）。 */
  readonly rotations: readonly [number, number, number];
  /** 两层的淡入峰值（a 0.92→0.5→0.06、b 0.9→0.42→0.1、c 0.86→0.36→0.08）。 */
  readonly fadePeaks: readonly [number, number, number];
}

/**
 * 三团光斑。
 *
 * CSS 里的 `translate3d(-14%, -9%, 0)` 是相对**元素自身**的，而元素尺寸各团不同，
 * 换算成舞台比例要乘元素尺寸：
 * - a：元素 92%×108% ⇒ (-14%, -9%) × (0.92, 1.08) ≈ (-12.9%, -9.7%)
 * - b：元素 58%×70%  ⇒ (15%, 8%)   × (0.58, 0.70) ≈ (8.7%, 5.6%)
 * - c：元素 50%×60%  ⇒ (2%, -16%)  × (0.50, 0.60) ≈ (1.0%, -9.6%)
 */
export const HAZE_CLUSTERS: readonly HazeClusterSpec[] = [
  {
    periodSec: 53,
    fadeSec: 19,
    baseOpacity: 0.72,
    box: { left: -0.24, top: -0.34, width: 0.92, height: 1.08, texPair: [0, 1] },
    driftX: [-0.129, 0.166, 0.055],
    driftY: [-0.097, 0.076, 0.173],
    scales: [0.86, 1.24, 0.94],
    rotations: [-9, 5, 12],
    fadePeaks: [0.92, 0.5, 0.06],
  },
  {
    periodSec: 71,
    fadeSec: 26,
    baseOpacity: 0.56,
    box: { left: 0.58, top: 0.52, width: 0.58, height: 0.7, texPair: [1, 2] },
    driftX: [0.087, -0.116, -0.046],
    driftY: [0.056, -0.084, 0.098],
    scales: [1.18, 0.82, 1.28],
    rotations: [6, -12, -4],
    fadePeaks: [0.9, 0.42, 0.1],
  },
  {
    periodSec: 89,
    fadeSec: 31,
    baseOpacity: 0.46,
    box: { left: 0.22, top: 0.28, width: 0.5, height: 0.6, texPair: [2, 0] },
    driftX: [0.01, -0.085, 0.07],
    driftY: [-0.096, 0.072, 0.018],
    scales: [0.8, 1.3, 0.9],
    rotations: [-12, 12, 3],
    fadePeaks: [0.86, 0.36, 0.08],
  },
];

/** 一圈往复（0→1→0），与 CSS \`alternate\` 的相位一致。 */
export function triangle(t: number): number {
  const phase = ((t % 1) + 1) % 1;
  return phase <= 0.5 ? phase * 2 : 2 - phase * 2;
}

/**
 * 三点关键帧插值（0 / 0.5 / 1），与 CSS 一条 \`@keyframes\` 只有三个停点时等价。
 *
 * CSS 的缓动是 \`ease-in-out\`；这里用**平滑步**近似（smoothstep），差别在一帧的位移量级上，
 * 肉眼不可辨——真正决定观感的是 53/71/89 秒的慢周期。
 */
export function keyframe3(values: readonly [number, number, number], t: number): number {
  const p = triangle(t);
  const local = p <= 0.5 ? p * 2 : (p - 0.5) * 2;
  const smooth = local * local * (3 - 2 * local);
  const a = p <= 0.5 ? values[0] : values[1];
  const b = p <= 0.5 ? values[1] : values[2];
  return a + (b - a) * smooth;
}

/**
 * 第 \`layer\` 层（0 主层 / 1 \`-alt\` 层）在 \`elapsedMs\` 时刻的不透明度。
 *
 * 两层的相位**相反**（CSS 用 \`alternate\` 与 \`alternate-reverse\`）：所以任何时刻两层的和
 * 都接近常数，整团不会跟着"呼吸"，变的只有轮廓（D177 的口径）。
 */
export function fadeOpacity(spec: HazeClusterSpec, layer: 0 | 1, elapsedMs: number): number {
  const t = elapsedMs / 1000 / spec.fadeSec;
  const phase = layer === 0 ? t : t + 0.5;
  return keyframe3(spec.fadePeaks, phase);
}

/**
 * 色值 → \`[r, g, b]\`（0–1）。只接受 \`#rgb\` / \`#rrggbb\`（后端只会回这两种，
 * 与 \`haze.ts\` 的 \`HEX_COLOR\` 同一口径）；非法值回黑色，调用方应先用 \`hazeColorsOf\` 过滤。
 */
export function hexToRgb01(hex: string): [number, number, number] {
  const value = hex.trim();
  if (/^#[0-9a-f]{3}$/i.test(value)) {
    const r = parseInt(value[1] + value[1], 16);
    const g = parseInt(value[2] + value[2], 16);
    const b = parseInt(value[3] + value[3], 16);
    return [r / 255, g / 255, b / 255];
  }
  if (/^#[0-9a-f]{6}$/i.test(value)) {
    const r = parseInt(value.slice(1, 3), 16);
    const g = parseInt(value.slice(3, 5), 16);
    const b = parseInt(value.slice(5, 7), 16);
    return [r / 255, g / 255, b / 255];
  }
  return [0, 0, 0];
}
