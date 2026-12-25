/**
 * 图书阅读器划词悬浮工具条（仅非 PDF 格式挂载）：高亮 / 笔记 / 复制。
 */

import { useEffect, useState, type JSX } from "react";

import type { Translate } from "../../i18n";

export interface ReaderSelectionBarProps {
  containerRef: React.RefObject<HTMLElement | null>;
  onHighlight: (excerpt: string) => void;
  onNote: (excerpt: string, note: string) => void;
  t: Translate;
}

interface SelectionState {
  text: string;
  top: number;
  left: number;
}

export function ReaderSelectionBar({
  containerRef,
  onHighlight,
  onNote,
  t,
}: ReaderSelectionBarProps): JSX.Element | null {
  const [sel, setSel] = useState<SelectionState | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const updateSelection = () => {
      const container = containerRef.current;
      const selection = window.getSelection();
      if (!container || !selection || selection.isCollapsed) {
        if (!noteOpen) setSel(null);
        return;
      }
      const text = selection.toString().trim();
      if (!text) {
        if (!noteOpen) setSel(null);
        return;
      }
      const anchor = selection.anchorNode;
      if (!anchor || !container.contains(anchor)) {
        if (!noteOpen) setSel(null);
        return;
      }
      const range = selection.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      const box = container.getBoundingClientRect();
      setSel({
        text: text.slice(0, 500),
        top: Math.max(8, rect.top - box.top + container.scrollTop - 44),
        left: Math.max(8, Math.min(box.width - 220, rect.left - box.left + rect.width / 2 - 90)),
      });
      setCopied(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSel(null);
        setNoteOpen(false);
        setNoteDraft("");
      }
    };

    document.addEventListener("mouseup", updateSelection);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mouseup", updateSelection);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [containerRef, noteOpen]);

  if (!sel) return null;

  const clear = () => {
    setSel(null);
    setNoteOpen(false);
    setNoteDraft("");
    window.getSelection()?.removeAllRanges();
  };

  return (
    <div
      className="br-selection-bar"
      style={{ top: sel.top, left: sel.left }}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      {!noteOpen ? (
        <>
          <button
            type="button"
            className="br-sel-btn"
            onClick={() => {
              onHighlight(sel.text);
              clear();
            }}
          >
            {t("bookreader.selection.highlight")}
          </button>
          <button
            type="button"
            className="br-sel-btn"
            onClick={() => setNoteOpen(true)}
          >
            {t("bookreader.selection.note")}
          </button>
          <button
            type="button"
            className="br-sel-btn"
            onClick={() => {
              void navigator.clipboard?.writeText(sel.text);
              setCopied(true);
              window.setTimeout(clear, 600);
            }}
          >
            {copied ? t("bookreader.selection.copied") : t("bookreader.selection.copy")}
          </button>
        </>
      ) : (
        <div className="br-sel-note-row">
          <input
            type="text"
            className="br-sel-note-input"
            value={noteDraft}
            autoFocus
            placeholder={t("bookreader.selection.notePlaceholder")}
            onChange={(e) => setNoteDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && noteDraft.trim()) {
                onNote(sel.text, noteDraft.trim());
                clear();
              }
            }}
          />
          <button
            type="button"
            className="br-sel-btn"
            disabled={!noteDraft.trim()}
            onClick={() => {
              onNote(sel.text, noteDraft.trim());
              clear();
            }}
          >
            {t("bookreader.selection.save")}
          </button>
        </div>
      )}
    </div>
  );
}
