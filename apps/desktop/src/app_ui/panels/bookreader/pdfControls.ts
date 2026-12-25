/**
 * PDF 阅读缩放与旋转纯函数助手（独立文件以保持 `ReaderStage.tsx` 精简）。
 */

export const MIN_PDF_ZOOM = 0.5;
export const MAX_PDF_ZOOM = 3.0;
export const PDF_ZOOM_STEP = 0.25;

export type PdfRotation = 0 | 90 | 180 | 270;

export function clampPdfZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.max(MIN_PDF_ZOOM, Math.min(MAX_PDF_ZOOM, Math.round(zoom * 100) / 100));
}

export function nextPdfRotation(current: PdfRotation): PdfRotation {
  return (((current + 90) % 360) as PdfRotation);
}
