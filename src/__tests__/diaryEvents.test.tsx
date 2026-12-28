import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CalendarDrawer } from '../components/editor/CalendarDrawer.tsx';
import { DiaryEventsLayer } from '../components/editor/DiaryEventsLayer.tsx';
import { DEFAULT_SETTINGS } from '../db/defaults.ts';
import { db } from '../db/storage.ts';
import { diaryEventLines } from '../engine/diaryEvents.ts';
import { generateSampleDiaryPdf } from '../engine/sampleDiary.ts';
import {
  buildWeeks,
  diaryEventSlots,
  diaryFrame,
  monthGridRects,
  sampleDiaryPageNumbers,
  sampleDiaryTrackerBlocks,
} from '../engine/sampleDiaryLayout.ts';
import { useAppStore } from '../store/useAppStore.ts';
import { clearCachedCalendarEvents, markMonthEventsStale } from '../sync/calendarClient.ts';
import type { CalendarEventItem, DiaryTemplate, NotebookMeta, PageRef } from '../types/schema.ts';
import { getMonthGridRange } from '../utils/calendarGrid.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const template = (
  layout: DiaryTemplate['layout'] = 'weekly',
  orientation: DiaryTemplate['orientation'] = 'landscape',
): DiaryTemplate => ({ kind: 'sample-diary', year: 2027, orientation, layout });
const ALL = [template(), template('weekly', 'portrait'), template('daily'), template('daily', 'portrait')];
const name = (t: DiaryTemplate) => `${t.layout}/${t.orientation}`;
const pageNo = sampleDiaryPageNumbers('weekly');
/** Page number of the weekly spread with this Monday */
const weekPage = (monday: string) => pageNo.body(buildWeeks(2027).indexOf(Date.parse(monday)));

describe('일정이 들어갈 자리', () => {
  it.each(ALL.map((t) => [name(t), t] as const))('%s: 자리의 날짜와 위치가 PDF와 같다', async (_n, t) => {
    const { pdfBytes, dateMapByPdfPage, pageCount } = await generateSampleDiaryPdf(new Date(), t);
    const doc = await PDFDocument.load(pdfBytes);
    const refs = doc.getPages().map((p) => p.ref.toString());
    const f = diaryFrame(t.orientation);
    // Monthly: the date number of every cell is a link at the cell's top left corner
    for (let m = 0; m < 12; m += 1) {
      const annots = doc.getPages()[pageNo.calendar(m) - 1].node.lookup(PDFName.of('Annots'), PDFArray);
      const links = annots.asArray().map((_, i) => {
        const dict = annots.lookup(i, PDFDict);
        const [x1, , , y2] = dict.lookup(PDFName.of('Rect'), PDFArray).asArray().map((n) => Number(n.toString()));
        const target = refs.indexOf(dict.lookup(PDFName.of('Dest'), PDFArray).get(0).toString()) + 1;
        return `${x1.toFixed(2)},${(f.H - y2).toFixed(2)}→${target}`;
      });
      const { cells } = monthGridRects(f, 2027, m);
      expect(cells).toHaveLength(new Date(2027, m + 1, 0).getDate());
      for (const c of cells) expect(links).toContain(`${c.x.toFixed(2)},${c.y.toFixed(2)}→${dateMapByPdfPage[c.dateKey]}`);
      expect(diaryEventSlots(t, pageNo.calendar(m)).map((s) => s.dateKey)).toEqual(cells.map((c) => c.dateKey));
    }
    // Weekly / daily: every date has exactly one place, on the page the calendar opens for it
    const placed: Record<string, number> = {};
    for (let n = pageNo.body(0); n <= pageCount; n += 1) {
      for (const s of diaryEventSlots(t, n)) placed[s.dateKey] = n;
    }
    expect(placed).toEqual(dateMapByPdfPage);
  });

  it.each(ALL.map((t) => [name(t), t] as const))('%s: 자리끼리, 트래커 블록과 겹치지 않고 쪽 안에 있다', (_n, t) => {
    const blocks = sampleDiaryTrackerBlocks(t.orientation, t.layout);
    type Box = { x: number; y: number; w: number; h: number };
    const overlap = (a: Box, b: Box) =>
      Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1e-6 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1e-6;
    for (const n of [4, 6, 28, 29, 60]) {
      const slots = diaryEventSlots(t, n);
      expect(slots.length).toBeGreaterThan(0);
      slots.forEach((s, i) => {
        expect(Math.min(s.x, s.y)).toBeGreaterThan(0);
        expect(Math.max(s.x + s.w, s.y + s.h)).toBeLessThan(1);
        for (const other of [...slots.slice(i + 1), ...blocks.filter((b) => b.pageNumber === n)]) expect(overlap(s, other)).toBe(false);
      });
    }
    for (const n of [1, 2, 3, 5, 500]) expect(diaryEventSlots(t, n)).toEqual([]);
  });

  it('모든 주간 쪽의 7일이 그 쪽이 읽는 달 범위 안에 있다', () => {
    buildWeeks(2027).forEach((_, i) => {
      const slots = diaryEventSlots(template(), pageNo.body(i));
      expect(slots).toHaveLength(7);
      const { startKey, endKeyExclusive } = getMonthGridRange(slots[3].dateKey.slice(0, 7));
      for (const s of slots) expect(s.dateKey >= startKey && s.dateKey < endKeyExclusive).toBe(true);
    });
  });
});

const ev = (id: string, start: string, end: string, allDay = !start.includes('T')): CalendarEventItem => ({ id, summary: id, start, end, allDay });

describe('한 칸에 들어가는 줄', () => {
  const five = ['a', 'b', 'c', 'd', 'e'].map((id) => ev(id, '2027-01-05', '2027-01-06'));

  it("일정이 5개면 3줄 자리에 2개와 '+3'이 나온다", () => {
    expect(diaryEventLines(five, '2027-01-05', 3).map((l) => l.text)).toEqual(['a', 'b', '+3']);
    expect(diaryEventLines(five.slice(0, 3), '2027-01-05', 3).map((l) => l.text)).toEqual(['a', 'b', 'c']);
    expect(diaryEventLines([], '2027-01-05', 3)).toEqual([]);
  });

  it('시작하는 날에만 시각을 붙인다', () => {
    const night = ev('야간', new Date(2027, 0, 5, 22).toISOString(), new Date(2027, 0, 6, 2).toISOString());
    expect(diaryEventLines([night], '2027-01-05', 3)[0].text).toBe('22:00 야간');
    expect(diaryEventLines([night], '2027-01-06', 3)[0].text).toBe('야간');
  });
});

describe('다이어리 위 일정', () => {
  let container: HTMLDivElement;
  let root: Root;
  let requests: URL[];
  let items: object[];
  let respond: () => Promise<Response>;
  const page = (pdfPageNumber: number, extra: Partial<PageRef> = {}): PageRef => ({
    pageId: `p${pdfPageNumber}`, sourceType: 'pdf', pdfPageNumber, widthPt: 1024, heightPt: 768, rotation: 0, ...extra,
  });
  const show = (pages: PageRef[]) =>
    act(() =>
      root.render(
        <>{pages.map((p) => <DiaryEventsLayer key={p.pageId} template={template()} page={p} cssWidth={1024} cssHeight={768} />)}</>,
      ),
    );
  const settle = async (ms = 1000) => {
    for (let i = 0; i < 8; i += 1) await act(async () => void (await vi.advanceTimersByTimeAsync(ms / 8)));
  };
  const texts = (dateKey: string) =>
    [...container.querySelectorAll(`[data-date="${dateKey}"] .diary-event`)].map((e) => e.textContent);

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(2027, 0, 5, 9) });
    localStorage.clear();
    clearCachedCalendarEvents();
    requests = [];
    items = [
      { id: '1', summary: '여행', start: { date: '2027-01-05' }, end: { date: '2027-01-07' } },
      { id: '2', summary: '야간', start: { dateTime: new Date(2027, 0, 7, 23).toISOString() }, end: { dateTime: new Date(2027, 0, 8, 1).toISOString() } },
    ];
    respond = async () => new Response(JSON.stringify({ items }), { status: 200 });
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      requests.push(new URL(String(input)));
      return respond();
    });
    useAppStore.setState({
      settings: { ...DEFAULT_SETTINGS, showDiaryEvents: true },
      googleConnected: true,
      googleSessionExpired: false,
      getValidGoogleToken: async () => 'tok',
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('기본은 꺼짐이고, 꺼져 있으면 Google에 요청하지 않는다', async () => {
    expect(DEFAULT_SETTINGS.showDiaryEvents).toBe(false);
    useAppStore.setState({ settings: DEFAULT_SETTINGS });
    show([page(pageNo.calendar(0))]);
    await settle();
    expect(requests).toHaveLength(0);
    expect(container.innerHTML).toBe('');
  });

  it('자정을 넘기는 일정과 종일 일정이 맞는 날짜에 나온다', async () => {
    show([page(weekPage('2027-01-04'))]);
    await settle();
    expect(['04', '05', '06', '07', '08', '09'].map((d) => texts(`2027-01-${d}`))).toEqual([
      [], ['여행'], ['여행'], ['23:00 야간'], ['야간'], [],
    ]);
  });

  it('보이는 주간 쪽 3개가 같은 달이면 요청은 한 번이고, 5분 안에는 다시 요청하지 않는다', async () => {
    const weeks = ['2027-01-04', '2027-01-11', '2027-01-18'].map((d) => page(weekPage(d)));
    show(weeks);
    await settle();
    expect(requests).toHaveLength(1);
    show([]);
    await settle(4 * 60_000);
    show(weeks);
    await settle();
    expect(requests).toHaveLength(1);
    expect(texts('2027-01-05')).toEqual(['여행']);
    show([]);
    await settle(2 * 60_000);
    show(weeks);
    await settle();
    expect(requests).toHaveLength(2);
  });

  it('빠르게 지나친 쪽의 달은 읽지 않는다', async () => {
    for (let m = 0; m < 11; m += 1) {
      show([page(pageNo.calendar(m))]);
      await settle(80);
    }
    show([page(pageNo.calendar(11))]);
    await settle();
    expect(requests).toHaveLength(1);
    expect(requests[0].searchParams.get('timeMin')).toContain('2027-11-2');
  });

  it('일정을 추가하거나 지우면 바로 다시 읽는다 (읽는 중이었어도)', async () => {
    let finish = () => {};
    respond = () => new Promise((r) => (finish = () => r(new Response(JSON.stringify({ items: [] }), { status: 200 }))));
    show([page(weekPage('2027-01-04'))]);
    await settle();
    expect(requests).toHaveLength(1);
    respond = async () => new Response(JSON.stringify({ items }), { status: 200 });
    act(() => markMonthEventsStale());
    await settle();
    finish();
    await settle();
    expect(texts('2027-01-05')).toEqual(['여행']);
    items = [];
    act(() => markMonthEventsStale());
    await settle();
    expect(texts('2027-01-05')).toEqual([]);
  });

  it('오프라인이면 저장된 일정을 보여준다', async () => {
    show([page(weekPage('2027-01-04'))]);
    await settle();
    show([]);
    await settle(10 * 60_000);
    vi.stubGlobal('navigator', { ...navigator, onLine: false });
    show([page(weekPage('2027-01-04'))]);
    await settle();
    expect(requests).toHaveLength(1);
    expect(texts('2027-01-05')).toEqual(['여행']);
  });

  it('실패해도 저장된 일정이 남고, 쪽을 넘길 때마다 다시 요청하지 않는다', async () => {
    respond = async () => new Response('{}', { status: 403 });
    for (let i = 0; i < 4; i += 1) {
      show([page(weekPage(i % 2 ? '2027-01-04' : '2027-01-11'))]);
      await settle(2000);
    }
    expect(requests).toHaveLength(1);
  });

  it('계정 연결을 끊으면 사라지고, 늦게 온 응답도 저장하지 않는다', async () => {
    show([page(weekPage('2027-01-04'))]);
    await settle();
    let finish = () => {};
    respond = () => new Promise((r) => (finish = () => r(new Response(JSON.stringify({ items }), { status: 200 }))));
    act(() => markMonthEventsStale());
    await settle();
    act(() => {
      clearCachedCalendarEvents();
      useAppStore.setState({ googleConnected: false });
    });
    finish();
    await settle();
    expect(texts('2027-01-05')).toEqual([]);
    expect(JSON.stringify({ ...localStorage })).not.toContain('여행');
  });

  it('다른 노트에서 온 쪽과 속지에는 나오지 않고, 돌린 쪽은 함께 돈다', async () => {
    const n = weekPage('2027-01-04');
    show([page(n, { pdfAssetId: 'x' })]);
    await settle();
    show([page(n, { sourceType: 'template', pdfPageNumber: undefined })]);
    await settle();
    expect(requests).toHaveLength(0);
    act(() =>
      root.render(<DiaryEventsLayer template={template()} page={page(n, { rotation: 90 })} cssWidth={768} cssHeight={1024} />),
    );
    await settle();
    const layer = container.querySelector<HTMLElement>('.diary-events-layer')!;
    expect([layer.style.width, layer.style.height]).toEqual(['1024px', '768px']);
    expect(layer.style.transform).toContain('rotate(90deg)');
  });

  it('일정을 켜도 페이지 저장 내용이 바뀌지 않는다', async () => {
    const before = useAppStore.getState().pagesData;
    show([page(weekPage('2027-01-04'))]);
    await settle();
    expect(texts('2027-01-05')).toEqual(['여행']);
    expect(useAppStore.getState().pagesData).toBe(before);
    vi.useRealTimers();
    expect([await db.pages.count(), await db.syncQueue.count(), await db.notebooks.count()]).toEqual([0, 0, 0]);
  });

  it('캘린더 서랍에서 켜고 끈다. 기본 다이어리가 아니면 버튼이 없다', async () => {
    const nb = { id: 'd', title: 'd', pages: [page(28)], dateMap: {}, diaryTemplate: template() } as unknown as NotebookMeta;
    const drawer = (n: NotebookMeta) =>
      act(() => root.render(<CalendarDrawer notebook={n} currentPageId="p28" onJumpToPageId={() => {}} />));
    const toggle = () => container.querySelector<HTMLInputElement>('#toggle-diary-events');
    drawer(nb);
    expect(toggle()!.checked).toBe(true);
    act(() => toggle()!.click());
    expect(useAppStore.getState().settings.showDiaryEvents).toBe(false);
    drawer({ ...nb, diaryTemplate: undefined });
    expect(toggle()).toBeNull();
    await settle();
  });
});
