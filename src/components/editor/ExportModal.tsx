import { useEffect, useMemo, useState } from 'react';
import { Download, Share2, X } from 'lucide-react';
import type { ExportFormat } from '../../engine/exportFiles.ts';
import type { NotebookMeta } from '../../types/schema.ts';
import { MissingPdfPagesError, parsePageRange } from '../../utils/pageRange.ts';

/** One file per page: more than this is too much for the downloads list and the tablet's memory */
const MAX_IMAGES = 30;

type RangeKind = 'all' | 'current' | 'bookmarked' | 'custom';

interface ExportModalProps {
  notebook: NotebookMeta;
  /** 1-based */
  currentPageNumber: number;
  buildFiles: (
    pages: number[],
    format: ExportFormat,
    onProgress: (done: number, total: number) => void,
  ) => Promise<File[]>;
  onSave: (files: File[]) => void | Promise<void>;
  onShare: (files: File[]) => Promise<'shared' | 'cancelled' | 'needs-tap'>;
  canShare: boolean;
  onClose: () => void;
}

export function ExportModal({
  notebook,
  currentPageNumber,
  buildFiles,
  onSave,
  onShare,
  canShare,
  onClose,
}: ExportModalProps) {
  const total = notebook.pages.length;
  const [range, setRange] = useState<RangeKind>('all');
  const [customText, setCustomText] = useState('');
  const [format, setFormat] = useState<ExportFormat>('pdf');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Files waiting for the extra tap some browsers want before sharing */
  const [ready, setReady] = useState<File[] | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const bookmarked = useMemo(
    () => notebook.pages.flatMap((p, i) => (p.bookmarked ? [i + 1] : [])),
    [notebook.pages],
  );
  const pages: number[] | null =
    range === 'all'
      ? notebook.pages.map((_, i) => i + 1)
      : range === 'current'
        ? [currentPageNumber]
        : range === 'bookmarked'
          ? bookmarked
          : parsePageRange(customText, total);

  const tooManyImages = format === 'image' && (pages?.length ?? 0) > MAX_IMAGES;
  const canExport = Boolean(pages?.length) && !tooManyImages && !busy;

  const choose = (change: () => void) => {
    change();
    setReady(null);
    setError(null);
  };

  const exportTo = async (target: 'save' | 'share') => {
    if (!pages || !canExport) return;
    setError(null);
    setBusy('파일 만드는 중...');
    try {
      const files =
        ready ??
        (await buildFiles(pages, format, (done, count) =>
          setBusy(`파일 만드는 중... (${done + 1}/${count})`),
        ));
      if (target === 'save') {
        await onSave(files);
        onClose();
        return;
      }
      const result = await onShare(files);
      if (result === 'shared') onClose();
      setReady(result === 'needs-tap' ? files : null);
    } catch (err) {
      setError(
        err instanceof MissingPdfPagesError
          ? err.message
          : '내보내는 중 오류가 발생했습니다. 쪽수를 줄여 다시 시도해 주세요.',
      );
    } finally {
      setBusy(null);
    }
  };

  const ranges: { value: RangeKind; title: string; desc: string; disabled?: boolean }[] = [
    { value: 'all', title: '전체', desc: `${total}쪽` },
    { value: 'current', title: '현재 쪽', desc: `${currentPageNumber}쪽` },
    {
      value: 'bookmarked',
      title: '북마크한 쪽',
      desc: `${bookmarked.length}쪽`,
      disabled: bookmarked.length === 0,
    },
    { value: 'custom', title: '직접 지정', desc: '예: 1-3, 8' },
  ];
  const formats: { value: ExportFormat; title: string; desc: string }[] = [
    { value: 'pdf', title: 'PDF', desc: '파일 하나' },
    { value: 'image', title: '이미지 (PNG)', desc: '한 쪽에 한 장' },
  ];

  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div
        className="modal-card sample-diary-card"
        id="export-dialog"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-title"
      >
        <div className="modal-header">
          <h2 id="export-title" className="modal-title">
            내보내기
          </h2>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={Boolean(busy)}
            aria-label="닫기"
          >
            <X size={18} />
          </button>
        </div>

        <div className="sample-diary-label">범위</div>
        <div className="sample-diary-layouts" role="radiogroup" aria-label="범위">
          {ranges.map((o) => (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={range === o.value}
              id={`export-range-${o.value}`}
              className={`sample-diary-layout ${range === o.value ? 'is-selected' : ''}`}
              disabled={o.disabled || Boolean(busy)}
              onClick={() => choose(() => setRange(o.value))}
            >
              <strong>{o.title}</strong>
              <small>{o.desc}</small>
            </button>
          ))}
        </div>
        {range === 'custom' && (
          <input
            id="input-export-range"
            className="text-input"
            value={customText}
            onChange={(e) => choose(() => setCustomText(e.target.value))}
            placeholder={`쪽 번호 (1~${total}), 예: 1-3, 8`}
            aria-label="내보낼 쪽 번호"
            aria-invalid={customText.trim() !== '' && !pages}
            autoComplete="off"
            autoFocus
          />
        )}

        <div className="sample-diary-label">형식</div>
        <div className="sample-diary-layouts" role="radiogroup" aria-label="형식">
          {formats.map((o) => (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={format === o.value}
              id={`export-format-${o.value}`}
              className={`sample-diary-layout ${format === o.value ? 'is-selected' : ''}`}
              disabled={Boolean(busy)}
              onClick={() => choose(() => setFormat(o.value))}
            >
              <strong>{o.title}</strong>
              <small>{o.desc}</small>
            </button>
          ))}
        </div>

        <p className="sample-diary-note" role="status" id="export-status">
          {busy ??
            error ??
            (ready
              ? '파일이 준비됐습니다. 공유를 한 번 더 눌러 주세요.'
              : tooManyImages
                ? `이미지는 한 번에 ${MAX_IMAGES}쪽까지 내보낼 수 있습니다.`
                : range === 'custom' && customText.trim() && !pages
                  ? '쪽 번호를 다시 확인해 주세요.'
                  : pages
                    ? `${pages.length}쪽을 내보냅니다.`
                    : '내보낼 쪽 번호를 입력해 주세요.')}
        </p>

        <div className="export-actions">
          {canShare && (
            <button
              type="button"
              id="btn-export-share"
              className="btn"
              disabled={!canExport}
              onClick={() => void exportTo('share')}
            >
              <Share2 size={15} /> 공유
            </button>
          )}
          <button
            type="button"
            id="btn-export-save"
            className="btn btn-primary"
            disabled={!canExport}
            onClick={() => void exportTo('save')}
          >
            <Download size={15} /> 저장
          </button>
        </div>
      </div>
    </div>
  );
}
