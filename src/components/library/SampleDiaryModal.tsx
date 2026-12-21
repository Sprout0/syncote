import { useEffect, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import type { DiaryLayout, DiaryOrientation } from '../../engine/sampleDiary.ts';

/** Pick landscape or portrait before making the default diary */
export function SampleDiaryModal({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (orientation: DiaryOrientation, layout: DiaryLayout) => void;
}) {
  // Suggest the shape of the screen the user is holding right now
  const [orientation, setOrientation] = useState<DiaryOrientation>(() =>
    typeof window !== 'undefined' && window.innerHeight > window.innerWidth ? 'portrait' : 'landscape',
  );

  const [layout, setLayout] = useState<DiaryLayout>('weekly');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const options: { value: DiaryOrientation; title: string; desc: string }[] = [
    { value: 'landscape', title: '가로형', desc: '태블릿을 가로로 두고 쓸 때' },
    { value: 'portrait', title: '세로형', desc: '휴대폰, 세워 둔 태블릿에서 쓸 때' },
  ];

  const layouts: { value: DiaryLayout; title: string; desc: string }[] = [
    { value: 'weekly', title: '주간형', desc: '한 주를 한 장에 (53장)' },
    { value: 'daily', title: '일간형', desc: '하루 한 장, 오늘 기록·할 일·노트 (365장)' },
  ];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card sample-diary-card"
        id="sample-diary-dialog"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="sample-diary-title"
      >
        <div className="modal-header">
          <h2 id="sample-diary-title" className="modal-title">
            2027 기본 다이어리 만들기
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="닫기">
            <X size={18} />
          </button>
        </div>
        <p className="sample-diary-note">
          연간 계획, 월간 달력과 습관·기분 페이지, 주간 또는 일간 페이지, 메모가 링크로 이어진 다이어리예요.
        </p>
        <div className="sample-diary-label">방향</div>
        <div className="sample-diary-options" role="radiogroup" aria-label="방향">
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={orientation === o.value}
              id={`btn-sample-diary-${o.value}`}
              className={`sample-diary-option ${orientation === o.value ? 'is-selected' : ''}`}
              onClick={() => setOrientation(o.value)}
            >
              <span className={`sample-diary-shape is-${o.value}`} aria-hidden="true">
                <span />
              </span>
              <strong>{o.title}</strong>
              <small>{o.desc}</small>
            </button>
          ))}
        </div>
        <div className="sample-diary-label">구성</div>
        <div className="sample-diary-layouts" role="radiogroup" aria-label="구성">
          {layouts.map((o) => (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={layout === o.value}
              id={`btn-sample-diary-${o.value}`}
              className={`sample-diary-layout ${layout === o.value ? 'is-selected' : ''}`}
              onClick={() => setLayout(o.value)}
            >
              <strong>{o.title}</strong>
              <small>{o.desc}</small>
            </button>
          ))}
        </div>
        <button
          type="button"
          id="btn-sample-diary-create"
          className="btn btn-primary"
          onClick={() => onCreate(orientation, layout)}
        >
          <Sparkles size={15} /> 만들기
        </button>
      </div>
    </div>
  );
}
