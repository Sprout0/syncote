import { useState } from 'react';
import { Copy, FolderInput, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore.ts';
import type { NotebookMeta } from '../../types/schema.ts';
import type { PagePosition } from '../../utils/pageOps.ts';

interface PageTransferModalProps {
  /** Notebook that holds the pages */
  notebook: NotebookMeta;
  pageIds: string[];
  mode: 'move' | 'copy';
  onClose: () => void;
  onDone: () => void;
}

const PLACES: { at: PagePosition['at']; label: string }[] = [
  { at: 'end', label: '맨 뒤' },
  { at: 'start', label: '맨 앞' },
  { at: 'after', label: '쪽 뒤' },
];

/** Choose the notebook and the place for the selected pages */
export function PageTransferModal({ notebook, pageIds, mode, onClose, onDone }: PageTransferModalProps) {
  const notebooks = useAppStore((s) => s.notebooks);
  const folders = useAppStore((s) => s.folders);
  const pagesData = useAppStore((s) => s.pagesData);
  const transferSelectedPages = useAppStore((s) => s.transferSelectedPages);
  const [filter, setFilter] = useState('');
  const [targetId, setTargetId] = useState<string | null>(null);
  const [at, setAt] = useState<PagePosition['at']>('end');
  const [afterText, setAfterText] = useState('');
  const [busy, setBusy] = useState(false);

  const verb = mode === 'copy' ? '복사' : '이동';
  const query = filter.trim().toLowerCase();
  const rows = [notebook, ...notebooks.filter((n) => n.id !== notebook.id && !n.trashedAt)].filter((n) =>
    n.title.toLowerCase().includes(query),
  );
  const target = targetId === notebook.id ? notebook : notebooks.find((n) => n.id === targetId && !n.trashedAt);
  const after = target?.pages[Number(afterText) - 1];
  const position: PagePosition | null = at !== 'after' ? { at } : after ? { at, pageId: after.pageId } : null;
  const losesTracker =
    target &&
    target.id !== notebook.id &&
    pageIds.some((id) => pagesData[id]?.elements?.some((el) => el.kind === 'tracker'));

  // Closing would allow writing on pages that are being moved, or starting the same move twice
  const close = () => {
    if (!busy) onClose();
  };

  const run = async () => {
    if (!target || !position || busy) return;
    setBusy(true);
    const done = await transferSelectedPages({ targetId: target.id, pageIds, position, mode });
    if (done) onDone();
    else setBusy(false);
  };

  return (
    <div className="modal-backdrop" onClick={close}>
      <div
        id="page-transfer"
        className="modal-card page-link-picker"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            close();
          }
        }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="page-transfer-title"
      >
        <div className="modal-header">
          <h2 id="page-transfer-title" className="modal-title">
            {mode === 'copy' ? <Copy size={17} color="var(--accent)" /> : <FolderInput size={17} color="var(--accent)" />}
            {pageIds.length}쪽 {verb}
          </h2>
          <button type="button" className="icon-btn" onClick={close} disabled={busy} aria-label="닫기">
            <X size={18} />
          </button>
        </div>

        <input
          id="input-transfer-filter"
          className="text-input"
          placeholder="노트 이름으로 찾기"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <ul className="page-link-list" aria-label={`${verb}할 노트`}>
          {rows.map((nb) => (
            <li key={nb.id}>
              <button
                type="button"
                className={`page-link-row transfer-row ${nb.id === targetId ? 'is-current' : ''}`}
                aria-pressed={nb.id === targetId}
                onClick={() => setTargetId(nb.id)}
              >
                <span className="page-link-row-label">{nb.title}</span>
                {nb.id === notebook.id && <span className="page-link-row-note">이 노트</span>}
                <span className="page-link-row-date">
                  {[folders.find((f) => f.id === nb.folderId)?.name, `${nb.pages.length}쪽`].filter(Boolean).join(' · ')}
                </span>
              </button>
            </li>
          ))}
          {rows.length === 0 && <li className="page-link-empty">찾는 노트가 없습니다.</li>}
        </ul>

        <div className="transfer-places" role="group" aria-label="넣을 위치">
          {PLACES.map((place) => (
            <button
              key={place.at}
              type="button"
              id={`transfer-at-${place.at}`}
              className={`btn ${at === place.at ? 'is-active' : ''}`}
              aria-pressed={at === place.at}
              onClick={() => setAt(place.at)}
            >
              {place.at === 'after' ? '○' : ''}
              {place.label}
            </button>
          ))}
          {at === 'after' && (
            <input
              id="input-transfer-after"
              className="text-input"
              inputMode="numeric"
              placeholder={target ? `1–${target.pages.length}` : '쪽'}
              value={afterText}
              onChange={(e) => setAfterText(e.target.value.replace(/\D/g, ''))}
              aria-label="이 쪽 뒤에 넣기"
            />
          )}
        </div>

        {losesTracker && (
          <p className="transfer-note">
            습관·기분 기록은 노트에 남고 따라가지 않습니다. {mode === 'copy' ? '복사한' : '옮긴'} 쪽의 블록에는 받는
            노트의 기록이 보입니다.
          </p>
        )}

        <button
          type="button"
          id="btn-transfer-run"
          className="btn btn-primary"
          disabled={!target || !position || busy}
          onClick={() => void run()}
        >
          {busy ? `${verb}하는 중…` : `${verb}하기`}
        </button>
      </div>
    </div>
  );
}
