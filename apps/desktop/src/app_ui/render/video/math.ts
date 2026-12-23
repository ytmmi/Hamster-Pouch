/**
 * WebGPU 视频管线纯数学与核函数（零 DOM / WebGPU 依赖，直接由 `node --test` 验证）。
 */

import type { VideoAspectMode, VideoRotationDeg, VideoScaleDirection } from "./types";

export interface VideoDrawRect {
  /** 绘制区域在画布物理像素坐标系中的位置与宽高。 */
  x: number;
  y: number;
  width: number;
  height: number;
  /** 相对于源像素的缩放比（>1.01 为放大，<0.99 为缩小）。 */
  scaleX: number;
  scaleY: number;
  direction: VideoScaleDirection;
}

function effectiveVideoAspect(
  videoW: number,
  videoH: number,
  aspectRatio: VideoAspectMode,
  rotation: VideoRotationDeg,
): { w: number; h: number } {
  if (aspectRatio === "16:9") {
    return rotation === 90 || rotation === 270 ? { w: 9, h: 16 } : { w: 16, h: 9 };
  }
  if (aspectRatio === "4:3") {
    return rotation === 90 || rotation === 270 ? { w: 3, h: 4 } : { w: 4, h: 3 };
  }
  return rotation === 90 || rotation === 270 ? { w: videoH, h: videoW } : { w: videoW, h: videoH };
}

/**
 * 计算视频在物理像素画布上的绘制矩形与缩放方向。
 */
export function computeVideoDrawRect(
  canvasW: number,
  canvasH: number,
  videoW: number,
  videoH: number,
  aspectRatio: VideoAspectMode,
  rotation: VideoRotationDeg,
): VideoDrawRect {
  const cw = Math.max(1, Math.round(canvasW));
  const ch = Math.max(1, Math.round(canvasH));
  const vw = Math.max(1, Math.round(videoW));
  const vh = Math.max(1, Math.round(videoH));

  let dw = cw;
  let dh = ch;
  if (aspectRatio === "fill") {
    dw = cw;
    dh = ch;
  } else if (aspectRatio === "original") {
    dw = rotation === 90 || rotation === 270 ? vh : vw;
    dh = rotation === 90 || rotation === 270 ? vw : vh;
  } else {
    const eff = effectiveVideoAspect(vw, vh, aspectRatio, rotation);
    const ratio = eff.w / Math.max(1, eff.h);
    const canvasRatio = cw / ch;
    if (aspectRatio === "cover") {
      if (canvasRatio > ratio) {
        dw = cw;
        dh = cw / ratio;
      } else {
        dh = ch;
        dw = ch * ratio;
      }
    } else if (canvasRatio > ratio) {
      dh = ch;
      dw = ch * ratio;
    } else {
      dw = cw;
      dh = cw / ratio;
    }
  }

  const outW = Math.max(1, Math.round(dw));
  const outH = Math.max(1, Math.round(dh));
  const srcRefW = rotation === 90 || rotation === 270 ? vh : vw;
  const srcRefH = rotation === 90 || rotation === 270 ? vw : vh;
  const scaleX = outW / srcRefW;
  const scaleY = outH / srcRefH;

  let direction: VideoScaleDirection = "native";
  if (scaleX > 1.01 || scaleY > 1.01) {
    direction = "upscale";
  } else if (scaleX < 0.99 || scaleY < 0.99) {
    direction = "downscale";
  }

  return {
    x: (cw - outW) * 0.5,
    y: (ch - outH) * 0.5,
    width: outW,
    height: outH,
    scaleX,
    scaleY,
    direction,
  };
}

/** 计算归一化 sinc(x)。 */
function sinc(x: number): number {
  if (Math.abs(x) < 1e-6) return 1;
  const px = Math.PI * x;
  return Math.sin(px) / px;
}

/** Lanczos 窗函数权重（support = [-lobes, +lobes]）。 */
export function evalLanczosWeight(x: number, lobes: number): number {
  const ax = Math.abs(x);
  if (ax >= lobes) return 0;
  return sinc(x) * sinc(x / lobes);
}

/** Mitchell-Netravali 三次核权重（常用 B=1/3, C=1/3）。 */
export function evalMitchellWeight(x: number, b = 1 / 3, c = 1 / 3): number {
  const ax = Math.abs(x);
  if (ax < 1) {
    return (
      ((12 - 9 * b - 6 * c) * ax * ax * ax +
        (-18 + 12 * b + 6 * c) * ax * ax +
        (6 - 2 * b)) /
      6
    );
  }
  if (ax < 2) {
    return (
      ((-b - 6 * c) * ax * ax * ax +
        (6 * b + 30 * c) * ax * ax +
        (-12 * b - 48 * c) * ax +
        (8 * b + 24 * c)) /
      6
    );
  }
  return 0;
}

/** Catmull-Rom 三次样条核（B=0, C=0.5）。 */
export function evalCatmullRomWeight(x: number): number {
  return evalMitchellWeight(x, 0, 0.5);
}

/** Hermite 平滑下采样核（support = [-1, +1]）。 */
export function evalHermiteWeight(x: number): number {
  const ax = Math.abs(x);
  if (ax >= 1) return 0;
  return (2 * ax - 3) * ax * ax + 1;
}

/**
 * 确定性生成 64×64 蓝噪近似 LUT（值域 `[0, 1)`，零外部纹理资产）。
 * 使用 R2 二维黄金比例低差异序列 + 局部高频打散，避免低频团块与可见周期纹。
 */
export function generateBlueNoise64(): Float32Array {
  const size = 64;
  const total = size * size;
  const out = new Float32Array(total);
  const g = 1.324717957244746;
  const a1 = 1 / g;
  const a2 = 1 / (g * g);

  // 借助 8×8 Bayer 阶梯与 R2 序列混合后做一次高频排斥置换
  const bayer = buildBayer8();
  const scores = new Float32Array(total);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const idx = y * size + x;
      const b = bayer[(y & 7) * 8 + (x & 7)] / 64;
      const bx = Math.floor(x / 8);
      const by = Math.floor(y / 8);
      const r2 = ((bx * a1 + by * a2) % 1 + 1) % 1;
      // 叠加像素级高频哈希打破 8×8 块周期
      const h = Math.sin(x * 12.9898 + y * 78.233 + 0.5) * 43758.5453;
      const hf = h - Math.floor(h);
      scores[idx] = b * 0.72 + r2 * 0.22 + hf * 0.06;
    }
  }

  // 排序归一化到精确均匀分布 [0, 1)，保证抖动零直流偏置
  const order = Array.from({ length: total }, (_, i) => i);
  order.sort((i, j) => scores[i] - scores[j]);
  for (let rank = 0; rank < total; rank += 1) {
    out[order[rank]] = (rank + 0.5) / total;
  }
  return out;
}

function buildBayer8(): number[] {
  const bayer2 = [0, 2, 3, 1];
  const expand = (prev: number[], n: number): number[] => {
    const out = new Array<number>(n * n * 4);
    const m = n * 2;
    for (let y = 0; y < n; y += 1) {
      for (let x = 0; x < n; x += 1) {
        const v = prev[y * n + x] * 4;
        out[y * m + x] = v;
        out[y * m + (x + n)] = v + 2;
        out[(y + n) * m + x] = v + 3;
        out[(y + n) * m + (x + n)] = v + 1;
      }
    }
    return out;
  };
  return expand(expand(bayer2, 2), 4);
}
