import { useState, type DragEvent } from 'react';
import { FileUp, X } from 'lucide-react';
import { COVER_PALETTE, TEMPLATE_LABELS } from '../../db/defaults.ts';
import type { Folder, PaperTemplate } from '../../types/schema.ts';

interface NewNotebookModalProps {
  folders: Folder[];
  defaultFolderId: string | null;
  defaultCoverColor: string;
  onClose: () => void;
  onCreateTemplate: (params: {
    title: string;
    template: PaperTemplate;
    coverColor: string;
    folderId: string | null;
    tags: string[];
  }) => Promise<void>;
  onImportPdf: (file: File, folderId: string | null, tags: string[]) => Promise<void>;
}

const TEMPLATES: PaperTemplate[] = ['lined', 'grid', 'dot', 'blank', 'cornell'];

export function NewNotebookModal({
  folders,
  defaultFolderId,
  defaultCoverColor,
  onClose,
  onCreateTemplate,
  onImportPdf,
}: NewNotebookModalProps) {
  const [title, setTitle] = useState('새 노트북');
  const [template, setTemplate] = useState<PaperTemplate>('lined');
  const [coverColor, setCoverColor] = useState(defaultCoverColor);
  const [folderId, setFolderId] = useState<string>(defaultFolderId ?? '');
  const [tagsInput, setTagsInput] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const parseTags = () =>
    Array.from(
      new Set(
        tagsInput
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
      ),
    );

  const handleSubmitTemplate = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onCreateTemplate({
        title: title.trim() || '새 노트북',
        template,
        coverColor,
        folderId: folderId || null,
        tags: parseTags(),
      });
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const handlePdfFile = async (file: File) => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onImportPdf(file, folderId || null, parseTags());
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file && (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'))) {
      void handlePdfFile(file);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
        <div className="modal-header">
          <h2 className="modal-title">새 노트북 / PDF 불러오기</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="닫기">
            <X size={18} />
          </button>
        </div>

        <label
          className={`dropzone-box ${dragOver ? 'is-dragover' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => handleDrop(e as unknown as DragEvent<HTMLDivElement>)}
        >
          <FileUp size={24} color="var(--accent)" />
          <div style={{ fontSize: '13.5px', fontWeight: 600 }}>
            외부 PDF 다이어리나 문서를 여기로 드래그하거나 선택하세요
          </div>
          <div style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
            내부 하이퍼링크 및 목차가 자동으로 인식됩니다
          </div>
          <input
            type="file"
            accept="application/pdf,.pdf"
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handlePdfFile(file);
            }}
          />
        </label>

        <div className="field-group">
          <label className="field-label" htmlFor="new-nb-title">
            빈 노트북 제목
          </label>
          <input
            id="new-nb-title"
            className="text-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="예: 2026 스터디 노트"
          />
        </div>

        <div className="field-group">
          <span className="field-label">기본 속지 선택</span>
          <div className="template-choice-grid">
            {TEMPLATES.map((tpl) => (
              <button
                key={tpl}
                type="button"
                className={`template-choice-btn ${template === tpl ? 'is-active' : ''}`}
                onClick={() => setTemplate(tpl)}
              >
                {TEMPLATE_LABELS[tpl]}
              </button>
            ))}
          </div>
        </div>

        <div className="field-group">
          <span className="field-label">표지 색상</span>
          <div className="swatch-row">
            {COVER_PALETTE.map((c) => (
              <button
                key={c}
                type="button"
                className={`swatch-dot ${coverColor === c ? 'is-selected' : ''}`}
                style={{ backgroundColor: c }}
                onClick={() => setCoverColor(c)}
                aria-label={`표지 색상 ${c}`}
              />
            ))}
          </div>
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="new-nb-folder">
            저장 폴더
          </label>
          <select
            id="new-nb-folder"
            className="select-input"
            value={folderId}
            onChange={(e) => setFolderId(e.target.value)}
          >
            <option value="">미분류 (루트)</option>
            {folders.map((fld) => (
              <option key={fld.id} value={fld.id}>
                {fld.name}
              </option>
            ))}
          </select>
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="new-nb-tags">
            태그 (쉼표로 구분)
          </label>
          <input
            id="new-nb-tags"
            className="text-input"
            value={tagsInput}
            onChange={(e) => setTagsInput(e.target.value)}
            placeholder="예: 다이어리, 강의, 독서"
          />
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
          <button type="button" className="btn" onClick={onClose}>
            취소
          </button>
          <button
            type="button"
            id="btn-confirm-create-notebook"
            className="btn btn-primary"
            disabled={submitting}
            onClick={() => void handleSubmitTemplate()}
          >
            {submitting ? '생성 중...' : '노트북 만들기'}
          </button>
        </div>
      </div>
    </div>
  );
}
