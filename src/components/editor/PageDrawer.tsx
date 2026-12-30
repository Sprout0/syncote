import { useEffect, useRef, useState } from 'react';
import {
  Calendar,
  CalendarSearch,
  ChevronDown,
  ChevronUp,
  Copy,
  FolderInput,
  LayoutGrid,
  List,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import { TEMPLATE_LABELS } from '../../db/defaults.ts';
import { autoDetectPdfDates, buildSequentialDateMap } from '../../engine/dateDetect.ts';
import { PageList } from './PageList.tsx';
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
    mergeDateMap,
    insertTemplatePage,
    movePageOrder,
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
  const [footerPanel, setFooterPanel] = useState<'dates' | 'add' | null>(null);
  const toggleFooterPanel = (panel: 'dates' | 'add') => setFooterPanel((v) => (v === panel ? null : panel));
  const [seqStartDate, setSeqStartDate] = useState<string>(getTodayDateKey());
  const [detecting, setDetecting] = useState(false);

  // Choosing several pages; belongs to one notebook
  const [selection, setSelection] = useState<{ notebookId: string; ids: ReadonlySet<string> } | null>(null);
  const [transferMode, setTransferMode] = useState<'move' | 'copy' | null>(null);
  if (selection && selection.notebookId !== notebook.id) {
    setSelection(null);
    setTransferMode(null);
  }
  const selecting = Boolean(selection) && tab === 'pages';
  // In page order; without pages that are gone by now
  const selectedIds = notebook.pages.map((p) => p.pageId).filter((id) => selection?.ids.has(id));
  const allSelected = selectedIds.length === notebook.pages.length;
  const select = (ids: Iterable<string>) => setSelection({ notebookId: notebook.id, ids: new Set(ids) });
  const endSelection = () => {
    setSelection(null);
    setTransferMode(null);
  };

  const toggleSelected = (id: string) =>
    select(selectedIds.includes(id) ? selectedIds.filter((s) => s !== id) : [...selectedIds, id]);

  const bookmarkedPages = notebook.pages.filter((p) => p.bookmarked);

  // Start at the page on screen, not at the first one
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const body = bodyRef.current;
    const pageId = useAppStore.getState().currentPageId;
    const item = [...(body?.querySelectorAll<HTMLElement>('[data-page-id]') ?? [])].find(
      (el) => el.dataset.pageId === pageId,
    );
    if (!body || !item) return;
    body.scrollTop += item.getBoundingClientRect().top - body.getBoundingClientRect().top - 4;
  }, [tab, pageView]);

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
        showToast('PDF 텍스트에서 날짜를 찾지 못했습니다. 아래 하루씩 연결을 이용해 보세요.');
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
      className={`page-drawer is-pages ${tab === 'pages' && pageView === 'grid' ? 'is-grid' : ''}`}
      aria-label="페이지 관리 서랍"
    >
      <div className="page-drawer-tabs">
        {(
          [
            ['pages', '페이지'],
            ['bookmarks', '북마크'],
            ['outline', '목차'],
            ['search', '검색'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            id={`tab-page-${value}`}
            className={`page-drawer-tab ${tab === value ? 'is-active' : ''}`}
            aria-pressed={tab === value}
            onClick={() => setTab(value)}
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          className="icon-btn bar-btn"
          onClick={() => setPageDrawerOpen(false)}
          aria-label="페이지 서랍 닫기"
        >
          <X size={20} />
        </button>
      </div>

      {tab === 'pages' && (
        <div className="page-drawer-tools">
          <span className="page-drawer-count">전체 {notebook.pages.length}쪽</span>
          <button
            type="button"
            id="btn-select-pages"
            className={`page-drawer-select ${selecting ? 'is-active' : ''}`}
            aria-pressed={selecting}
            onClick={() => (selecting ? endSelection() : select([]))}
          >
            선택
          </button>
          <div className="drawer-view-toggle" role="group" aria-label="페이지 보기 방식">
            {(
              [
                ['list', '목록으로 보기', List],
                ['grid', '미리보기로 보기', LayoutGrid],
              ] as const
            ).map(([value, label, Icon]) => (
              <button
                key={value}
                type="button"
                id={`btn-page-view-${value}`}
                className={pageView === value ? 'is-active' : ''}
                aria-pressed={pageView === value}
                aria-label={label}
                title={label}
                onClick={() => setPageView(value)}
              >
                <Icon size={18} />
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="page-drawer-body" ref={bodyRef}>
        {tab === 'pages' &&
          (pageView === 'grid' ? (
            <PageThumbnailGrid
              notebook={notebook}
              docFor={docFor}
              pagesData={pagesData}
              currentPageId={currentPageId}
              onJumpToPageId={onJumpToPageId}
              onMovePage={(from, to) => void movePageOrder(from, to)}
              selected={selecting ? selection?.ids : null}
              onToggleSelect={toggleSelected}
            />
          ) : (
            <PageList
              notebook={notebook}
              pages={notebook.pages}
              docFor={docFor}
              onJumpToPageId={onJumpToPageId}
              canReorder
              selected={selecting ? selection?.ids : null}
              onToggleSelect={toggleSelected}
            />
          ))}

        {tab === 'bookmarks' &&
          (bookmarkedPages.length === 0 ? (
            <p className="page-drawer-empty">
              북마크한 페이지가 없습니다. 화면 아래 이동 바나 페이지 목록에서 북마크를 눌러 추가해 보세요.
            </p>
          ) : (
            <PageList
              notebook={notebook}
              pages={bookmarkedPages}
              docFor={docFor}
              onJumpToPageId={onJumpToPageId}
              canReorder={false}
            />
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
            <p className="page-drawer-empty">
              이 노트에는 목차가 없습니다. 페이지 목록이나 페이지 안의 링크로 이동해 주세요.
            </p>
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
                <span style={{ color: 'var(--text-muted)', marginLeft: 6, fontSize: 12.5 }}>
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
      {tab === 'pages' && !selecting && (
        <div className="page-drawer-footer">
          {footerPanel === 'dates' && (
            <div className="drawer-date-tools">
              {notebook.hasSourcePdf && (
                <button
                  type="button"
                  id="btn-auto-detect-dates"
                  className="btn"
                  disabled={detecting || !notebook.pages.some((p) => docFor(p))}
                  onClick={() => void handleAutoDetectDates()}
                >
                  <CalendarSearch size={16} />
                  {detecting ? '날짜 찾는 중...' : 'PDF 글자에서 날짜 자동으로 찾기'}
                </button>
              )}
              <div className="drawer-date-help">
                지금 쪽({currentIdx + 1}쪽)부터 하루에 한 쪽씩 붙입니다. 첫날을 고르세요.
              </div>
              <div className="drawer-date-row">
                <input
                  type="date"
                  className="text-input"
                  value={seqStartDate}
                  onChange={(e) => setSeqStartDate(e.target.value)}
                  aria-label="연속 날짜 시작일"
                />
                <button
                  type="button"
                  id="btn-seq-map-dates"
                  className="btn"
                  onClick={() => void handleSequentialMap()}
                >
                  하루씩 연결
                </button>
              </div>
            </div>
          )}
          <button
            type="button"
            id="btn-date-link"
            className="drawer-date-link"
            aria-expanded={footerPanel === 'dates'}
            onClick={() => toggleFooterPanel('dates')}
          >
            <Calendar size={18} />
            <span>날짜 연결</span>
            <span className="drawer-date-count">{Object.keys(notebook.dateMap).length}일 연결됨</span>
            {footerPanel === 'dates' ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
          </button>
          {footerPanel === 'add' && (
            <div className="add-page-choices" role="group" aria-label="추가할 속지">
              {TEMPLATES.map((tpl) => (
                <button
                  key={tpl}
                  type="button"
                  id={`add-page-${tpl}`}
                  className="template-choice-btn"
                  onClick={() => {
                    setFooterPanel(null);
                    void insertTemplatePage(tpl);
                  }}
                >
                  {TEMPLATE_LABELS[tpl].replace(/ \(.*\)$/, '')}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            id="btn-add-template-page"
            className="btn btn-primary"
            aria-expanded={footerPanel === 'add'}
            onClick={() => toggleFooterPanel('add')}
          >
            <Plus size={18} /> 페이지 추가
          </button>
        </div>
      )}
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
