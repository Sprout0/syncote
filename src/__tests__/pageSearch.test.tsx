import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PageSearchPanel } from '../components/editor/PageSearchPanel.tsx';
import {
  buildPdfPageTextIndex,
  buildSnippet,
  findMatchRanges,
  rectsForRange,
  searchPdfPageIndex,
  searchTextElements,
} from '../engine/pageSearch.ts';
import { useAppStore } from '../store/useAppStore.ts';
import {
  SYNCOTE_SCHEMA_VERSION,
  type NotebookMeta,
  type PageData,
  type PageRef,
  type TextElement,
} from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const page = (pageId: string): PageRef => ({
  pageId,
  sourceType: 'template',
  template: 'lined',
  widthPt: 600,
  heightPt: 800,
  rotation: 0,
});

const textEl = (id: string, patch: Partial<TextElement>): TextElement =>
  ({
    id,
    kind: 'text',
    x: 0.1,
    y: 0.2,
    w: 0.3,
    h: 0.05,
    rotation: 0,
    mode: 'text',
    text: '',
    checklist: [],
    fontFamily: 'sans',
    fontSize: 16,
    color: '#000000',
    ...patch,
  }) as TextElement;

const data = (pageId: string, elements: TextElement[]): PageData => ({
  schemaVersion: SYNCOTE_SCHEMA_VERSION,
  pageId,
  notebookId: 'nb',
  revision: 1,
  updatedAt: 1,
  strokes: [],
  elements,
});

const noDoc = () => null;

describe('search matching', () => {
  it('ignores case and whitespace and maps back to the original text', () => {
    expect(findMatchRanges('Hello World', 'world')).toEqual([[6, 11]]);
    // Glyph-per-item Korean PDF text: "오 늘 의 할 일"
    expect(findMatchRanges('오 늘 의 할 일', '오늘의')).toEqual([[0, 5]]);
    expect(findMatchRanges('to do list', 'todo')).toEqual([[0, 5]]);
    expect(findMatchRanges('aaa', 'a')).toHaveLength(3);
    expect(findMatchRanges('abc', '   ')).toEqual([]);
  });

  it('matches decomposed (NFD) Hangul against typed input', () => {
    const nfd = '오늘'.normalize('NFD');
    const ranges = findMatchRanges(`메모 ${nfd} 끝`, '오늘');
    expect(ranges).toHaveLength(1);
    const [s, e] = ranges[0];
    expect(`메모 ${nfd} 끝`.slice(s, e).normalize('NFC')).toBe('오늘');
  });

  it('builds a snippet with ellipses only when trimmed', () => {
    expect(buildSnippet('short text', 6, 10)).toEqual({ before: 'short ', match: 'text', after: '' });
    const long = `${'가'.repeat(40)}찾기${'나'.repeat(40)}`;
    const snip = buildSnippet(long, 40, 42, 5);
    expect(snip.before).toBe('…가가가가가');
    expect(snip.match).toBe('찾기');
    expect(snip.after).toBe('나나나나나…');
  });
});

describe('text box search', () => {
  it('finds text and checklist boxes in page order', () => {
    const pages = [page('p1'), page('p2')];
    const pagesData = {
      p1: data('p1', [textEl('t1', { text: '장보기: 우유, 빵' })]),
      p2: data('p2', [
        textEl('t2', {
          mode: 'checklist',
          checklist: [
            { id: 'c1', text: '우유 사기', checked: false },
            { id: 'c2', text: '운동', checked: true },
          ],
          rotation: 15,
        }),
      ]),
    };
    const hits = searchTextElements(pages, pagesData, '우유');
    expect(hits.map((h) => [h.pageId, h.elementId])).toEqual([
      ['p1', 't1'],
      ['p2', 't2'],
    ]);
    expect(hits[1].rects[0]).toMatchObject({ x: 0.1, y: 0.2, rotation: 15 });
    expect(searchTextElements(pages, pagesData, '없는말')).toEqual([]);
  });
});

describe('PDF text index', () => {
  // Fake 600×800 page, PDF y axis up → viewport y down
  const toViewport = (x: number, y: number): [number, number] => [x, 800 - y];
  const items = [
    { str: 'Daily', transform: [12, 0, 0, 12, 60, 700], width: 30, height: 12 },
    { str: ' ', transform: [12, 0, 0, 12, 90, 700], width: 3, height: 12 },
    { str: 'Plan', transform: [12, 0, 0, 12, 93, 700], width: 24, height: 12, hasEOL: true },
    { str: '오', transform: [10, 0, 0, 10, 60, 600], width: 10, height: 10 },
    { str: '늘', transform: [10, 0, 0, 10, 70, 600], width: 10, height: 10 },
  ];

  it('concatenates items and places them in normalised page space', () => {
    const index = buildPdfPageTextIndex(items, toViewport, 600, 800);
    expect(index.text).toBe('Daily Plan\n오늘');
    const daily = index.items[0].rect;
    expect(daily.x).toBeCloseTo(60 / 600, 5);
    expect(daily.w).toBeCloseTo(30 / 600, 5);
    // Glyph box spans from a little below the baseline up to the font height
    expect(daily.y).toBeCloseTo((800 - 712) / 800, 5);
  });

  it('turns a match into one merged mark per line', () => {
    const index = buildPdfPageTextIndex(items, toViewport, 600, 800);
    const hits = searchPdfPageIndex(index, page('p1'), 0, '오늘');
    expect(hits).toHaveLength(1);
    expect(hits[0].rects).toHaveLength(1);
    expect(hits[0].rects[0].x).toBeCloseTo(60 / 600, 5);
    expect(hits[0].rects[0].w).toBeCloseTo(20 / 600, 5);

    // Partial item: "Pla" of "Plan"
    const partial = rectsForRange(index, 6, 9);
    expect(partial[0].x).toBeCloseTo(93 / 600, 5);
    expect(partial[0].w).toBeCloseTo((24 * 3) / 4 / 600, 5);
  });
});

describe('search panel', () => {
  let container: HTMLDivElement;
  let root: Root;
  const notebook = {
    schemaVersion: SYNCOTE_SCHEMA_VERSION,
    id: 'nb',
    title: '검색',
    folderId: null,
    tags: [],
    favorite: false,
    isPrimaryDiary: false,
    coverColor: '#2c3e50',
    viewMode: 'single',
    hasSourcePdf: false,
    pages: [page('p1'), page('p2')],
    dateMap: {},
    createdAt: 1,
    updatedAt: 1,
  } as unknown as NotebookMeta;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    useAppStore.setState({
      pagesData: {
        p1: data('p1', [textEl('t1', { text: '회의 메모' })]),
        p2: data('p2', [textEl('t2', { text: '주간 회의 정리' })]),
      },
      searchHighlight: null,
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('lists hits and jumps + marks the page on tap', async () => {
    const jumps: string[] = [];
    act(() =>
      root.render(
        <PageSearchPanel notebook={notebook} docFor={noDoc} onJumpToPageId={(id) => jumps.push(id)} />,
      ),
    );
    const input = container.querySelector<HTMLInputElement>('#input-page-search')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(input, '회의');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 350));
    });
    const results = container.querySelectorAll<HTMLButtonElement>('.page-search-hit');
    expect(results).toHaveLength(2);
    expect(results[1].textContent).toContain('2쪽');
    expect(container.querySelector('.page-search-status')!.textContent).toBe('결과 2개');

    act(() => results[1].click());
    expect(jumps).toEqual(['p2']);
    const hl = useAppStore.getState().searchHighlight;
    expect(hl?.pageId).toBe('p2');
    expect(hl?.rects[0]).toMatchObject({ x: 0.1, y: 0.2 });
  });
});
