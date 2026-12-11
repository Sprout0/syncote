import { useEffect, useRef, useState } from 'react';
import {
  CalendarCheck,
  FolderInput,
  MoreVertical,
  Pencil,
  Star,
  Tag,
  Trash2,
} from 'lucide-react';
import type { Folder, NotebookMeta } from '../../types/schema.ts';

interface NotebookCardProps {
  notebook: NotebookMeta;
  folders: Folder[];
  onOpen: (notebookId: string) => void;
  onToggleFavorite: (notebookId: string) => void;
  onPinPrimaryDiary: (notebookId: string) => void;
  onRename: (notebookId: string, newTitle: string) => void;
  onMoveFolder: (notebookId: string, folderId: string | null) => void;
  onUpdateTags: (notebookId: string, tags: string[]) => void;
  onDelete: (notebookId: string) => void;
}

export function NotebookCard({
  notebook,
  folders,
  onOpen,
  onToggleFavorite,
  onPinPrimaryDiary,
  onRename,
  onMoveFolder,
  onUpdateTags,
  onDelete,
}: NotebookCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [movingFolder, setMovingFolder] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (cardRef.current && !cardRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
        setMovingFolder(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [menuOpen]);

  const handleRename = () => {
    setMenuOpen(false);
    const next = window.prompt('새 노트북 이름', notebook.title);
    if (next && next.trim()) {
      onRename(notebook.id, next.trim());
    }
  };

  const handleEditTags = () => {
    setMenuOpen(false);
    const next = window.prompt(
      '태그를 쉼표(,)로 구분해 입력하세요',
      notebook.tags.join(', '),
    );
    if (next !== null) {
      const parsed = next
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      onUpdateTags(notebook.id, Array.from(new Set(parsed)));
    }
  };

  const handleDelete = () => {
    setMenuOpen(false);
    if (window.confirm(`"${notebook.title}" 노트를 삭제하시겠습니까?`)) {
      onDelete(notebook.id);
    }
  };

  const dateText = new Date(notebook.updatedAt).toLocaleDateString('ko-KR', {
    month: 'short',
    day: 'numeric',
  });

  return (
    <article className="notebook-card" ref={cardRef}>
      <button
        type="button"
        className="notebook-cover-btn"
        onClick={() => onOpen(notebook.id)}
        aria-label={`${notebook.title} 열기`}
      >
        {notebook.isPrimaryDiary && (
          <div className="notebook-card-badges">
            <span className="notebook-badge-pill">
              <CalendarCheck size={12} />
              대표 다이어리
            </span>
          </div>
        )}

        {notebook.thumbnailDataUrl ? (
          <img
            className="notebook-cover-thumb"
            src={notebook.thumbnailDataUrl}
            alt={notebook.title}
          />
        ) : (
          <div
            className="notebook-cover-solid"
            style={{ backgroundColor: notebook.coverColor }}
          >
            <span className="notebook-cover-solid-title">{notebook.title}</span>
            <span className="notebook-cover-solid-badge">
              {notebook.hasSourcePdf ? 'PDF' : '노트북'} · {notebook.pages.length}p
            </span>
          </div>
        )}
      </button>

      <div className="notebook-card-info">
        <div className="notebook-card-text">
          <h3 className="notebook-card-title" title={notebook.title}>
            {notebook.title}
          </h3>
          <div className="notebook-card-sub">
            {notebook.pages.length}쪽 · {dateText}
            {notebook.tags.length > 0 ? ` · #${notebook.tags[0]}` : ''}
          </div>
        </div>

        <div className="notebook-card-actions">
          <button
            type="button"
            className={`icon-btn ${notebook.favorite ? 'is-active' : ''}`}
            onClick={() => onToggleFavorite(notebook.id)}
            aria-label="즐겨찾기 토글"
            title="즐겨찾기"
          >
            <Star
              size={15}
              fill={notebook.favorite ? 'currentColor' : 'none'}
            />
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={() => {
              setMenuOpen((v) => !v);
              setMovingFolder(false);
            }}
            aria-label="노트북 메뉴"
            title="더보기"
          >
            <MoreVertical size={15} />
          </button>
        </div>
      </div>

      {menuOpen && (
        <div className="notebook-menu-popover" role="menu">
          {!movingFolder ? (
            <>
              <button
                type="button"
                className="menu-item-btn"
                onClick={handleRename}
              >
                <Pencil size={14} /> 이름 변경
              </button>
              <button
                type="button"
                className="menu-item-btn"
                onClick={() => {
                  onPinPrimaryDiary(notebook.id);
                  setMenuOpen(false);
                }}
              >
                <CalendarCheck size={14} /> 대표 다이어리로 지정
              </button>
              <button
                type="button"
                className="menu-item-btn"
                onClick={() => setMovingFolder(true)}
              >
                <FolderInput size={14} /> 폴더 이동
              </button>
              <button
                type="button"
                className="menu-item-btn"
                onClick={handleEditTags}
              >
                <Tag size={14} /> 태그 편집
              </button>
              <button
                type="button"
                className="menu-item-btn is-danger"
                onClick={handleDelete}
              >
                <Trash2 size={14} /> 삭제
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="menu-item-btn"
                onClick={() => {
                  onMoveFolder(notebook.id, null);
                  setMenuOpen(false);
                  setMovingFolder(false);
                }}
              >
                미분류 (루트)
              </button>
              {folders.map((fld) => (
                <button
                  key={fld.id}
                  type="button"
                  className="menu-item-btn"
                  onClick={() => {
                    onMoveFolder(notebook.id, fld.id);
                    setMenuOpen(false);
                    setMovingFolder(false);
                  }}
                >
                  {fld.name}
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </article>
  );
}
