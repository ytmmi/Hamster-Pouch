/**
 * 作品档案：相关作品推荐区块（调用 `work.related`，点击切换到对应作品档案）。
 */

import { useEffect, useState, type JSX } from "react";

import type { Translate } from "../../i18n";
import { workRelated } from "../../shared/api";
import type { RelatedWorkItem } from "../../shared/types";

export interface WorkProfileRelatedProps {
  repoId: string | null;
  fileId: string;
  kind: "manga" | "book";
  refreshKey: number;
  onSelectWork: (item: RelatedWorkItem) => void;
  t: Translate;
}

export function WorkProfileRelated({
  repoId,
  fileId,
  kind,
  refreshKey,
  onSelectWork,
  t,
}: WorkProfileRelatedProps): JSX.Element | null {
  const [items, setItems] = useState<RelatedWorkItem[]>([]);

  useEffect(() => {
    if (!repoId || !fileId) {
      setItems([]);
      return;
    }
    let cancelled = false;
    void workRelated(repoId, fileId, kind, 10)
      .then((list) => {
        if (!cancelled) setItems(list);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [repoId, fileId, kind, refreshKey]);

  if (items.length === 0) {
    return null;
  }

  return (
    <section className="wp-card" data-block="related">
      <h2 className="wp-section-title">{t("work.profile.related")}</h2>
      <div className="wp-related-grid">
        {items.map((item) => (
          <button
            key={item.fileId}
            type="button"
            className="wp-related-card"
            onClick={() => onSelectWork(item)}
            title={item.relativePath}
          >
            <span className="wp-related-title">{item.displayTitle}</span>
            <span className="wp-related-tags">
              {item.sharedTags.slice(0, 3).join(" · ")}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
