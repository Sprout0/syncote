import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CalendarDrawer } from '../components/editor/CalendarDrawer.tsx';
import { DiaryEventsLayer } from '../components/editor/DiaryEventsLayer.tsx';
import { LibraryCalendarModal } from '../components/library/LibraryCalendarModal.tsx';
import { DEFAULT_SETTINGS } from '../db/defaults.ts';
import { buildWeeks, sampleDiaryPageNumbers } from '../engine/sampleDiaryLayout.ts';
import { useAppStore } from '../store/useAppStore.ts';
import { clearCachedCalendarEvents, loadCachedMonthEvents, markMonthEventsStale } from '../sync/calendarClient.ts';
import { clearGoogleSession, loadStoredGoogleSession, saveGoogleSession } from '../sync/googleAuth.ts';
import type { DiaryTemplate, NotebookMeta, PageRef } from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const template: DiaryTemplate = { kind: 'sample-diary', year: 2027, orientation: 'landscape', layout: 'weekly' };
const pageNo = sampleDiaryPageNumbers('weekly');
const JAN = pageNo.calendar(0);
const MONTH_CACHE = 'syncote_cal_month_cache_v1';
const pageOf = (n: number): PageRef => ({
  pageId: `p${n}`, sourceType: 'pdf', pdfPageNumber: n, widthPt: 1024, heightPt: 768, rotation: 0,
});

describe('다이어리 일정과 Google 계정', () => {
  let container: HTMLDivElement;
  let root: Root;
  /** Account whose token each calendar request was made with */
  let requests: string[];
  let respond: (account: string) => Promise<Response>;
  /** Account chosen in the Google window; null: the window could not open */
  let signInAs: string | null;
  let tokenRequests: number;
  let revoke: (done: () => void) => void;

  const settle = async (ms = 1000) => {
    for (let i = 0; i < 8; i += 1) await act(async () => void (await vi.advanceTimersByTimeAsync(ms / 8)));
  };
  const show = (pages: number[]) =>
    act(() =>
      root.render(
        <>{pages.map((n) => <DiaryEventsLayer key={n} template={template} page={pageOf(n)} cssWidth={1024} cssHeight={768} />)}</>,
      ),
    );
  const texts = () => [...container.querySelectorAll('[data-date="2027-01-05"] .diary-event')].map((e) => e.textContent);
  const session = (account: string, ttl = 3_600_000) =>
    saveGoogleSession({ accessToken: account, expiresAt: Date.now() + ttl, user: { email: `${account}@example.com` }, clientId: 'cid' });
  const answer = (account: string) =>
    new Response(
      JSON.stringify({ items: [{ id: account, summary: `${account} 일정`, start: { date: '2027-01-05' }, end: { date: '2027-01-06' } }] }),
      { status: 200 },
    );
  const connect = async (account: string) => {
    signInAs = account;
    await act(async () => {
      const done = useAppStore.getState().connectGoogleAccount();
      await vi.advanceTimersByTimeAsync(200);
      await done;
    });
  };
  const disconnect = (opts?: { revoke?: boolean }) =>
    act(async () => {
      const done = useAppStore.getState().disconnectGoogleAccount(opts);
      await vi.advanceTimersByTimeAsync(2000);
      await done;
    });

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(2027, 0, 5, 9) });
    localStorage.clear();
    clearCachedCalendarEvents();
    requests = [];
    respond = async (account) => answer(account);
    signInAs = null;
    tokenRequests = 0;
    revoke = (done) => done();
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: { headers?: Record<string, string> }) => {
      const account = String(init?.headers?.Authorization).replace('Bearer ', '').replace('+', '');
      if (!String(input).includes('/calendar/')) return new Response(JSON.stringify({ email: `${account}@example.com` }));
      requests.push(account);
      return respond(account);
    });
    vi.stubGlobal('google', {
      accounts: {
        oauth2: {
          revoke: (_token: string, done: () => void) => revoke(done),
          initTokenClient: (c: { callback: (r: object) => void; error_callback: (e: object) => void }) => ({
            requestAccessToken: () => {
              tokenRequests += 1;
              const account = signInAs;
              setTimeout(
                () => (account ? c.callback({ access_token: `${account}+`, expires_in: 3600 }) : c.error_callback({ type: 'popup_failed_to_open' })),
                50,
              );
            },
          }),
        },
      },
    });
    useAppStore.setState({
      settings: { ...DEFAULT_SETTINGS, showDiaryEvents: true, googleClientId: 'cid' },
      googleConnected: true,
      googleSessionExpired: false,
      syncNow: async () => undefined as never,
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

  it('연결을 끊고 다른 계정으로 연결하면 이전 계정 일정이 남지 않는다', async () => {
    session('A');
    show([JAN]);
    await settle();
    expect(texts()).toEqual(['A 일정']);
    await disconnect();
    expect(loadCachedMonthEvents('2027-01')).toBeNull();
    await connect('B');
    expect(texts()).toEqual([]);
    await settle();
    expect(texts()).toEqual(['B 일정']);
  });

  it('만료 뒤 다른 계정으로 로그인하면 이전 계정 일정이 바로 사라진다', async () => {
    session('A');
    show([JAN]);
    await settle();
    act(() => useAppStore.setState({ googleSessionExpired: true }));
    expect(texts()).toEqual(['A 일정']);
    respond = async () => new Response('{}', { status: 403 });
    await connect('B');
    await settle();
    expect(texts()).toEqual([]);
    expect(localStorage.getItem(MONTH_CACHE) ?? '').not.toContain('A 일정');
  });

  it('다른 계정으로 로그인한 뒤 늦게 온 이전 계정의 응답은 버린다', async () => {
    let finish = () => {};
    respond = (account) => new Promise((r) => (finish = () => r(answer(account))));
    session('A');
    show([JAN]);
    await settle();
    respond = async (account) => answer(account);
    await connect('B');
    finish();
    await settle();
    expect(texts()).toEqual(['B 일정']);
  });

  it('연결을 끊는 중에 끝난 로그인 갱신이 계정을 되살리지 않는다', async () => {
    session('A', 0);
    signInAs = 'A';
    const token = useAppStore.getState().getValidGoogleToken({ interactive: false });
    await disconnect();
    expect(await token).toBeNull();
    expect(loadStoredGoogleSession()).toBeNull();
    expect(useAppStore.getState().googleConnected).toBe(false);
  });

  it('로그인 갱신이 실패한 직후 다시 연결하면 바로 일정을 읽는다', async () => {
    session('A', 0);
    show([JAN]);
    await settle();
    expect(useAppStore.getState().googleSessionExpired).toBe(true);
    await connect('A');
    await settle();
    expect(texts()).toEqual(['A 일정']);
  });

  it('느리게 연결을 끊고 1분 안에 연결해도 일정을 읽는다', async () => {
    revoke = (done) => void setTimeout(done, 900);
    session('A');
    show([JAN]);
    await settle();
    await disconnect({ revoke: true });
    await connect('B');
    await settle();
    expect(texts()).toEqual(['B 일정']);
  });

  it('권한 오류 뒤 같은 계정으로 다시 연결하면 바로 일정을 읽는다', async () => {
    respond = async () => new Response('{}', { status: 403 });
    session('A');
    show([JAN]);
    await settle();
    await settle(3 * 60_000);
    expect(requests).toHaveLength(1);
    respond = async (account) => answer(account);
    await connect('A');
    await settle();
    expect(texts()).toEqual(['A 일정']);
  });

  it('잠깐 실패하면 1분 뒤에 다시 읽는다. 그 사이 쪽을 넘겼다 와도 같다', async () => {
    respond = async () => new Response('{}', { status: 500 });
    session('A');
    show([JAN]);
    await settle();
    show([]);
    show([JAN]);
    respond = async (account) => answer(account);
    await settle(30_000);
    expect(requests).toHaveLength(1);
    await settle(35_000);
    expect(requests).toHaveLength(2);
    expect(texts()).toEqual(['A 일정']);
  });

  it('세로로 이어 보기에서 지금 화면에 있는 쪽의 달만 읽는다', async () => {
    const watching = new Map<Element, (entries: { isIntersecting: boolean }[]) => void>();
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        cb: (entries: { isIntersecting: boolean }[]) => void;
        constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
          this.cb = cb;
        }
        observe(el: Element) {
          watching.set(el, this.cb);
        }
        disconnect() {}
      },
    );
    session('A');
    show(buildWeeks(2027).map((_, i) => pageNo.body(i)));
    await settle();
    expect(requests).toHaveLength(0);
    const seen = [...watching.values()];
    expect(seen).toHaveLength(buildWeeks(2027).length);
    for (const [i, cb] of seen.entries()) {
      act(() => {
        seen[i - 1]?.([{ isIntersecting: false }]);
        cb([{ isIntersecting: true }]);
      });
      await settle(80);
    }
    await settle();
    expect(requests).toHaveLength(1);
    // Coming back to the app, or changing an event, reads only what is on the screen
    await settle(6 * 60_000);
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    expect(requests).toHaveLength(2);
    act(() => markMonthEventsStale());
    await settle();
    expect(requests).toHaveLength(3);
  });

  it('여러 달을 한꺼번에 읽어도 로그인 갱신은 한 번만 한다', async () => {
    session('A', 0);
    signInAs = 'A';
    show([pageNo.calendar(0), pageNo.calendar(3), pageNo.calendar(6)]);
    await settle();
    expect(tokenRequests).toBe(1);
    expect(requests).toHaveLength(3);
  });

  it('저장된 일정이 없는 달은 그릴 때마다 저장소를 다시 읽지 않는다', async () => {
    useAppStore.setState({ googleSessionExpired: true });
    const pages = [pageNo.calendar(0), pageNo.calendar(3)];
    show(pages);
    const read = vi.spyOn(Storage.prototype, 'getItem');
    for (let i = 0; i < 5; i += 1) show(pages);
    expect(read.mock.calls.filter(([key]) => key === MONTH_CACHE)).toHaveLength(0);
    read.mockRestore();
  });

  it.each([
    ['null 항목', { '2027-01': null }],
    ['읽은 시각이 없음', { '2027-01': { events: [] } }],
    ['읽은 시각이 미래', { '2027-01': { fetchedAt: Date.UTC(2030, 0, 1), events: [] } }],
  ])('저장된 일정이 망가져 있어도 다시 읽는다: %s', async (_n, stored) => {
    localStorage.setItem(MONTH_CACHE, JSON.stringify(stored));
    session('A');
    expect(() => markMonthEventsStale()).not.toThrow();
    localStorage.setItem(MONTH_CACHE, JSON.stringify(stored));
    show([JAN]);
    await settle();
    expect(texts()).toEqual(['A 일정']);
  });

  describe('열어 둔 캘린더', () => {
    const nb = { id: 'd', title: 'd', pages: [pageOf(JAN)], dateMap: {}, diaryTemplate: template } as unknown as NotebookMeta;
    const open = {
      '서랍 (일)': () => <CalendarDrawer notebook={nb} currentPageId={`p${JAN}`} onJumpToPageId={() => {}} />,
      '서랍 (월)': () => <CalendarDrawer notebook={nb} currentPageId={`p${JAN}`} onJumpToPageId={() => {}} />,
      '서재 달력': () => <LibraryCalendarModal notebooks={[nb]} onClose={() => {}} />,
    };
    it.each(Object.entries(open))('%s: 다른 계정으로 로그인하면 이전 계정 일정이 바로 사라진다', async (name, view) => {
      localStorage.setItem('syncote_cal_view_v1', name === '서랍 (월)' ? 'month' : 'day');
      session('A');
      act(() => root.render(view()));
      await settle();
      expect(container.textContent).toContain('A 일정');
      respond = async () => new Response('{}', { status: 403 });
      await connect('B');
      await settle();
      expect(container.textContent).not.toContain('A 일정');
    });

    it('일정을 추가하면서 계정을 바꿔도 이전 계정의 일정이 새 계정에 저장되지 않는다', async () => {
      session('A');
      act(() => root.render(open['서랍 (일)']()));
      await settle();
      const click = (sel: string) => act(() => container.querySelector<HTMLElement>(sel)!.click());
      click('#btn-calendar-new-event');
      const title = container.querySelector<HTMLInputElement>('#input-cal-title')!;
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, '새 약속');
        title.dispatchEvent(new Event('input', { bubbles: true }));
      });
      session('A', 0);
      signInAs = 'B';
      act(() => container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
      await settle(3000);
      expect(useAppStore.getState().googleUser?.email).toBe('B@example.com');
      expect(JSON.stringify({ ...localStorage })).not.toContain('A 일정');
      expect(container.textContent).not.toContain('A 일정');
    });
  });

  describe('다른 탭', () => {
    const otherTab = (change: () => void) =>
      act(() => {
        change();
        useAppStore.getState().handleGoogleSessionChange();
      });

    it('연결을 끊으면 이 탭의 일정도 사라진다', async () => {
      session('A');
      show([JAN]);
      await settle();
      otherTab(clearGoogleSession);
      await settle();
      expect(texts()).toEqual([]);
      expect(loadCachedMonthEvents('2027-01')).toBeNull();
      expect(useAppStore.getState()).toMatchObject({ googleConnected: false, googleUser: null });
    });

    it('다른 계정으로 바꾸면 이 탭도 그 계정의 일정을 읽는다', async () => {
      session('A');
      useAppStore.setState({ googleUser: { email: 'A@example.com' } });
      show([JAN]);
      await settle();
      otherTab(() => session('B'));
      expect(texts()).toEqual([]);
      await settle();
      expect(texts()).toEqual(['B 일정']);
      expect(useAppStore.getState().googleUser?.email).toBe('B@example.com');
    });

    it('같은 계정의 로그인 갱신은 일정을 지우지 않고, 만료 표시만 푼다', async () => {
      session('A');
      useAppStore.setState({ googleUser: { email: 'A@example.com' } });
      show([JAN]);
      await settle();
      useAppStore.setState({ googleSessionExpired: true });
      otherTab(() => session('A'));
      expect(texts()).toEqual(['A 일정']);
      await settle();
      expect(requests).toHaveLength(1);
      expect(useAppStore.getState().googleSessionExpired).toBe(false);
    });
  });
});
