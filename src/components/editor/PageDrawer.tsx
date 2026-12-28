import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  CalendarPlus,
  CalendarSearch,
  LayoutGrid,
  List,
  ListChecks,
  Copy,
  FolderInput,
  FilePlus2,
  RotateCw,
  Trash2,
  X,
} from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import { TEMPLATE_LABELS } from '../../db/defaults.ts';
import { autoDetectPdfDates, buildSequentialDateMap } from '../../engine/dateDetect.ts';
import { getPageSummaryLabel } from '../../utils/pageOps.ts';
import { PageSearchPanel } from './PageSearchPanel.tsx';
import { PageTransferModal } from './PageTransferModal.tsx';
import { PageThumbnailGrid } from './PageThumbnailGrid.tsx';
import { channelStorageKey } from '../../utils/appChannel.ts';
import { useAppStore } from '../../store/useAppStore.ts';
import type { NotebookMeta, PageRef, PaperTemplate, PdfOutlineItem } from '../../types/schema.ts';
import { getTodayDateKey } from '../../utils/pageOps.ts';

interface PageDrawerProps {
  notebook: NotebookMeta;
  docFor: (page: PageRef) => PDFDocumentProxy | null;
  outline: PdfOutlineItem[];
  onJumpToPageId: (pageId: string) => void;
  onJumpToPdfPageNumber: (pdfPageNumber: number) => void;
}

const VIEW_KEY = 'page-drawer-view';

function loadPageView(): 'list' | 'grid' {
  try {
    return localStorage.getItem(channelStorageKey(VIEW_KEY)) === 'grid' ? 'grid' : 'list';
  } catch {
    return 'list';
  }
}

const TEMPLATES: PaperTemplate[] = ['lined', 'grid', 'dot', 'blank', 'cornell'];

export function PageDrawer({
  notebook,
  docFor,
  outline,
  onJumpToPageId,
  onJumpToPdfPageNumber,
}: PageDrawerProps) {
  const {
    currentPageId,
    setPageDrawerOpen,
    togglePageBookmark,
    mapPageToTodayDate,
    mergeDateMap,
    insertTemplatePage,
    duplicatePage,
    rotatePage,
    movePageOrder,
    deletePage,
    deletePages,
    showToast,
  } = useAppStore();

  const pagesData = useAppStore((s) => s.pagesData);
  const [pageView, setPageViewState] = useState<'list' | 'grid'>(loadPageView);
  const setPageView = (v: 'list' | 'grid') => {
    setPageViewState(v);
    try {
      localStorage.setItem(channelStorageKey(VIEW_KEY), v);
    } catch {
      // ignore (private mode)
    }
  };
  const [tab, setTab] = useState<'pages' | 'bookmarks' | 'outline' | 'search'>('pages');
  const [selectedTemplate, setSelectedTemplate] = useState<PaperTemplate>('lined');
  const [seqStartDate, setSeqStartDate] = useState<string>(getTodayDateKey());
  const [detecting, setDetecting] = useState(false);

  // Choosing several pages (preview grid); belongs to one notebook
  const [selection, setSelection] = useState<{ notebookId: string; ids: ReadonlySet<string> } | null>(null);
  const [transferMode, setTransferMode] = useState<'move' | 'copy' | null>(null);
  if (selection && selection.notebookId !== notebook.id) {
    setSelection(null);
    setTransferMode(null);
  }
  const selecting = Boolean(selection) && tab === 'pages' && pageView === 'grid';
  // In page order; without pages that are gone by now
  const selectedIds = notebook.pages.map((p) => p.pageId).filter((id) => selection?.ids.has(id));
  const allSelected = selectedIds.length === notebook.pages.length;
  const select = (ids: Iterable<string>) => setSelection({ notebookId: notebook.id, ids: new Set(ids) });
  const endSelection = () => {
    setSelection(null);
    setTransferMode(null);
  };

  const bookmarkedPages = notebook.pages
    .map((p, idx) => ({ page: p, idx }))
    .filter((item) => item.page.bookmarked);

  const currentIdx = Math.max(
    0,
    notebook.pages.findIndex((p) => p.pageId === currentPageId),
  );

  const handleAutoDetectDates = async () => {
    if (detecting) return;
    setDetecting(true);
    try {
      const detected = await autoDetectPdfDates(docFor, notebook.pages);
      const count = Object.keys(detected).length;
      if (count === 0) {
        showToast('PDF 텍스트에서 날짜를 찾지 못했습니다. 아래 연속 매핑을 이용해 보세요.');
      } else {
        await mergeDateMap(notebook.id, detected);
        showToast(`${count}개의 날짜 페이지를 자동으로 연결했습니다.`);
      }
    } finally {
      setDetecting(false);
    }
  };

  const handleSequentialMap = async () => {
    const mapped = buildSequentialDateMap(notebook.pages, currentIdx, seqStartDate, 1);
    const count = Object.keys(mapped).length;
    if (count > 0) {
      await mergeDateMap(notebook.id, mapped);
      showToast(`${currentIdx + 1}쪽부터 ${count}일치 날짜를 연속 연결했습니다.`);
    }
  };

  return (
    <>
    <aside
      className={`page-drawer ${tab === 'pages' && pageView === 'grid' ? 'is-grid' : ''}`}
      aria-label="페이지 관리 서랍"
    >
      <div className="page-drawer-header">
        <strong style={{ fontSize: 14 }}>페이지 · 목차 · 날짜</strong>
        <button
          type="button"
          className="icon-btn"
          style={{ width: 28, height: 28 }}
          onClick={() => setPageDrawerOpen(false)}
          aria-label="페이지 서랍 닫기"
        >
          <X size={16} />
        </button>
      </div>

      <div className="page-drawer-tabs">
        <button
          type="button"
          className={`page-drawer-tab ${tab === 'pages' ? 'is-active' : ''}`}
          onClick={() => setTab('pages')}
        >
          페이지 ({notebook.pages.length})
        </button>
        <button
          type="button"
          className={`page-drawer-tab ${tab === 'bookmarks' ? 'is-active' : ''}`}
          onClick={() => setTab('bookmarks')}
        >
          북마크 ({bookmarkedPages.length})
        </button>
        <button
          type="button"
          className={`page-drawer-tab ${tab === 'outline' ? 'is-active' : ''}`}
          onClick={() => setTab('outline')}
        >
          목차 ({outline.length})
        </button>
        <button
          type="button"
          id="tab-page-search"
          className={`page-drawer-tab ${tab === 'search' ? 'is-active' : ''}`}
          onClick={() => setTab('search')}
        >
          검색
        </button>
      </div>

      <div className="page-drawer-body">
        {tab === 'pages' && (
          <>
            <div className="drawer-view-toggle" role="group" aria-label="페이지 보기 방식">
              <button
                type="button"
                id="btn-page-view-list"
                className={pageView === 'list' ? 'is-active' : ''}
                aria-pressed={pageView === 'list'}
                onClick={() => setPageView('list')}
              >
                <List size={13} /> 목록
              </button>
              <button
                type="button"
                id="btn-page-view-grid"
                className={pageView === 'grid' ? 'is-active' : ''}
                aria-pressed={pageView === 'grid'}
                onClick={() => setPageView('grid')}
              >
                <LayoutGrid size={13} /> 미리보기
              </button>
              {pageView === 'grid' && (
                <button
                  type="button"
                  id="btn-select-pages"
                  className={selecting ? 'is-active' : ''}
                  aria-pressed={selecting}
                  onClick={() => (selecting ? endSelection() : select([]))}
                >
                  <ListChecks size={13} /> 선택
                </button>
              )}
            </div>
            {/* External PDF Diary Date Mapping Box */}
            <div className="drawer-date-box">
              <div style={{ fontSize: 12, fontWeight: 650, color: 'var(--text-secondary)' }}>
                다이어리 날짜 연결 ({Object.keys(notebook.dateMap).length}일 매핑됨)
              </div>
              {notebook.hasSourcePdf && (
                <button
                  type="button"
                  id="btn-auto-detect-dates"
                  className="btn"
                  style={{ height: 32, fontSize: 12 }}
                  disabled={detecting || !notebook.pages.some((p) => docFor(p))}
                  onClick={() => void handleAutoDetectDates()}
                >
                  <CalendarSearch size={14} />
                  {detecting ? '날짜 탐색 중...' : 'PDF 텍스트 날짜 자동 탐색'}
                </button>
              )}
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  type="date"
                  className="text-input"
                  style={{ height: 30, fontSize: 11.5, padding: '0 6px', flex: 1 }}
                  value={seqStartDate}
                  onChange={(e) => setSeqStartDate(e.target.value)}
                  aria-label="연속 날짜 시작일"
                />
                <button
                  type="button"
                  id="btn-seq-map-dates"
                  className="btn"
                  style={{ height: 30, fontSize: 11.5, padding: '0 8px' }}
                  onClick={() => void handleSequentialMap()}
                  title="현재 페이지부터 하루씩 연속 날짜 지정"
                >
                  연속 매핑
                </button>
              </div>
            </div>

            {pageView === 'grid' && (
              <PageThumbnailGrid
                notebook={notebook}
                docFor={docFor}
                pagesData={pagesData}
                currentPageId={currentPageId}
                onJumpToPageId={onJumpToPageId}
                onMovePage={(from, to) => void movePageOrder(from, to)}
                selected={selecting ? selection?.ids : null}
                onToggleSelect={(id) =>
                  select(selectedIds.includes(id) ? selectedIds.filter((s) => s !== id) : [...selectedIds, id])
                }
              />
            )}

            {pageView === 'list' && notebook.pages.map((pg, idx) => {
              const isCurrent = pg.pageId === currentPageId;
              return (
                <div
                  key={pg.pageId}
                  className={`drawer-page-item ${isCurrent ? 'is-current' : ''}`}
                >
                  <div className="drawer-page-top">
                    <button
                      type="button"
                      className="drawer-page-jump"
                      onClick={() => onJumpToPageId(pg.pageId)}
                    >
                      {getPageSummaryLabel(pg, idx)}
                    </button>
                    <button
                      type="button"
                      className={`icon-btn ${pg.bookmarked ? 'is-active' : ''}`}
                      style={{ width: 26, height: 26 }}
                      onClick={() => void togglePageBookmark(pg.pageId)}
                      title="북마크"
                      aria-label="북마크 토글"
                    >
                      <Bookmark
                        size={13}
                        fill={pg.bookmarked ? 'currentColor' : 'none'}
                      />
                    </button>
                  </div>

                  <div className="drawer-page-controls">
                    <div style={{ display: 'flex', gap: 2 }}>
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 26, height: 26 }}
                        disabled={idx === 0}
                        onClick={() => void movePageOrder(idx, idx - 1)}
                        title="위로 이동"
                        aria-label="위로 이동"
                      >
                        <ArrowUp size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 26, height: 26 }}
                        disabled={idx === notebook.pages.length - 1}
                        onClick={() => void movePageOrder(idx, idx + 1)}
                        title="아래로 이동"
                        aria-label="아래로 이동"
                      >
                        <ArrowDown size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 26, height: 26 }}
                        onClick={() => void rotatePage(pg.pageId)}
                        title="90° 회전"
                        aria-label="90도 회전"
                      >
                        <RotateCw size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 26, height: 26 }}
                        onClick={() => void duplicatePage(pg.pageId)}
                        title="페이지 복제"
                        aria-label="페이지 복제"
                      >
                        <Copy size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 26, height: 26 }}
                        onClick={() => void mapPageToTodayDate(pg.pageId)}
                        title="이 페이지를 오늘 다이어리 날짜로 연결"
                        aria-label="오늘 날짜로 연결"
                      >
                        <CalendarPlus size={13} />
                      </button>
                    </div>

                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: 26, height: 26, color: 'var(--danger)' }}
                      disabled={notebook.pages.length <= 1}
                      onClick={() => void deletePage(pg.pageId)}
                      title="페이지 삭제"
                      aria-label="페이지 삭제"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              );
            })}
          </>
        )}

        {tab === 'bookmarks' &&
          (bookmarkedPages.length === 0 ? (
            <div style={{ fontSize: 13, color: 'var(--text-muted)', padding: '16px 6px' }}>
              북마크된 페이지가 없습니다. 하단 바 또는 페이지 목록에서 북마크 아이콘을 눌러 추가해 보세요.
            </div>
          ) : (
            bookmarkedPages.map(({ page, idx }) => (
              <button
                key={page.pageId}
                type="button"
                className={`drawer-page-item ${
                  page.pageId === currentPageId ? 'is-current' : ''
                }`}
                style={{ textAlign: 'left', fontWeight: 600, fontSize: 13 }}
                onClick={() => onJumpToPageId(page.pageId)}
              >
                {getPageSummaryLabel(page, idx)}
              </button>
            ))
          ))}

        {tab === 'search' && (
          <PageSearchPanel
            notebook={notebook}
            docFor={docFor}
            onJumpToPageId={onJumpToPageId}
          />
        )}

        {tab === 'outline' &&
          (outline.length === 0 ? (
            <div style={{ fontSize: 13, color: 'var(--text-muted)', padding: '16px 6px' }}>
              이 PDF에는 내장 목차(Outline)가 없습니다. PDF 내부 하이퍼링크 탭이나 페이지 목록을 이용해 이동해 주세요.
            </div>
          ) : (
            outline.map((item) => (
              <button
                key={item.id}
                type="button"
                className="drawer-outline-btn"
                style={{ paddingLeft: `${10 + item.level * 14}px` }}
                onClick={() => onJumpToPdfPageNumber(item.targetPdfPageNumber)}
              >
                {item.title}
                <span style={{ color: 'var(--text-muted)', marginLeft: 6, fontSize: 11.5 }}>
                  p.{item.targetPdfPageNumber}
                </span>
              </button>
            ))
          ))}
      </div>

      {selecting && (
        <div className="page-drawer-footer page-select-bar" role="toolbar" aria-label="선택한 페이지">
          <div className="page-select-top">
            <strong className="page-select-count">{selectedIds.length}쪽 선택</strong>
            <button
              type="button"
              id="btn-select-all"
              className="btn"
              onClick={() => select(allSelected ? [] : notebook.pages.map((p) => p.pageId))}
            >
              {allSelected ? '전체 해제' : '전체 선택'}
            </button>
            <button type="button" id="btn-select-cancel" className="btn" onClick={endSelection}>
              취소
            </button>
          </div>
          <div className="page-select-actions">
            <button
              type="button"
              id="btn-select-move"
              className="btn"
              disabled={selectedIds.length === 0 || allSelected}
              onClick={() => setTransferMode('move')}
            >
              <FolderInput size={14} /> 이동
            </button>
            <button
              type="button"
              id="btn-select-copy"
              className="btn"
              disabled={selectedIds.length === 0}
              onClick={() => setTransferMode('copy')}
            >
              <Copy size={14} /> 복사
            </button>
            <button
              type="button"
              id="btn-select-delete"
              className="btn"
              style={{ color: 'var(--danger)' }}
              disabled={selectedIds.length === 0 || allSelected}
              onClick={() => {
                endSelection();
                void deletePages(selectedIds);
              }}
            >
              <Trash2 size={14} /> 삭제
            </button>
          </div>
        </div>
      )}
      <div className="page-drawer-footer" hidden={selecting}>
        <select
          className="select-input"
          style={{ height: 34, fontSize: 12.5 }}
          value={selectedTemplate}
          onChange={(e) => setSelectedTemplate(e.target.value as PaperTemplate)}
          aria-label="추가할 속지 종류"
        >
          {TEMPLATES.map((tpl) => (
            <option key={tpl} value={tpl}>
              {TEMPLATE_LABELS[tpl]}
            </option>
          ))}
        </select>
        <button
          type="button"
          id="btn-add-template-page"
          className="btn btn-primary"
          onClick={() => void insertTemplatePage(selectedTemplate)}
        >
          <FilePlus2 size={15} /> + 속지 페이지 추가
        </button>
      </div>
    </aside>
    {selecting && transferMode && (
      <PageTransferModal
        notebook={notebook}
        pageIds={selectedIds}
        mode={transferMode}
        onClose={() => setTransferMode(null)}
        onDone={endSelection}
      />
    )}
    </>
  );
}
