/**
 * 图书阅读器：全书搜索标签页（调用 `book.search`）。
 */

import { useCallback, useState, type JSX } from "react";

import type { Translate } from "../../i18n";
import * as api from "../../shared/api";
import type { BookSearchHit } from "../../shared/types";

export interface ReaderSearchTabProps {
  repoId: string | null;
  fileId: string | null;
  format: string;
  onJump: (cursor: string) => void;
  t: Translate;
}

export function ReaderSearchTab({
  repoId,
  fileId,
  format,
  onJump,
  t,
}: ReaderSearchTabProps): JSX.Element {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<BookSearchHit[]>([]);
  const [searched, setSearched] = useState(false);
  const [loading, setLoading] = useState(false);

  const runSearch = useCallback(async () => {
    const trimmed = query.trim();
    if (!repoId || !fileId || !trimmed || format === "pdf") {
      setHits([]);
      setSearched(Boolean(trimmed));
      return;
    }
    setLoading(true);
    try {
      const list = await api.bookSearch({ repoId, fileId, query: trimmed, limit: 80 });
      setHits(list);
      setSearched(true);
    } catch {
      setHits([]);
      setSearched(true);
    } finally {
      setLoading(false);
    }
  }, [repoId, fileId, query, format]);

  if (format === "pdf") {
    return <div className="br-rail-empty dim">{t("bookreader.search.pdfUnsupported")}</div>;
  }

  return (
    <div className="br-search-tab">
      <div className="br-search-row">
        <input
          type="search"
          className="br-search-input"
          value={query}
          placeholder={t("bookreader.search.placeholder")}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void runSearch();
          }}
        />
        <button
          type="button"
          className="br-btn br-search-go"
          disabled={loading || !query.trim()}
          onClick={() => void runSearch()}
        >
          {t("bookreader.tab.search")}
        </button>
      </div>

      {searched && !loading && (
        <div className="br-search-meta dim">
          {hits.length > 0
            ? t("bookreader.search.count", { count: hits.length })
            : t("bookreader.search.empty")}
        </div>
      )}

      {loading && <div className="br-rail-empty dim">{t("common.loading")}</div>}

      <ul className="br-search-list">
        {hits.map((hit, idx) => (
          <li key={`${hit.cursor}-${idx}`}>
            <button
              type="button"
              className="br-search-hit"
              onClick={() => onJump(hit.cursor)}
            >
              {hit.chapterTitle && (
                <span className="br-search-chapter dim">{hit.chapterTitle}</span>
              )}
              <span className="br-search-excerpt">{hit.excerpt}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
