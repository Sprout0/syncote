import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HabitManagerDialog, TrackerInsertDialog } from '../components/editor/TrackerDialogs.tsx';
import { TrackerBlock } from '../components/editor/TrackerBlock.tsx';
import { db } from '../db/storage.ts';
import {
  daysOfMonth,
  getMood,
  getTracker,
  habitKey,
  habitStreak,
  isHabitDone,
  mergeTracker,
  monthCompletion,
  moodKey,
  moodsByDate,
  resolveTrackerDate,
  resolveTrackerMonth,
  sanitizeTracker,
  withEntry,
} from '../engine/tracker.ts';
import { DEFAULT_TOOLBAR_LAYOUT, getToolbarItemDef } from '../engine/toolbarLayout.ts';
import { useAppStore } from '../store/useAppStore.ts';
import { mergeNotebookMeta } from '../sync/conflictMerge.ts';
import {
  SYNCOTE_SCHEMA_VERSION,
  type NotebookMeta,
  type NotebookTracker,
  type PageRef,
  type TrackerElement,
  type TrackerHabit,
} from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const habit = (id: string, order: number, extra: Partial<TrackerHabit> = {}): TrackerHabit => ({
  id,
  name: `습관 ${id}`,
  color: '#2563eb',
  order,
  updatedAt: 1,
  ...extra,
});

const nb = (extra: Partial<NotebookMeta> = {}): NotebookMeta => ({
  schemaVersion: SYNCOTE_SCHEMA_VERSION,
  id: 'nb_t',
  title: '다이어리',
  folderId: null,
  tags: [],
  favorite: false,
  isPrimaryDiary: true,
  coverColor: '#336699',
  viewMode: 'single',
  hasSourcePdf: false,
  pages: [
    { pageId: 'p1', sourceType: 'template', template: 'lined', widthPt: 595, heightPt: 842, rotation: 0 },
  ],
  dateMap: { '2026-12-21': 'p1' },
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

const done = (t: NotebookTracker, dates: string[], id: string) =>
  dates.reduce((acc, d) => withEntry(acc, habitKey(d, id), 1, 5), t);

describe('tracker engine', () => {
  it('merges per habit and per day cell, newest change wins', () => {
    const a: NotebookTracker = {
      habits: [habit('h1', 0, { name: 'A 이름', updatedAt: 10 }), habit('h2', 1, { updatedAt: 5 })],
      entries: { [habitKey('2026-12-01', 'h1')]: { v: 1, t: 100 }, [moodKey('2026-12-01')]: { v: 4, t: 50 } },
    };
    const b: NotebookTracker = {
      habits: [habit('h1', 0, { name: 'B 이름', updatedAt: 20 }), habit('h3', 2, { updatedAt: 1 })],
      entries: { [habitKey('2026-12-01', 'h1')]: { v: 0, t: 90 }, [moodKey('2026-12-01')]: { v: 2, t: 60 } },
      moodColors: { colors: ['#000', '#111', '#222', '#333', '#444'], t: 3 },
    };
    const m = mergeTracker(a, b)!;
    expect(m.habits.map((h) => h.id).sort()).toEqual(['h1', 'h2', 'h3']);
    expect(m.habits.find((h) => h.id === 'h1')?.name).toBe('B 이름');
    // Device A ticked later than B unticked → stays ticked; B's mood is newer
    expect(isHabitDone(m, '2026-12-01', 'h1')).toBe(true);
    expect(getMood(m, '2026-12-01')).toBe(2);
    expect(m.moodColors?.t).toBe(3);
    expect(mergeTracker(undefined, b)).toBe(b);
    expect(mergeTracker(a, undefined)).toBe(a);
  });

  it('counts streaks from today (or yesterday if today is still open) and month completion', () => {
    const t = done(getTracker(undefined), ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02'], 'h');
    expect(habitStreak(t, 'h', '2026-12-02')).toBe(4);
    // Today not ticked yet: the streak up to yesterday still shows
    expect(habitStreak(t, 'h', '2026-12-03')).toBe(4);
    expect(habitStreak(t, 'h', '2026-12-05')).toBe(0);
    expect(monthCompletion(t, 'h', '2026-12')).toEqual({ done: 2, days: 31 });
    expect(daysOfMonth('2028-02')).toHaveLength(29);
    expect(daysOfMonth('2026-12')[0]).toBe('2026-12-01');
  });

  it('resolves the block date from the page mapping unless it was set by hand', () => {
    const meta = nb({ dateMap: { '2026-12-21': 'p1', '2026-12-20': 'p1', '2026-12-22': 'p2' } });
    expect(resolveTrackerDate({}, meta, 'p1')).toBe('2026-12-20');
    expect(resolveTrackerDate({ dateKey: '2026-01-05' }, meta, 'p1')).toBe('2026-01-05');
    expect(resolveTrackerDate({}, meta, 'p9')).toBeNull();
    expect(resolveTrackerMonth({}, meta, 'p2')).toBe('2026-12');
    expect(resolveTrackerMonth({ month: '2027-03' }, meta, 'p2')).toBe('2027-03');
    expect(resolveTrackerMonth({}, meta, 'p9', new Date(2027, 4, 9))).toBe('2027-05');
  });

  it('drops malformed synced data and lists moods by date', () => {
    const clean = sanitizeTracker({
      habits: [habit('ok', 0), { id: 3 }, null],
      entries: { a: { v: 1, t: 2 }, b: { v: 'x', t: 1 }, [moodKey('2026-12-02')]: { v: 5, t: 1 } },
    })!;
    expect(clean.habits.map((h) => h.id)).toEqual(['ok']);
    expect(Object.keys(clean.entries)).toEqual(['a', moodKey('2026-12-02')]);
    expect(sanitizeTracker('junk')).toBeUndefined();
    const t = withEntry(withEntry(clean, moodKey('2026-12-03'), 0), moodKey('2026-12-04'), 3);
    expect(moodsByDate(t)).toEqual({ '2026-12-02': 5, '2026-12-04': 3 });
  });

  it('keeps tracker ticks from both devices when notebook meta is merged in sync', () => {
    const local = nb({
      updatedAt: 5000,
      tracker: { habits: [habit('h', 0)], entries: { [habitKey('2026-12-20', 'h')]: { v: 1, t: 4000 } } },
    });
    const remote = nb({
      updatedAt: 6000,
      title: '원격',
      tracker: { habits: [habit('h', 0)], entries: { [habitKey('2026-12-21', 'h')]: { v: 1, t: 5500 } } },
    });
    const merged = mergeNotebookMeta(local, remote, {});
    const t = getTracker(merged);
    expect(isHabitDone(t, '2026-12-20', 'h')).toBe(true);
    expect(isHabitDone(t, '2026-12-21', 'h')).toBe(true);
    expect(mergeNotebookMeta(nb(), nb(), {}).tracker).toBeUndefined();
  });

  it('offers the tracker in the insert menu, not on the bar by default', () => {
    expect(getToolbarItemDef('tracker').group).toBe('insert');
    expect(DEFAULT_TOOLBAR_LAYOUT.find((e) => e.id === 'tracker')).toMatchObject({ onBar: false });
  });
});

describe('tracker blocks and dialogs', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    await db.notebooks.clear();
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const meta = nb({ tracker: { habits: [habit('h1', 0), habit('h2', 1)], entries: {} } });
    await db.notebooks.put(meta);
    useAppStore.setState({ notebooks: [meta], activeNotebookId: meta.id, trackerDialog: null });
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  const current = () => useAppStore.getState().notebooks[0];
  const renderBlock = (el: TrackerElement, readOnly = false) =>
    act(() =>
      root.render(
        <TrackerBlock el={el} pageId="p1" notebook={current()} widthPx={300} readOnly={readOnly} onSetDate={() => {}} />,
      ),
    );
  const click = async (node: Element | null) => {
    expect(node).not.toBeNull();
    await act(async () => {
      (node as HTMLElement).click();
      await new Promise((r) => setTimeout(r, 0));
    });
  };
  const today: TrackerElement = { id: 'e1', kind: 'tracker', trackerType: 'today', x: 0, y: 0, w: 0.4, h: 0.2, rotation: 0 };

  it('ticks habits and picks a mood on the today block, and saves them', async () => {
    renderBlock(today);
    expect(host.querySelector('.tracker-head')?.textContent).toBe('12월 21일 (월)');
    await click(host.querySelectorAll('.tracker-check')[1]);
    await click(host.querySelector('[aria-label="기분 좋음"]'));
    expect(isHabitDone(getTracker(current()), '2026-12-21', 'h2')).toBe(true);
    expect(getMood(getTracker(current()), '2026-12-21')).toBe(4);
    const saved = await db.notebooks.get('nb_t');
    expect(isHabitDone(getTracker(saved), '2026-12-21', 'h2')).toBe(true);

    // Tapping again undoes
    renderBlock(today);
    await click(host.querySelectorAll('.tracker-check')[1]);
    await click(host.querySelector('[aria-label="기분 좋음"]'));
    expect(isHabitDone(getTracker(current()), '2026-12-21', 'h2')).toBe(false);
    expect(getMood(getTracker(current()), '2026-12-21')).toBeNull();
  });

  it('a tick does not undo other in-memory changes still being saved', async () => {
    useAppStore.setState({ notebooks: [{ ...current(), title: '방금 바꾼 제목' }] });
    renderBlock(today);
    await click(host.querySelector('.tracker-check'));
    // wait until the save has landed in the database
    for (let i = 0; i < 50 && !isHabitDone(getTracker(await db.notebooks.get('nb_t')), '2026-12-21', 'h1'); i += 1) {
      await act(() => new Promise((r) => setTimeout(r, 10)));
    }
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(current().title).toBe('방금 바꾼 제목');
    expect(isHabitDone(getTracker(current()), '2026-12-21', 'h1')).toBe(true);
  });

  it('a tick that cannot be saved keeps the record and says so, without an unhandled error', async () => {
    const spy = vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('disk full'));
    const toasts: string[] = [];
    const showToast = useAppStore.getState().showToast;
    useAppStore.setState({ showToast: (m: string) => { toasts.push(m); } });
    try {
      renderBlock(today);
      await click(host.querySelector('.tracker-check'));
      for (let i = 0; i < 50 && toasts.length === 0; i += 1) {
        await act(() => new Promise((r) => setTimeout(r, 10)));
      }
      expect(toasts).toEqual(['트래커 기록을 저장하지 못했습니다.']);
      expect(isHabitDone(getTracker(current()), '2026-12-21', 'h1')).toBe(true);
    } finally {
      spy.mockRestore();
      useAppStore.setState({ showToast });
    }
  });

  it('does nothing in read-only mode', async () => {
    renderBlock(today, true);
    await click(host.querySelector('.tracker-check'));
    expect(Object.keys(getTracker(current()).entries)).toHaveLength(0);
  });

  it('ticks a habit and sets a mood in the weekly block', async () => {
    renderBlock({ ...today, trackerType: 'habit-week', dateKey: '2026-12-16' });
    expect(host.querySelector('.tracker-head')?.textContent).toBe('12월 14일 – 20일');
    expect(host.querySelectorAll('.hm-cell')).toHaveLength(14);
    await click(host.querySelector('[aria-label="습관 h2 12월 15일 미완료"]'));
    expect(isHabitDone(getTracker(current()), '2026-12-15', 'h2')).toBe(true);
    await click(host.querySelector('[aria-label="12월 20일 기분 없음"]'));
    await click(host.querySelector('.mm-picker [aria-label="기분 보통"]'));
    expect(getMood(getTracker(current()), '2026-12-20')).toBe(3);
  });

  it('fills a day in the monthly habit table and the mood calendar', async () => {
    renderBlock({ ...today, trackerType: 'habit-month', month: '2026-12' });
    expect(host.querySelectorAll('.hm-cell')).toHaveLength(62);
    await click(host.querySelector('[aria-label="습관 h1 12월 3일 미완료"]'));
    expect(isHabitDone(getTracker(current()), '2026-12-03', 'h1')).toBe(true);

    renderBlock({ ...today, trackerType: 'mood-month', month: '2026-12' });
    await click(host.querySelector('[aria-label="5일 기분 없음"]'));
    await click(host.querySelector('.mm-picker [aria-label="기분 아주 좋음"]'));
    expect(getMood(getTracker(current()), '2026-12-05')).toBe(5);
    expect(host.querySelector('.mm-picker')).toBeNull();
  });

  it('manages habits: add, reorder, delete keeps history', async () => {
    const render = () =>
      act(() => root.render(<HabitManagerDialog notebook={current()} onClose={() => {}} />));
    render();
    const input = host.querySelector('#input-new-habit') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, '물 마시기');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(host.querySelector('#btn-add-habit'));
    let habits = getTracker(current()).habits;
    expect(habits.map((h) => h.name)).toContain('물 마시기');

    render();
    await click(host.querySelectorAll('[aria-label="아래로"]')[0]);
    const order = () =>
      getTracker(current())
        .habits.filter((h) => !h.archived)
        .sort((a, b) => a.order - b.order)
        .map((h) => h.id);
    expect(order().slice(0, 2)).toEqual(['h2', 'h1']);

    render();
    await click(host.querySelector('[aria-label="습관 h1 삭제"]'));
    habits = getTracker(current()).habits;
    expect(habits.find((h) => h.id === 'h1')?.archived).toBe(true);
    expect(order()).not.toContain('h1');
  });

  it('inserts a block and asks for habits first when there are none', async () => {
    const meta = nb();
    useAppStore.setState({ notebooks: [meta], pagesData: { p1: { schemaVersion: SYNCOTE_SCHEMA_VERSION, pageId: 'p1', notebookId: 'nb_t', revision: 1, updatedAt: 1, strokes: [] } } });
    act(() => root.render(<TrackerInsertDialog notebook={meta} pageId="p1" onClose={() => {}} />));
    const items = host.querySelectorAll('.tracker-insert-item');
    expect(items).toHaveLength(4);
    await click(items[0]);
    const els = useAppStore.getState().pagesData.p1.elements ?? [];
    expect(els[0]).toMatchObject({ kind: 'tracker', trackerType: 'today' });
    expect(useAppStore.getState().selectedElementId).toBe(els[0].id);
    expect(useAppStore.getState().trackerDialog).toBe('habits');
  });

  it('pins a today block on a weekly page to one of its dates', async () => {
    const meta = nb({ dateMap: { '2026-12-14': 'p1', '2026-12-15': 'p1', '2026-12-16': 'p1' } });
    useAppStore.setState({ notebooks: [meta], pagesData: { p1: { schemaVersion: SYNCOTE_SCHEMA_VERSION, pageId: 'p1', notebookId: 'nb_t', revision: 1, updatedAt: 1, strokes: [] } } });
    act(() => root.render(<TrackerInsertDialog notebook={meta} pageId="p1" onClose={() => {}} />));
    await click(host.querySelectorAll('.tracker-insert-item')[0]);
    // today (2026-12-21 or whatever the clock says) is outside this week → first day
    const el = useAppStore.getState().pagesData.p1.elements?.[0] as TrackerElement;
    const today = new Date();
    const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    expect(el.dateKey).toBe(meta.dateMap[todayKey] ? todayKey : '2026-12-14');
  });
});

describe('weekly block', () => {
  it('finds the Monday–Sunday week of a date and labels it', async () => {
    const { daysOfWeek, formatTrackerWeek, resolveTrackerWeek } = await import('../engine/tracker.ts');
    expect(daysOfWeek('2026-12-31')).toEqual([
      '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03',
    ]);
    expect(daysOfWeek('2027-01-17')[0]).toBe('2027-01-11');
    expect(formatTrackerWeek(daysOfWeek('2027-01-12'))).toBe('1월 11일 – 17일');
    expect(formatTrackerWeek(daysOfWeek('2026-12-30'))).toBe('12월 28일 – 1월 3일');
    expect(resolveTrackerWeek({ dateKey: '2027-01-13' }, nb(), 'p1')[6]).toBe('2027-01-17');
  });

  it('comes with the default diary: mood + habit pages for every month, a weekly block on every week', async () => {
    const { generateSampleDiaryPdf } = await import('../engine/sampleDiary.ts');
    const { trackerBlocks, pageCount } = await generateSampleDiaryPdf(new Date('2027-02-07T12:00:00Z'));
    expect(pageCount).toBe(86);
    const count = (t: string) => trackerBlocks.filter((b) => b.trackerType === t).length;
    expect([count('mood-month'), count('habit-month'), count('habit-week')]).toEqual([12, 12, 53]);
    // January habit page is page 5, right after the January calendar
    expect(trackerBlocks.filter((b) => b.pageNumber === 5).map((b) => b.month)).toEqual(['2027-01', '2027-01']);
    for (const b of trackerBlocks) {
      expect(b.x).toBeGreaterThan(0);
      expect(b.x + b.w).toBeLessThan(1);
      expect(b.y + b.h).toBeLessThan(1);
    }
  });
});

describe('portrait default diary', () => {
  it('makes 768×1024 pages with the same structure and links', async () => {
    const { generateSampleDiaryPdf } = await import('../engine/sampleDiary.ts');
    const { PDFDocument } = await import('pdf-lib');
    const r = await generateSampleDiaryPdf(new Date('2027-02-07T12:00:00Z'), { orientation: 'portrait' });
    expect(r.orientation).toBe('portrait');
    expect(r.pageCount).toBe(86);
    expect(r.dailyPageNumber).toBe(33);
    const loaded = await PDFDocument.load(r.pdfBytes);
    for (const p of loaded.getPages()) expect(p.getSize()).toEqual({ width: 768, height: 1024 });
    // Weekly card is wide in portrait: the week block sits beside the checklist, full card height
    const week = r.trackerBlocks.find((b) => b.trackerType === 'habit-week')!;
    expect(week.x).toBeGreaterThan(0.2);
    expect(week.h * 1024).toBeGreaterThan(150);
  });

  it('shrinks weekly block text to fit more habits', async () => {
    const { weekBlockFontSize } = await import('../engine/tracker.ts');
    expect(weekBlockFontSize(340, 1000, 2)).toBeCloseTo(20, 0); // width-bound
    const few = weekBlockFontSize(340, 160, 2);
    const many = weekBlockFontSize(340, 160, 8);
    expect(many).toBeLessThan(few);
    expect(4 + 1.85 * 9).toBeLessThanOrEqual(160 / many + 1e-9);
  });

  it('asks landscape or portrait before making the diary, suggesting the screen shape', async () => {
    const { SampleDiaryModal } = await import('../components/library/SampleDiaryModal.tsx');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const made: string[] = [];
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 844, configurable: true });
    act(() => root.render(<SampleDiaryModal onClose={() => {}} onCreate={(o) => made.push(o)} />));
    expect(host.querySelector('#btn-sample-diary-portrait')?.getAttribute('aria-checked')).toBe('true');
    act(() => (host.querySelector('#btn-sample-diary-create') as HTMLElement).click());
    act(() => (host.querySelector('#btn-sample-diary-landscape') as HTMLElement).click());
    act(() => (host.querySelector('#btn-sample-diary-create') as HTMLElement).click());
    expect(made).toEqual(['portrait', 'landscape']);
    act(() => root.unmount());
    host.remove();
  });
});

describe('daily default diary', () => {
  it('has one page per day with a today block, and every date links to its own page', async () => {
    const { generateSampleDiaryPdf } = await import('../engine/sampleDiary.ts');
    const { PDFArray, PDFDict, PDFDocument, PDFName } = await import('pdf-lib');
    const r = await generateSampleDiaryPdf(new Date('2027-02-07T12:00:00Z'), { layout: 'daily' });
    expect(r.layout).toBe('daily');
    expect(r.pageCount).toBe(3 + 24 + 365 + 6);
    // Daily pages start at 28: Jan 1 → 28, Feb 7 (day 38) → 65, Dec 31 → 392
    expect(r.dateMapByPdfPage['2027-01-01']).toBe(28);
    expect(r.dateMapByPdfPage['2027-02-07']).toBe(65);
    expect(r.dateMapByPdfPage['2027-12-31']).toBe(392);
    expect(Object.keys(r.dateMapByPdfPage)).toHaveLength(365);
    expect(r.dailyPageNumber).toBe(65);
    const todays = r.trackerBlocks.filter((b) => b.trackerType === 'today');
    expect(todays).toHaveLength(365);
    expect(todays.find((b) => b.pageNumber === 65)?.dateKey).toBe('2027-02-07');
    expect(r.trackerBlocks.some((b) => b.trackerType === 'habit-week')).toBe(false);

    // February calendar (page 6) date numbers jump straight to the day pages
    const doc = await PDFDocument.load(r.pdfBytes);
    const refs = doc.getPages().map((p) => p.ref.toString());
    const annots = doc.getPages()[5].node.lookupMaybe(PDFName.of('Annots'), PDFArray)!;
    const targets = new Set<number>();
    for (let i = 0; i < annots.size(); i += 1) {
      const dest = annots.lookupMaybe(i, PDFDict)?.lookupMaybe(PDFName.of('Dest'), PDFArray);
      if (dest) targets.add(refs.indexOf(dest.get(0).toString()) + 1);
    }
    for (let day = 1; day <= 28; day += 1) expect(targets.has(27 + 31 + day)).toBe(true);
  });

  it('fits the today block text to its height', async () => {
    const { todayBlockFontSize } = await import('../engine/tracker.ts');
    expect(todayBlockFontSize(300, 2000, 3)).toBe(20);
    expect(todayBlockFontSize(300, 150, 6)).toBeLessThan(todayBlockFontSize(300, 150, 2));
  });

  it('lets you pick daily in the diary dialog', async () => {
    const { SampleDiaryModal } = await import('../components/library/SampleDiaryModal.tsx');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const made: string[] = [];
    act(() => root.render(<SampleDiaryModal onClose={() => {}} onCreate={(o, l) => made.push(`${o}/${l}`)} />));
    act(() => (host.querySelector('#btn-sample-diary-landscape') as HTMLElement).click());
    act(() => (host.querySelector('#btn-sample-diary-daily') as HTMLElement).click());
    act(() => (host.querySelector('#btn-sample-diary-create') as HTMLElement).click());
    expect(made).toEqual(['landscape/daily']);
    act(() => root.unmount());
    host.remove();
  });
});

describe('tracker in previews, export and calendar', () => {
  it('lists calendar moods, main diary first', async () => {
    const { calendarMoods } = await import('../engine/tracker.ts');
    const a = { tracker: withEntry(getTracker(undefined), moodKey('2026-12-01'), 1) };
    const b = { tracker: withEntry(withEntry(getTracker(undefined), moodKey('2026-12-01'), 5), moodKey('2026-12-02'), 3) };
    const out = calendarMoods([b, a]);
    expect(out['2026-12-01']).toMatchObject({ emoji: '😄', label: '아주 좋음' });
    expect(out['2026-12-02'].label).toBe('보통');
  });

  it('redraws a page preview when tracker records change, only for pages with blocks', async () => {
    const { thumbnailKey } = await import('../engine/pageThumbnail.ts');
    const meta = nb({ tracker: { habits: [habit('h', 0)], entries: {} } });
    const page = meta.pages[0];
    const withBlock = {
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      pageId: 'p1',
      notebookId: 'nb_t',
      revision: 1,
      updatedAt: 1,
      strokes: [],
      elements: [{ id: 'e', kind: 'tracker', trackerType: 'today', x: 0, y: 0, w: 0.4, h: 0.2, rotation: 0 } as TrackerElement],
    };
    const plain = { ...withBlock, elements: [] };
    const ticked = { ...meta, tracker: withEntry(meta.tracker!, habitKey('2026-12-21', 'h'), 1, 99) };
    expect(thumbnailKey(page, withBlock, false, meta)).not.toBe(thumbnailKey(page, withBlock, false, ticked));
    expect(thumbnailKey(page, plain, false, meta)).toBe(thumbnailKey(page, plain, false, ticked));
  });

  it('draws every block type without throwing', async () => {
    const { drawTrackerBlock } = await import('../engine/trackerRender.ts');
    const calls: string[] = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (target, prop: string) => {
        if (prop in target) return target[prop];
        return (...args: unknown[]) => {
          if (prop === 'fillText') calls.push(String(args[0]));
        };
      },
      set: (target, prop: string, v) => {
        target[prop] = v;
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
    let t = getTracker(undefined);
    t = { ...t, habits: [habit('h', 0, { name: '운동' })] };
    t = withEntry(withEntry(t, habitKey('2026-12-20', 'h'), 1), habitKey('2026-12-21', 'h'), 1);
    t = withEntry(t, moodKey('2026-12-21'), 4);
    const meta = nb({ tracker: t });
    const base = { id: 'e', kind: 'tracker' as const, x: 0, y: 0, w: 0.5, h: 0.3, rotation: 0 };
    drawTrackerBlock(ctx, { ...base, trackerType: 'today' }, meta, 'p1', 300, 160);
    expect(calls).toContain('12월 21일 (월)');
    expect(calls).toContain('운동');
    expect(calls).toContain('🔥2');
    drawTrackerBlock(ctx, { ...base, trackerType: 'habit-month' }, meta, 'p1', 500, 90);
    expect(calls).toContain('2026년 12월 습관');
    expect(calls).toContain('2/31');
    drawTrackerBlock(ctx, { ...base, trackerType: 'habit-week' }, meta, 'p1', 240, 150);
    expect(calls).toContain('12월 21일 – 27일');
        drawTrackerBlock(ctx, { ...base, trackerType: 'mood-month' }, meta, 'p1', 300, 220);
    expect(calls).toContain('2026년 12월 기분');
    expect(calls).toContain('🙂');
  });
});

describe('default diary blocks are worked out, not stored', () => {
  const template = { kind: 'sample-diary', year: 2027, orientation: 'landscape', layout: 'weekly' } as const;
  const pdfPage = (pageId: string, n: number): PageRef => ({
    pageId,
    sourceType: 'pdf' as const,
    pdfPageNumber: n,
    widthPt: 1024,
    heightPt: 768,
    rotation: 0,
  });
  const diary = () =>
    nb({
      id: 'nb_tpl',
      hasSourcePdf: true,
      diaryTemplate: template,
      // 1 = cover, 5 = January habits & mood, 28 = first week, 2 = year page (no blocks)
      pages: [pdfPage('pc', 1), pdfPage('py', 2), pdfPage('pjan', 5), pdfPage('pw1', 28)],
    });

  beforeEach(async () => {
    await db.notebooks.clear();
    await db.pages.clear();
  });

  it('matches the blocks drawn in the PDF, with ids that are the same on every device', async () => {
    const { templateElementsForPage } = await import('../engine/sampleDiaryLayout.ts');
    const { generateSampleDiaryPdf } = await import('../engine/sampleDiary.ts');
    const { trackerBlocks } = await generateSampleDiaryPdf(new Date('2027-02-07T12:00:00Z'));
    const jan = templateElementsForPage(template, pdfPage('pjan', 5));
    expect(jan.map((e) => [e.id, e.trackerType, e.month])).toEqual([
      ['tpl_pjan_0', 'mood-month', '2027-01'],
      ['tpl_pjan_1', 'habit-month', '2027-01'],
    ]);
    const fromPdf = trackerBlocks.filter((b) => b.pageNumber === 5);
    expect(jan.map((e) => [e.x, e.y, e.w, e.h])).toEqual(fromPdf.map((b) => [b.x, b.y, b.w, b.h]));
    expect(templateElementsForPage(template, pdfPage('pw1', 28))[0]).toMatchObject({
      trackerType: 'habit-week',
      dateKey: '2026-12-28',
    });
    expect(templateElementsForPage(template, pdfPage('py', 2))).toEqual([]);
    expect(
      templateElementsForPage(template, { pageId: 't', sourceType: 'template', template: 'blank', widthPt: 1, heightPt: 1, rotation: 0 }),
    ).toEqual([]);
  });

  it('shows the blocks on pages never saved, and keeps saved pages as they are', async () => {
    const { loadNotebookPages } = await import('../db/storage.ts');
    await db.notebooks.put(diary());
    // The first week was edited (its block deleted, a stroke drawn): stays like that
    await db.pages.put({
      schemaVersion: SYNCOTE_SCHEMA_VERSION,
      pageId: 'pw1',
      notebookId: 'nb_tpl',
      revision: 3,
      updatedAt: 5,
      strokes: [],
      elements: [],
      deletedIds: { tpl_pw1_0: 5 },
    });
    const pages = await loadNotebookPages('nb_tpl');
    expect([...pages.keys()].sort()).toEqual(['pjan', 'pw1']);
    expect(pages.get('pjan')).toMatchObject({ revision: 0, updatedAt: 0, strokes: [] });
    expect(pages.get('pjan')!.elements).toHaveLength(2);
    expect(pages.get('pw1')!.elements).toEqual([]);
    // Nothing is written for the unsaved pages
    expect(await db.pages.count()).toBe(1);
    // A notebook that is not the default diary gets nothing extra
    await db.notebooks.put({ ...diary(), id: 'nb_plain', diaryTemplate: undefined });
    expect((await loadNotebookPages('nb_plain')).size).toBe(0);
  });

  it('keeps the diary kind when notebook info from two devices is merged', () => {
    const withT = diary();
    const without = { ...diary(), diaryTemplate: undefined, updatedAt: 99 };
    expect(mergeNotebookMeta(without, withT, {}).diaryTemplate).toEqual(template);
    expect(mergeNotebookMeta(withT, without, {}).diaryTemplate).toEqual(template);
  });
});
