import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CalendarDrawer } from '../components/editor/CalendarDrawer.tsx';
import { LibraryCalendarModal } from '../components/library/LibraryCalendarModal.tsx';
import { LibraryView } from '../components/library/LibraryView.tsx';
import { useAppStore } from '../store/useAppStore.ts';
import {
  clearCachedCalendarEvents,
  listCalendarEventsForRange,
  loadCachedMonthEvents,
} from '../sync/calendarClient.ts';
import type { CalendarEventItem, NotebookMeta } from '../types/schema.ts';
import {
  buildMonthGrid,
  getMonthGridRange,
  groupEventsByDate,
  shiftMonthKey,
} from '../utils/calendarGrid.ts';
import { channelStorageKey } from '../utils/appChannel.ts';
import { getTodayDateKey } from '../utils/pageOps.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function ev(partial: Partial<CalendarEventItem> & { id: string }): CalendarEventItem {
  return {
    summary: partial.id,
    start: '2026-12-01',
    end: '2026-12-02',
    allDay: true,
    ...partial,
  };
}

function makeNotebook(overrides: Partial<NotebookMeta> = {}): NotebookMeta {
  return {
    id: 'nb_diary',
    title: '2026 다이어리',
    folderId: null,
    tags: [],
    createdAt: 1,
    updatedAt: 1,
    lastOpenedPageId: null,
    hasSourcePdf: false,
    pages: [{ pageId: 'pg_1', sourceType: 'blank', template: 'blank', widthPt: 595, heightPt: 842, rotation: 0 }],
    dateMap: {},
    bookmarks: [],
    viewMode: 'single',
    trashedAt: null,
    ...overrides,
  } as NotebookMeta;
}

async function flush(times = 6) {
  for (let i = 0; i < times; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
  }
}

describe('month grid helpers', () => {
  it('builds a 6-week Sunday-first grid', () => {
    const cells = buildMonthGrid('2026-12');
    expect(cells).toHaveLength(42);
    // 2026-12-01 is a Tuesday: grid starts on Sunday 2026-11-29
    expect(cells[0].dateKey).toBe('2026-11-29');
    expect(cells[0].weekday).toBe(0);
    expect(cells[2]).toMatchObject({ dateKey: '2026-12-01', inMonth: true, day: 1 });
    expect(cells.filter((c) => c.inMonth)).toHaveLength(31);
    expect(getMonthGridRange('2026-12')).toEqual({
      startKey: '2026-11-29',
      endKeyExclusive: '2027-01-10',
    });
    expect(shiftMonthKey('2026-12', 1)).toBe('2027-01');
    expect(shiftMonthKey('2026-01', -1)).toBe('2025-12');
  });

  it('places single, multi-day and midnight-ending events on the right dates', () => {
    const grouped = groupEventsByDate(
      [
        ev({ id: 'one', start: '2026-12-03', end: '2026-12-04' }),
        ev({ id: 'trip', start: '2026-12-10', end: '2026-12-13' }),
        ev({
          id: 'late',
          allDay: false,
          start: new Date(2026, 11, 5, 22, 0).toISOString(),
          end: new Date(2026, 11, 6, 0, 0).toISOString(),
        }),
        ev({ id: 'before', start: '2026-11-01', end: '2026-11-30' }),
      ],
      '2026-11-29',
      '2027-01-10',
    );
    expect(grouped['2026-12-03'].map((e) => e.id)).toEqual(['one']);
    expect(Object.keys(grouped).filter((k) => grouped[k].some((e) => e.id === 'trip'))).toEqual([
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
    ]);
    expect(grouped['2026-12-05'].map((e) => e.id)).toEqual(['late']);
    expect(grouped['2026-12-06']).toBeUndefined();
    // Clipped to the visible range
    expect(grouped['2026-11-29'].map((e) => e.id)).toEqual(['before']);
    expect(grouped['2026-11-28']).toBeUndefined();
  });
});

describe('month calendar UI', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;
  const fetchUrls: string[] = [];

  beforeEach(() => {
    localStorage.clear();
    clearCachedCalendarEvents();
    fetchUrls.length = 0;
    container = document.createElement('div');
    document.body.appendChild(container);
    const today = getTodayDateKey();
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchUrls.push(url);
      return new Response(
        JSON.stringify({
          items: [
            { id: 'ev_today', summary: '오늘 회의', start: { date: today }, end: { date: today } },
          ],
        }),
        { status: 200 },
      );
    });
    useAppStore.setState({
      googleConnected: true,
      googleSessionExpired: false,
      getValidGoogleToken: async () => 'tok',
    });
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container.remove();
    vi.unstubAllGlobals();
  });

  const mount = (el: ReturnType<typeof createElement>) => {
    root = createRoot(container);
    act(() => root?.render(el));
  };

  it('fetches a whole month range with pagination and caches it', async () => {
    let call = 0;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
      fetchUrls.push(String(input));
      call += 1;
      return new Response(
        JSON.stringify(
          call === 1
            ? { items: [{ id: 'a', summary: 'A', start: { date: '2026-12-02' }, end: { date: '2026-12-03' } }], nextPageToken: 'p2' }
            : { items: [{ id: 'b', summary: 'B', start: { date: '2026-12-01' }, end: { date: '2026-12-02' } }] },
        ),
        { status: 200 },
      );
    });
    const events = await listCalendarEventsForRange('tok', '2026-11-29', '2027-01-10');
    expect(events.map((e) => e.id)).toEqual(['b', 'a']);
    expect(fetchUrls).toHaveLength(2);
    expect(fetchUrls[1]).toContain('pageToken=p2');
    expect(fetchUrls[0]).toContain('maxResults=250');
  });

  it('calendar drawer switches to a month grid, marks diary pages and selects a date', async () => {
    const today = getTodayDateKey();
    const nb = makeNotebook({ dateMap: { [today]: 'pg_1' } });
    mount(
      createElement(CalendarDrawer, { notebook: nb, currentPageId: 'pg_1', onJumpToPageId: vi.fn() }),
    );
    await flush();
    expect(container.querySelector('.month-cal')).toBeNull();
    expect(container.querySelector('#btn-calendar-prev-day')).toBeTruthy();

    act(() => (container.querySelector('#btn-calendar-view-month') as HTMLButtonElement).click());
    await flush();

    const grid = container.querySelector('.month-cal') as HTMLElement;
    expect(grid).toBeTruthy();
    expect(container.querySelector('#btn-calendar-prev-day')).toBeNull();
    const todayCell = container.querySelector(`[data-date="${today}"]`) as HTMLButtonElement;
    expect(todayCell.classList.contains('is-today')).toBe(true);
    expect(todayCell.querySelector('.month-cal-page-mark')).toBeTruthy();
    expect(todayCell.querySelectorAll('.month-cal-dot').length).toBe(1);
    expect(fetchUrls.some((u) => u.includes('maxResults=250'))).toBe(true);
    expect(loadCachedMonthEvents(today.slice(0, 7))).toHaveLength(1);
    // The view choice is remembered
    expect(localStorage.getItem(channelStorageKey('syncote_cal_view_v1'))).toBe('month');

    // Next month, then select a date there: the day section follows
    act(() => (container.querySelector('[aria-label="다음 달"]') as HTMLButtonElement).click());
    await flush();
    const nextMonth = shiftMonthKey(today.slice(0, 7), 1);
    expect(grid.dataset.month ?? container.querySelector('.month-cal')?.getAttribute('data-month')).toBe(nextMonth);
    const target = `${nextMonth}-15`;
    act(() => (container.querySelector(`[data-date="${target}"]`) as HTMLButtonElement).click());
    await flush();
    expect(
      container.querySelector(`[data-date="${target}"]`)?.classList.contains('is-selected'),
    ).toBe(true);
    const [, m, d] = target.split('-').map(Number);
    expect(container.querySelector('.cal-subhead')?.textContent).toContain(`${m}월 ${d}일`);

    // Back to day view restores the day navigation
    act(() => (container.querySelector('#btn-calendar-view-day') as HTMLButtonElement).click());
    await flush();
    expect(container.querySelector('.month-cal')).toBeNull();
    expect((container.querySelector('#input-calendar-date') as HTMLInputElement).value).toBe(target);
  });

  it('library calendar shows event titles, linked diary pages and opens the page', async () => {
    const today = getTodayDateKey();
    const openNotebook = vi.fn(async () => {});
    useAppStore.setState({ openNotebook });
    const onClose = vi.fn();
    const notebooks = [
      makeNotebook({ dateMap: { [today]: 'pg_1' } }),
      makeNotebook({ id: 'nb_old', title: '버린 노트', trashedAt: 5, dateMap: { [today]: 'pg_x' } }),
    ];
    mount(createElement(LibraryCalendarModal, { notebooks, onClose }));
    await flush();

    const todayCell = container.querySelector(`[data-date="${today}"]`) as HTMLElement;
    expect(todayCell.querySelector('.month-cal-chip')?.textContent).toBe('오늘 회의');
    expect(container.querySelector('.library-calendar-day')?.textContent).toContain('오늘 회의');

    const pageButtons = container.querySelectorAll('.library-calendar-page-btn');
    expect(pageButtons).toHaveLength(1); // trashed notebook excluded
    expect(pageButtons[0].textContent).toContain('2026 다이어리');
    act(() => (pageButtons[0] as HTMLButtonElement).click());
    expect(onClose).toHaveBeenCalled();
    expect(openNotebook).toHaveBeenCalledWith('nb_diary', 'pg_1');
  });

  it('library calendar works without Google, offers to connect, and closes on Escape', async () => {
    useAppStore.setState({ googleConnected: false });
    const onClose = vi.fn();
    mount(createElement(LibraryCalendarModal, { notebooks: [makeNotebook()], onClose }));
    await flush(2);
    expect(container.querySelector('.month-cal.is-full')).toBeTruthy();
    expect(container.textContent).toContain('Google 계정 연결하기');
    expect(fetchUrls).toHaveLength(0);

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('library header has a calendar button that opens the month calendar', async () => {
    useAppStore.setState({ notebooks: [makeNotebook()], googleConnected: false });
    mount(createElement(LibraryView));
    const btn = container.querySelector('#btn-library-calendar') as HTMLButtonElement;
    expect(btn).toBeTruthy();
    act(() => btn.click());
    for (let i = 0; i < 20 && !container.querySelector('#library-calendar-modal'); i++) {
      await flush(1);
    }
    expect(container.querySelector('#library-calendar-modal')).toBeTruthy();
    act(() => (container.querySelector('#btn-library-calendar-close') as HTMLButtonElement).click());
    expect(container.querySelector('#library-calendar-modal')).toBeNull();
  });
});
