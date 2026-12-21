import { useMemo, useState } from 'react';
import { Bookmark, Link2, Link2Off, X } from 'lucide-react';
import type { NotebookMeta } from '../../types/schema.ts';
import { getPageSummaryLabel } from '../../utils/pageOps.ts';

interface PageLinkPickerProps {
  notebook: NotebookMeta;
  /** Page the link lives on (shown as "이 페이지", not pickable) */
  fromPageId: string;
  currentTargetId?: string;
  onPick: (targetPageId: string) => void;
  onRemove?: () => void;
  onClose: () => void;
}

/** Choose which page of this notebook a link should jump to */
export function PageLinkPicker({
  notebook,
  fromPageId,
  currentTargetId,
  onPick,
  onRemove,
  onClose,
}: PageLinkPickerProps) {
  const [filter, setFilter] = useState('');

  // pageId → mapped diary date(s)
  const datesByPage = useMemo(() => {
    const out: Record<string, string[]> = {};
    for (const [date, pageId] of Object.entries(notebook.dateMap)) {
      (out[pageId] ??= []).push(date);
    }
    for (const list of Object.values(out)) list.sort();
    return out;
  }, [notebook.dateMap]);

  const rows = notebook.pages
    .map((page, idx) => {
      const dates = datesByPage[page.pageId] ?? [];
      return { page, idx, label: getPageSummaryLabel(page, idx), dates };
    })
    .filter((row) => {
      const q = filter.trim();
      if (!q) return true;
      if (/^\d+$/.test(q)) return String(row.idx + 1).startsWith(q);
      return row.label.includes(q) || row.dates.some((d) => d.includes(q));
    });

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        id="page-link-picker"
        className="modal-card page-link-picker"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onClose();
          }
        }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="page-link-picker-title"
      >
        <div className="modal-header">
          <h2 id="page-link-picker-title" className="modal-title">
            <Link2 size={17} color="var(--accent)" /> 연결할 페이지 고르기
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="닫기">
            <X size={18} />
          </button>
        </div>

        <input
          id="input-page-link-filter"
          className="text-input"
          placeholder="쪽 번호나 날짜(예: 2026-12)로 찾기"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          autoFocus
        />

        <ul className="page-link-list">
          {rows.map(({ page, idx, label, dates }) => {
            const isSelf = page.pageId === fromPageId;
            const isCurrent = page.pageId === currentTargetId;
            return (
              <li key={page.pageId}>
                <button
                  type="button"
                  className={`page-link-row ${isCurrent ? 'is-current' : ''}`}
                  data-page-index={idx + 1}
                  disabled={isSelf}
                  onClick={() => onPick(page.pageId)}
                >
                  <span className="page-link-row-label">{label}</span>
                  {dates.length > 0 && (
                    <span className="page-link-row-date">
                      {dates[0]}
                      {dates.length > 1 ? ` 외 ${dates.length - 1}` : ''}
                    </span>
                  )}
                  {page.bookmarked && <Bookmark size={12} fill="currentColor" />}
                  {isSelf && <span className="page-link-row-note">이 페이지</span>}
                  {isCurrent && <span className="page-link-row-note">현재 연결</span>}
                </button>
              </li>
            );
          })}
          {rows.length === 0 && <li className="page-link-empty">찾는 페이지가 없습니다.</li>}
        </ul>

        {onRemove && currentTargetId && (
          <button
            type="button"
            id="btn-page-link-remove"
            className="btn"
            style={{ color: 'var(--danger)' }}
            onClick={onRemove}
          >
            <Link2Off size={14} /> 링크 해제
          </button>
        )}
      </div>
    </div>
  );
}
