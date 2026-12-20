import { useEffect, useRef, useState } from 'react';
import { FileText, Search, Type, X } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist/types/src/display/api';
import {
  MAX_SEARCH_HITS,
  compactQuery,
  getPdfPageTextIndex,
  searchPdfPageIndex,
  searchTextElements,
  type SearchHit,
} from '../../engine/pageSearch.ts';
import { useAppStore } from '../../store/useAppStore.ts';
import type { NotebookMeta } from '../../types/schema.ts';

interface PageSearchPanelProps {
  notebook: NotebookMeta;
  pdfDoc: PDFDocumentProxy | null;
  onJumpToPageId: (pageId: string) => void;
}

const SEARCH_DEBOUNCE_MS = 250;

/** Drawer tab: find words in the PDF text layer and in text/checklist boxes */
export function PageSearchPanel({ notebook, pdfDoc, onJumpToPageId }: PageSearchPanelProps) {
  const pagesData = useAppStore((s) => s.pagesData);
  const setSearchHighlight = useAppStore((s) => s.setSearchHighlight);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [searchedQuery, setSearchedQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const q = query;
    const timer = window.setTimeout(() => {
      void (async () => {
        if (!compactQuery(q)) {
          setHits([]);
          setProgress(null);
          setSearchedQuery('');
          return;
        }
        // Text boxes are in memory: show them at once, then add PDF hits page by page
        const textHits = searchTextElements(notebook.pages, pagesData, q);
        let pdfHits: SearchHit[] = [];
        const publish = () => {
          const merged = [...textHits, ...pdfHits]
            .sort((a, b) => a.pageIndex - b.pageIndex || (a.source === 'text' ? -1 : 1))
            .slice(0, MAX_SEARCH_HITS);
          setHits(merged);
        };
        setSearchedQuery(q);
        publish();
        const pdfPages = pdfDoc
          ? notebook.pages
              .map((page, pageIndex) => ({ page, pageIndex }))
              .filter(({ page }) => page.sourceType === 'pdf' && page.pdfPageNumber)
          : [];
        if (!pdfDoc || pdfPages.length === 0) {
          setProgress(null);
          return;
        }
        setProgress({ done: 0, total: pdfPages.length });
        for (let i = 0; i < pdfPages.length; i += 1) {
          if (cancelled) return;
          const { page, pageIndex } = pdfPages[i];
          try {
            const index = await getPdfPageTextIndex(pdfDoc, page.pdfPageNumber!, page.rotation);
            if (cancelled) return;
            pdfHits = pdfHits.concat(searchPdfPageIndex(index, page, pageIndex, q));
          } catch {
            // Unreadable page: skip it, keep searching the rest
          }
          if (cancelled) return;
          if (i % 8 === 7 || i === pdfPages.length - 1) {
            publish();
            setProgress({ done: i + 1, total: pdfPages.length });
          }
          if (textHits.length + pdfHits.length >= MAX_SEARCH_HITS) break;
        }
        if (!cancelled) {
          publish();
          setProgress(null);
        }
      })();
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, notebook.pages, pagesData, pdfDoc]);

  const openHit = (hit: SearchHit) => {
    onJumpToPageId(hit.pageId);
    setSearchHighlight({ pageId: hit.pageId, rects: hit.rects });
  };

  const hasQuery = compactQuery(query).length > 0;

  return (
    <div className="page-search">
      <div className="page-search-box">
        <Search size={15} aria-hidden="true" />
        <input
          ref={inputRef}
          id="input-page-search"
          type="search"
          className="page-search-input"
          placeholder="PDF 글자 · 텍스트 상자 검색"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && hits[0]) openHit(hits[0]);
          }}
          aria-label="노트 안에서 검색"
        />
        {query && (
          <button
            type="button"
            className="icon-btn"
            style={{ width: 24, height: 24 }}
            onClick={() => {
              setQuery('');
              inputRef.current?.focus();
            }}
            aria-label="검색어 지우기"
          >
            <X size={13} />
          </button>
        )}
      </div>

      <div className="page-search-status" aria-live="polite">
        {progress
          ? `PDF 글자 찾는 중… ${progress.done}/${progress.total}쪽`
          : hasQuery && searchedQuery === query
            ? hits.length >= MAX_SEARCH_HITS
              ? `결과 ${MAX_SEARCH_HITS}개 이상 (앞쪽부터 표시)`
              : `결과 ${hits.length}개`
            : !hasQuery
              ? '손글씨는 검색되지 않습니다. PDF 속 글자와 텍스트 상자만 찾아요.'
              : ''}
      </div>

      <ul className="page-search-results">
        {hits.map((hit, i) => (
          <li key={`${hit.pageId}-${hit.elementId ?? 'pdf'}-${i}`}>
            <button
              type="button"
              className="page-search-hit"
              onClick={() => openHit(hit)}
            >
              <span className="page-search-hit-meta">
                {hit.source === 'text' ? <Type size={12} /> : <FileText size={12} />}
                {hit.pageIndex + 1}쪽 · {hit.source === 'text' ? '텍스트 상자' : 'PDF'}
              </span>
              <span className="page-search-hit-text">
                {hit.before}
                <mark>{hit.match}</mark>
                {hit.after}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
