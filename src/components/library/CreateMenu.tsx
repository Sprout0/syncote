import { useEffect, useRef, useState } from 'react';
import { FileUp, NotebookPen, Plus, Sparkles } from 'lucide-react';

interface CreateMenuProps {
  disabled: boolean;
  /** On phones the quick memo is in here instead of the top bar */
  withQuickMemo: boolean;
  onNewNotebook: () => void;
  onImportPdf: () => void;
  onSampleDiary: () => void;
  onQuickMemo: () => void;
}

export function CreateMenu({
  disabled,
  withQuickMemo,
  onNewNotebook,
  onImportPdf,
  onSampleDiary,
  onQuickMemo,
}: CreateMenuProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: Event) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const items = [
    { id: 'btn-new-notebook', icon: Plus, label: '새 노트북', hint: '표지와 속지를 골라 시작', run: onNewNotebook },
    { id: 'btn-import-pdf', icon: FileUp, label: 'PDF 불러오기', hint: '가지고 있는 PDF에 필기', run: onImportPdf },
    { id: 'btn-sample-diary', icon: Sparkles, label: '2027 기본 다이어리', hint: '주간·일간, 가로·세로 선택', run: onSampleDiary },
    ...(withQuickMemo
      ? [{ id: 'btn-quick-memo', icon: NotebookPen, label: '빠른 메모', hint: '새 페이지를 바로 열어 쓰기', run: onQuickMemo }]
      : []),
  ];

  return (
    <div className={`library-create ${open ? 'is-open' : ''}`} ref={ref}>
      <button
        type="button"
        id="btn-create"
        className="btn btn-primary library-create-btn"
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <Plus size={18} /> 새로 만들기
      </button>
      {open && (
        <div className="create-menu" role="menu" aria-label="새로 만들기">
          {items.map(({ id, icon: Icon, label, hint, run }) => (
            <button
              key={id}
              type="button"
              role="menuitem"
              id={id}
              className="create-menu-item"
              onClick={() => {
                setOpen(false);
                run();
              }}
            >
              <Icon size={18} />
              <span>
                <span className="create-menu-label">{label}</span>
                <span className="create-menu-hint">{hint}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
