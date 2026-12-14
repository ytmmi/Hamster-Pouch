/**
 * 程序预览面板的「已忽略目录管理」抽屉：查看并恢复被「取消登记并忽略」的目录。
 */

import { useCallback, useEffect, useState, type JSX } from "react";

import { useApp } from "../../core/AppContext";
import { programIgnoredList, programUnignore } from "../../shared/api";
import type { ProgramIgnoreItem } from "../../shared/types";

export interface ProgramIgnoredDrawerProps {
  open: boolean;
  repoId: string | null;
  onClose: () => void;
}

export function ProgramIgnoredDrawer({
  open,
  repoId,
  onClose,
}: ProgramIgnoredDrawerProps): JSX.Element | null {
  const app = useApp();
  const { t } = app;
  const [items, setItems] = useState<ProgramIgnoreItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!repoId || !open) return;
    setLoading(true);
    setError(null);
    try {
      const res = await programIgnoredList(repoId);
      setItems(res.items);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [repoId, open]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const restore = useCallback(
    async (item: ProgramIgnoreItem) => {
      if (!repoId || busyKey) return;
      const key = `${item.sourceId}:${item.dirRelativePath}`;
      setBusyKey(key);
      setError(null);
      try {
        await programUnignore(repoId, item.sourceId, item.dirRelativePath);
        setItems((prev) =>
          prev.filter(
            (x) => !(x.sourceId === item.sourceId && x.dirRelativePath === item.dirRelativePath),
          ),
        );
        app.refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusyKey(null);
      }
    },
    [repoId, busyKey, app],
  );

  if (!open) return null;

  return (
    <div className="pp-drawer-backdrop" onClick={onClose}>
      <div className="pp-drawer" onClick={(e) => e.stopPropagation()}>
        <div className="pp-drawer-head">
          <span>{t("program.ignored.title")}</span>
          <button type="button" className="pp-btn pp-btn-icon" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {error && <div className="pp-error">{error}</div>}
        <div className="pp-drawer-list">
          {loading ? (
            <div className="pp-drawer-empty">{t("program.preview.loading")}</div>
          ) : items.length === 0 ? (
            <div className="pp-drawer-empty">{t("program.ignored.empty")}</div>
          ) : (
            items.map((item) => {
              const key = `${item.sourceId}:${item.dirRelativePath}`;
              return (
                <div key={key} className="pp-cand-row">
                  <div className="pp-cand-info">
                    <div className="pp-cand-name">{item.dirRelativePath}</div>
                  </div>
                  <button
                    type="button"
                    className="pp-btn"
                    disabled={busyKey === key}
                    onClick={() => void restore(item)}
                  >
                    {t("program.ignored.restore")}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
