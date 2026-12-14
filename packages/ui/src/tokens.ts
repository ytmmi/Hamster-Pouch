/**
 * 前端基础设计 tokens（颜色明度、间距网格、圆角层级、控件尺寸、阴影、字号）。
 *
 * 依据 `docs/spec/ui-foundation-standard.md` 制定，供 `app_ui` 与插件受控控件共享；
 * 与 `apps/desktop/src/app_ui/shared/styles.css` 的 CSS 变量保持同一语义与配对口径。
 */

export const COLORS = {
  light: {
    bgSunken: "#eceef2",
    bg: "#f4f5f7",
    panel: "#ffffff",
    bgRaised: "#ffffff",
    bgOverlay: "#ffffff",
    border: "#d4d8de",
    borderSubtle: "rgba(15, 23, 42, 0.08)",
    text: "#181b20",
    textDim: "#525866",
    textMuted: "#6e7585",
    accent: "#2563eb",
    onAccent: "#ffffff",
    warning: "#d97706",
    danger: "#dc2626",
    onDanger: "#ffffff",
    ok: "#15803d",
    onOk: "#ffffff",
    focusRing: "#2563eb",
  },
  dark: {
    bgSunken: "#141619",
    bg: "#1a1c20",
    panel: "#22252a",
    bgRaised: "#2a2e34",
    bgOverlay: "#31363d",
    border: "#363b42",
    borderSubtle: "rgba(255, 255, 255, 0.08)",
    text: "#eceef2",
    textDim: "#9ba1ae",
    textMuted: "#747b89",
    accent: "#60a5fa",
    onAccent: "#0f172a",
    warning: "#fbbf24",
    danger: "#f87171",
    onDanger: "#0f172a",
    ok: "#4ade80",
    onOk: "#0f172a",
    focusRing: "#60a5fa",
  },
} as const;

/** 4px / 8px 空间网格（`xs` 仅用于极紧凑分隔或描边偏移）。 */
export const SPACE = {
  none: 0,
  xs: 2,
  sm: 4,
  md: 8,
  lg: 12,
  xl: 16,
  xxl: 24,
  xxxl: 32,
} as const;

/**
 * 圆角层级（参考 Apple HIG 连续曲率与体量分级）。
 *
 * 嵌套容器应使用 `concentricRadius(outer, padding)` 计算内层圆角，避免外圆内方顶角。
 */
export const RADIUS = {
  xs: 2,
  sm: 4,
  md: 6,
  lg: 8,
  xl: 12,
  full: 9999,
} as const;

/** 同心圆角计算（Apple HIG Concentricity）：`max(minRadius, outerRadius - padding)`。 */
export function concentricRadius(
  outerRadius: number,
  padding: number,
  minRadius: number = RADIUS.xs,
): number {
  return Math.max(minRadius, outerRadius - padding);
}

/** 统一控件高度档位（同一水平行内控件必须共享同一高度档位）。 */
export const CONTROL_HEIGHT = {
  sm: 28,
  md: 32,
  lg: 36,
} as const;

/**
 * 阴影档位（浮层容器外观，D50 / RFC 0007 浮层节点）。
 *
 * 只给**档位**，像素与不透明度集中在这里；`alpha` 分浅色/深色——同一档位在深色主题下
 * 需要更高的不透明度才有等效层次感，这与 `COLORS` 分主题是同一个理由。
 */
export const SHADOW = {
  none: { y: 0, blur: 0, alpha: { light: 0, dark: 0 } },
  sm: { y: 2, blur: 8, alpha: { light: 0.1, dark: 0.36 } },
  md: { y: 8, blur: 24, alpha: { light: 0.14, dark: 0.45 } },
  lg: { y: 16, blur: 48, alpha: { light: 0.2, dark: 0.56 } },
} as const;

/** 桌面端字号阶梯（正文基准 13px）。 */
export const FONT_SIZE = {
  xs: 11,
  sm: 12,
  md: 13,
  lg: 14,
  xl: 16,
} as const;

/** 主题名。 */
export type ThemeName = keyof typeof COLORS;
