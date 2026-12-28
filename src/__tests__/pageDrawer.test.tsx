import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageDrawer } from '../components/editor/PageDrawer.tsx';
import { useAppStore } from '../store/useAppStore.ts';
import { pageDateLabels } from '../utils/pageDates.ts';
import { SYNCOTE_SCHEMA_VERSION, type NotebookMeta, type PageRef } from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const page = (pageId: string, extra: Partial<PageRef> = {}): PageRef => ({
  pageId, sourceType: 'template', template: 'lined', widthPt: 600, heightPt: 800, rotation: 0, ...extra,
});
const notebook = {
  schemaVersion: SYNCOTE_SCHEMA_VERSION,
  id: 'n',
  title: '노트',
  pages: [page('p1'), page('p2', { bookmarked: true }), page('p3', { sourceType: 'pdf', pdfPageNumber: 7 })],
  dateMap: { '2027-01-04': 'p2', '2027-01-05': 'p2', '2027-01-06': 'p2' },
} as unknown as NotebookMeta;

describe('쪽에 연결된 날짜', () => {
  const label = (...dates: string[]) => pageDateLabels(Object.fromEntries(dates.map((d) => [d, 'p']))).p;
  it('이어진 날짜는 처음과 끝만, 떨어진 날짜는 개수로 보인다', () => {
    expect(label('2027-01-04')).toBe('1월 4일');
    expect(label('2027-01-06', '2027-01-04', '2027-01-05')).toBe('1월 4일 – 6일');
    expect(label('2026-12-31', '2027-01-01')).toBe('12월 31일 – 1월 1일');
    expect(label('2027-01-04', '2027-02-10', '2027-03-01')).toBe('1월 4일 외 2일');
    expect(pageDateLabels({})).toEqual({});
  });
  it('여름 시간이 바뀌는 날도 이어진 날짜로 본다', () => {
    expect(label('2027-03-13', '2027-03-14', '2027-03-15')).toBe('3월 13일 – 15일');
  });
});

describe('페이지 서랍', () => {
  const original = useAppStore.getState();
  const jump = vi.fn();
  const calls = {
    movePageOrder: vi.fn(async (_a: number, _b: number) => undefined),
    rotatePage: vi.fn(async (_id: string) => undefined),
    duplicatePage: vi.fn(async (_id: string) => undefined),
    mapPageToTodayDate: vi.fn(async (_id: string) => undefined),
    deletePage: vi.fn(async (_id: string) => undefined),
    togglePageBookmark: vi.fn(async (_id: string) => undefined),
    insertTemplatePage: vi.fn(async (_t: string) => undefined),
  };
  let host: HTMLDivElement;
  let root: Root;
  const $ = <T extends HTMLElement = HTMLButtonElement>(sel: string) => document.querySelector<T>(sel)!;
  const click = (sel: string) => act(() => $(sel).click());
  const rows = () => [...document.querySelectorAll<HTMLElement>('.drawer-page-item')];
  const openMenu = (i: number) => act(() => rows()[i].querySelector<HTMLButtonElement>('.drawer-page-more')!.click());
  const item = (text: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('.page-menu [role="menuitem"]')].find((b) => b.textContent === text)!;

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    useAppStore.setState({ ...calls, notebooks: [notebook], activeNotebookId: 'n', currentPageId: 'p2', pagesData: {} } as never);
    act(() =>
      root.render(
        <PageDrawer notebook={notebook} docFor={() => null} outline={[]} onJumpToPageId={jump} onJumpToPdfPageNumber={vi.fn()} />,
      ),
    );
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    useAppStore.setState(original, true);
  });

  it('목록 한 줄에 그림·쪽 번호·날짜가 보이고 누르면 그 쪽으로 간다', () => {
    expect($('.page-drawer-count').textContent).toBe('전체 3쪽');
    expect([...document.querySelectorAll('.page-drawer-tab')].map((t) => t.textContent)).toEqual(['페이지', '북마크', '목차', '검색']);
    expect(rows().map((r) => r.querySelector('.drawer-page-jump')!.textContent)).toEqual(['1쪽', '2쪽1월 4일 – 6일', '3쪽PDF 7쪽']);
    expect(rows().every((r) => r.querySelector('.thumb-paper'))).toBe(true);
    expect(rows()[1].querySelector('.drawer-page-jump')!.getAttribute('aria-current')).toBe('page');
    act(() => rows()[2].querySelector<HTMLButtonElement>('.drawer-page-jump')!.click());
    expect(jump).toHaveBeenCalledWith('p3');
  });

  it('북마크는 줄에 있고 나머지는 ⋯ 메뉴에 있다', () => {
    const marks = rows().map((r) => r.querySelector('.drawer-page-mark')!.getAttribute('aria-pressed'));
    expect(marks).toEqual(['false', 'true', 'false']);
    act(() => rows()[0].querySelector<HTMLButtonElement>('.drawer-page-mark')!.click());
    expect(calls.togglePageBookmark).toHaveBeenCalledWith('p1');

    openMenu(1);
    expect([...document.querySelectorAll('.page-menu [role="menuitem"]')].map((b) => b.textContent)).toEqual([
      '위로 옮기기', '아래로 옮기기', '돌리기', '복제', '오늘 날짜로 연결', '삭제',
    ]);
    act(() => item('위로 옮기기').click());
    expect(calls.movePageOrder).toHaveBeenCalledWith(1, 0);
    expect(document.querySelector('.page-menu')).toBeNull();
    for (const [text, fn] of [
      ['돌리기', calls.rotatePage], ['복제', calls.duplicatePage], ['오늘 날짜로 연결', calls.mapPageToTodayDate], ['삭제', calls.deletePage],
    ] as const) {
      openMenu(1);
      act(() => item(text).click());
      expect(fn).toHaveBeenCalledWith('p2');
    }
  });

  it('맨 위 쪽은 위로, 맨 아래 쪽은 아래로 옮길 수 없다', () => {
    openMenu(0);
    expect([item('위로 옮기기').disabled, item('아래로 옮기기').disabled]).toEqual([true, false]);
    openMenu(2); // another row's button moves the menu there
    expect(document.querySelectorAll('.page-menu')).toHaveLength(1);
    expect([item('위로 옮기기').disabled, item('아래로 옮기기').disabled]).toEqual([false, true]);
  });

  it('메뉴는 Esc, 바깥 누르기, 목록 밀기로 닫힌다', () => {
    const closes = [
      () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
      () => host.dispatchEvent(new Event('pointerdown', { bubbles: true })),
      () => $('.page-drawer-body').dispatchEvent(new Event('scroll')),
    ];
    for (const close of closes) {
      openMenu(1);
      expect(document.querySelector('.page-menu')).not.toBeNull();
      act(() => void close());
      expect(document.querySelector('.page-menu')).toBeNull();
    }
  });

  it('북마크 탭도 같은 줄로 보인다 (순서 바꾸기 없이)', () => {
    act(() => document.querySelectorAll<HTMLButtonElement>('.page-drawer-tab')[1].click());
    expect(rows().map((r) => r.querySelector('.drawer-page-jump')!.textContent)).toEqual(['2쪽1월 4일 – 6일']);
    openMenu(0);
    expect(item('위로 옮기기')).toBeUndefined();
    act(() => item('복제').click());
    expect(calls.duplicatePage).toHaveBeenCalledWith('p2');
  });

  it('목록에서도 여러 쪽을 고를 수 있다', () => {
    click('#btn-select-pages');
    expect(document.querySelector('.drawer-page-more')).toBeNull();
    act(() => rows()[0].querySelector<HTMLButtonElement>('.drawer-page-jump')!.click());
    act(() => rows()[2].querySelector<HTMLButtonElement>('.drawer-page-jump')!.click());
    expect(jump).not.toHaveBeenCalled();
    expect($('.page-select-count').textContent).toBe('2쪽 선택');
    click('#btn-page-view-grid'); // keeps the choice
    expect($('.page-select-count').textContent).toBe('2쪽 선택');
  });

  it('날짜 연결 도구는 한 줄로 접혀 있다가 누르면 열린다', () => {
    expect($('#btn-date-link').textContent).toContain('3일 연결됨');
    expect(document.querySelector('#btn-seq-map-dates')).toBeNull();
    click('#btn-date-link');
    expect(document.querySelector('#btn-seq-map-dates')).not.toBeNull();
    click('#btn-date-link');
    expect(document.querySelector('#btn-seq-map-dates')).toBeNull();
  });

  it('페이지 추가를 누르면 속지를 고르고, 고르면 바로 추가된다', () => {
    click('#btn-add-template-page');
    expect(calls.insertTemplatePage).not.toHaveBeenCalled();
    expect(document.querySelectorAll('.add-page-choices button')).toHaveLength(5);
    click('#add-page-grid');
    expect(calls.insertTemplatePage).toHaveBeenCalledWith('grid');
    expect(document.querySelector('.add-page-choices')).toBeNull();
  });
});
