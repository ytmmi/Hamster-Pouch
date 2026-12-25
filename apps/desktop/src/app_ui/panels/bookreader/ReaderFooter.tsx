/**
 * 图书阅读器：**底部进度条**（当前进度 / 本章进度 / 章节数 + 章节跳转 + 进度滑条 + PDF 控件）。
 */

import { useState, type JSX } from "react";
import type { Translate } from "../../i18n";
import { formatProgressPercent } from "./readerView";

export interface ReaderFooterProps {
  /** 全书当前进度（0–1）；`null` = 算不出来。 */
  progress: number | null;
  /** 本章进度（0–1）；`null` = 这本书没有目录，整项不显示。 */
  chapterProgress: number | null;
  /** 章数（当前章 / 总章）；`null` = 这本书没有目录。 */
  chapters: { at: number; total: number } | null;
  /** 受上限所限、只载入了部分正文。 */
  capped: boolean;
  /** 悬浮 HUD 是否可见。 */
  visible?: boolean;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  onPrevChapter?: () => void;
  onNextChapter?: () => void;
  onScrub?: (fraction: number) => void;
  /** PDF 专用控制（仅 format === "pdf" 时渲染）。 */
  isPdf?: boolean;
  pdfZoom?: number;
  pdfTotal?: number | null;
  onPdfZoomChange?: (delta: number) => void;
  onPdfRotate?: () => void;
  onJumpPdf?: (zeroBasedIndex: number) => void;
  t: Translate;
}

export function ReaderFooter({
  progress,
  chapterProgress,
  chapters,
  capped,
  visible = true,
  onMouseEnter,
  onMouseLeave,
  onPrevChapter,
  onNextChapter,
  onScrub,
  isPdf = false,
  pdfZoom = 1,
  pdfTotal = null,
  onPdfZoomChange,
  onPdfRotate,
  onJumpPdf,
  t,
}: ReaderFooterProps): JSX.Element {
  const [jumpInput, setJumpInput] = useState("");
  const percent = formatProgressPercent(progress, 2);
  const chapterPercent = formatProgressPercent(chapterProgress, 1);
  const barPct = progress === null ? 0 : Math.min(100, Math.max(0, progress * 100));

  const submitPdfJump = () => {
    if (!onJumpPdf || !pdfTotal) return;
    const n = Number.parseInt(jumpInput, 10);
    if (!Number.isFinite(n)) return;
    const clamped = Math.max(1, Math.min(pdfTotal, n));
    onJumpPdf(clamped - 1);
    setJumpInput("");
  };

  return (
    <footer
      className={`br-footer${visible ? "" : " br-hud-hidden"}`}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {onScrub && progress !== null ? (
        <input
          type="range"
          className="br-footer-scrubber"
          min={0}
          max={1000}
          step={1}
          value={Math.round(barPct * 10)}
          aria-label={t("bookreader.footer.scrubber")}
          onChange={(e) => onScrub(Number(e.target.value) / 1000)}
        />
      ) : (
        <div className="br-footer-progress-track" aria-hidden="true">
          <div className="br-footer-progress-fill" style={{ width: `${barPct}%` }} />
        </div>
      )}
      <div className="br-footer-items">
        {chapters && onPrevChapter && (
          <button
            type="button"
            className="br-footer-btn"
            disabled={chapters.at <= 1}
            onClick={onPrevChapter}
          >
            {t("bookreader.footer.prevChapter")}
          </button>
        )}
        <span className="br-footer-item">
          {t("bookreader.footer.progress")}
          <b>{percent ?? t("bookreader.unknown")}</b>
        </span>
        {chapterPercent !== null && (
          <span className="br-footer-item">
            {t("bookreader.footer.chapterProgress")}
            <b>{chapterPercent}</b>
          </span>
        )}
        {chapters && (
          <span className="br-footer-item">
            {t("bookreader.footer.chapters")}
            <b>
              {chapters.at} / {chapters.total}
            </b>
          </span>
        )}
        {chapters && onNextChapter && (
          <button
            type="button"
            className="br-footer-btn"
            disabled={chapters.at >= chapters.total}
            onClick={onNextChapter}
          >
            {t("bookreader.footer.nextChapter")}
          </button>
        )}
        {isPdf && (
          <span className="br-pdf-controls">
            <button
              type="button"
              className="br-footer-btn"
              title={t("bookreader.pdf.zoomOut")}
              onClick={() => onPdfZoomChange?.(-0.25)}
            >
              −
            </button>
            <span className="br-footer-item">{Math.round(pdfZoom * 100)}%</span>
            <button
              type="button"
              className="br-footer-btn"
              title={t("bookreader.pdf.zoomIn")}
              onClick={() => onPdfZoomChange?.(0.25)}
            >
              +
            </button>
            <button
              type="button"
              className="br-footer-btn"
              title={t("bookreader.pdf.rotate")}
              onClick={onPdfRotate}
            >
              ↻
            </button>
            {pdfTotal !== null && pdfTotal > 0 && onJumpPdf && (
              <input
                type="number"
                className="br-pdf-jump-input"
                min={1}
                max={pdfTotal}
                value={jumpInput}
                placeholder={`1-${pdfTotal}`}
                title={t("bookreader.pdf.jump")}
                onChange={(e) => setJumpInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") submitPdfJump();
                }}
              />
            )}
          </span>
        )}
        {capped && <span className="br-footer-note dim">{t("bookreader.capped")}</span>}
      </div>
    </footer>
  );
}
