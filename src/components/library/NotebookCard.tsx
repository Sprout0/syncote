import { useEffect, useRef, useState } from 'react';
import {
  CalendarCheck,
  Copy,
  FolderInput,
  MoreVertical,
  Pencil,
  RotateCcw,
  Star,
  Tag,
  Trash2,
} from 'lucide-react';
import type { Folder, NotebookMeta } from '../../types/schema.ts';
import { getTrashRemainingDays } from '../../utils/pageOps.ts';
import { FolderGlyph } from './FolderGlyph.tsx';
import { askConfirm, askText } from '../../utils/askDialog.ts';

const MENU_WIDTH = 224;

interface NotebookCardProps {
  notebook: NotebookMeta;
  folders: Folder[];
  onOpen: (notebookId: string) => void;
  onToggleFavorite: (notebookId: string) => void;
  onPinPrimaryDiary: (notebookId: string) => void;
  onRename: (notebookId: string, newTitle: string) => void;
  onDuplicate: (notebookId: string) => void;
  onMoveFolder: (notebookId: string, folderId: string | null) => void;
  onUpdateTags: (notebookId: string, tags: string[]) => void;
  onTrash: (notebookId: string) => void;
  onRestore?: (notebookId: string) => void;
  onPermanentDelete?: (notebookId: string) => void;
}

export function NotebookCard({
  notebook,
  folders,
  onOpen,
  onToggleFavorite,
  onPinPrimaryDiary,
  onRename,
  onDuplicate,
  onMoveFolder,
  onUpdateTags,
  onTrash,
  onRestore,
  onPermanentDelete,
}: NotebookCardProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  // Opens to the right on cards at the left edge of a narrow screen
  const [menuFromLeft, setMenuFromLeft] = useState(false);
  const [movingFolder, setMovingFolder] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  const isTrashed = Boolean(notebook.trashedAt);
  const remainingDays =
    typeof notebook.trashedAt === 'number'
      ? getTrashRemainingDays(notebook.trashedAt)
      : null;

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

  const handleRename = async () => {
    setMenuOpen(false);
    const next = await askText({ title: '노트 이름 바꾸기', initial: notebook.title, confirmLabel: '저장' });
    if (next) onRename(notebook.id, next);
  };

  const handleEditTags = async () => {
    setMenuOpen(false);
    const next = await askText({
      title: '태그 편집',
      message: '쉼표(,)로 나누어 적어 주세요. 모두 지우면 태그가 없어집니다.',
      initial: notebook.tags.join(', '),
      placeholder: '예: 일기, 2027',
      allowEmpty: true,
      confirmLabel: '저장',
    });
    if (next !== null) {
      const parsed = next
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      onUpdateTags(notebook.id, Array.from(new Set(parsed)));
    }
  };

  const handleTrash = async () => {
    setMenuOpen(false);
    const ok = await askConfirm({
      title: '노트를 휴지통으로 옮길까요?',
      message: `"${notebook.title}"\n30일 안에는 휴지통에서 되돌릴 수 있습니다.`,
      confirmLabel: '휴지통으로',
      danger: true,
    });
    if (ok) onTrash(notebook.id);
  };

  const handlePermanentDelete = async () => {
    const ok = await askConfirm({
      title: '노트를 영구 삭제할까요?',
      message: `"${notebook.title}"\n삭제하면 되돌릴 수 없습니다.`,
      confirmLabel: '영구 삭제',
      danger: true,
    });
    if (ok) onPermanentDelete?.(notebook.id);
  };

  const dateText = new Date(notebook.updatedAt).toLocaleDateString('ko-KR', {
    month: 'short',
    day: 'numeric',
  });

  return (
    <article
      className={`notebook-card ${isTrashed ? 'is-trashed' : ''}`}
      ref={cardRef}
    >
      <div className="notebook-cover">
        <button
          type="button"
          className="notebook-cover-btn"
          onClick={() => onOpen(notebook.id)}
          aria-label={isTrashed ? `${notebook.title} (휴지통)` : `${notebook.title} 열기`}
        >
          {isTrashed && remainingDays !== null && (
            <span className="notebook-badge-pill is-trash">
              <Trash2 size={12} />
              {remainingDays === 0 ? '오늘 영구 삭제 예정' : `${remainingDays}일 후 영구 삭제`}
            </span>
          )}
          {notebook.thumbnailDataUrl ? (
            <img className="notebook-cover-thumb" src={notebook.thumbnailDataUrl} alt="" />
          ) : (
            <span
              className="notebook-cover-solid"
              style={{ backgroundColor: notebook.coverColor }}
            >
              <span className="notebook-cover-solid-title">{notebook.title}</span>
            </span>
          )}
        </button>
        {!isTrashed && (
          <button
            type="button"
            className={`notebook-star ${notebook.favorite ? 'is-on' : ''} ${
              notebook.thumbnailDataUrl ? '' : 'is-on-color'
            }`}
            onClick={() => onToggleFavorite(notebook.id)}
            aria-label={`${notebook.title} 즐겨찾기`}
            aria-pressed={notebook.favorite}
            title="즐겨찾기"
          >
            <Star size={19} fill={notebook.favorite ? 'currentColor' : 'none'} />
          </button>
        )}
      </div>

      <div className="notebook-card-info">
        <div className="notebook-card-text">
          <h3 className="notebook-card-title" title={notebook.title}>
            {notebook.title}
          </h3>
          {notebook.isPrimaryDiary && !isTrashed && (
            <div className="notebook-card-primary">대표 다이어리</div>
          )}
          <div className="notebook-card-sub">
            {notebook.pages.length}쪽 · {dateText}
          </div>
        </div>

        {!isTrashed && (
          <button
            type="button"
            className="notebook-menu-btn"
            onClick={(e) => {
              setMenuFromLeft(e.currentTarget.getBoundingClientRect().right < MENU_WIDTH + 8);
              setMenuOpen((v) => !v);
              setMovingFolder(false);
            }}
            aria-label="노트북 메뉴"
            aria-expanded={menuOpen}
            title="더보기"
          >
            <MoreVertical size={18} />
          </button>
        )}

        {!isTrashed && menuOpen && (
          <div
            className={`notebook-menu-popover ${menuFromLeft ? 'is-from-left' : ''}`}
            style={{ width: MENU_WIDTH }}
            role="menu"
          >
            {!movingFolder ? (
              <>
                <button
                  type="button"
                  className="menu-item-btn"
                  onClick={handleRename}
                >
                  <Pencil size={17} /> 이름 변경
                </button>
                <button
                  type="button"
                  className="menu-item-btn"
                  onClick={() => {
                    setMenuOpen(false);
                    onDuplicate(notebook.id);
                  }}
                >
                  <Copy size={17} /> 복제
                </button>
                <button
                  type="button"
                  className="menu-item-btn"
                  onClick={() => {
                    onPinPrimaryDiary(notebook.id);
                    setMenuOpen(false);
                  }}
                >
                  <CalendarCheck size={17} /> 대표 다이어리로 지정
                </button>
                <button
                  type="button"
                  className="menu-item-btn"
                  onClick={() => setMovingFolder(true)}
                >
                  <FolderInput size={17} /> 폴더 이동
                </button>
                <button
                  type="button"
                  className="menu-item-btn"
                  onClick={handleEditTags}
                >
                  <Tag size={17} /> 태그 편집
                </button>
                <button
                  type="button"
                  className="menu-item-btn is-danger"
                  onClick={handleTrash}
                >
                  <Trash2 size={17} /> 휴지통으로 이동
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
                    <FolderGlyph color={fld.color} size={17} /> {fld.name}
                  </button>
                ))}
              </>
            )}
          </div>
        )}
      </div>

      {isTrashed && (
        <div className="trash-card-actions">
          <button
            type="button"
            className="btn btn-trash-restore"
            onClick={() => onRestore?.(notebook.id)}
          >
            <RotateCcw size={13} /> 복원
          </button>
          <button
            type="button"
            className="btn btn-trash-purge"
            onClick={handlePermanentDelete}
          >
            <Trash2 size={13} /> 영구 삭제
          </button>
        </div>
      )}
    </article>
  );
}
