import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryView } from '../components/library/LibraryView.tsx';
import { COVER_PALETTE } from '../db/defaults.ts';
import { useAppStore } from '../store/useAppStore.ts';
import { nextCoverColor } from '../utils/coverColor.ts';
import { getTodayDateKey } from '../utils/pageOps.ts';
import { SYNCOTE_SCHEMA_VERSION, type NotebookMeta } from '../types/schema.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const nb = (id: string, extra: Partial<NotebookMeta> = {}): NotebookMeta => ({
  schemaVersion: SYNCOTE_SCHEMA_VERSION,
  id,
  title: id,
  folderId: null,
  tags: [],
  favorite: false,
  isPrimaryDiary: false,
  coverColor: '#111111',
  viewMode: 'single',
  hasSourcePdf: false,
  pages: [],
  dateMap: {},
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

const original = useAppStore.getState();
let host: HTMLDivElement;
let root: Root;
const $ = <T extends HTMLElement = HTMLButtonElement>(sel: string) => host.querySelector<T>(sel);
const click = (sel: string) => act(() => $(sel)!.click());
const render = (state: Partial<typeof original> = {}) => {
  act(() => useAppStore.setState(state));
  act(() => root.render(<LibraryView />));
};
const phone = (on: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: on && query.includes('max-width'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  useAppStore.setState({ ...original, notebooks: [], folders: [], loading: false }, true);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  useAppStore.setState(original, true);
});

describe('새로 만들기 메뉴', () => {
  it('세 가지 만들기가 메뉴 안에 있다', () => {
    render();
    expect($('#btn-new-notebook')).toBeNull();
    click('#btn-create');
    expect($('#btn-create')!.getAttribute('aria-expanded')).toBe('true');
    const items = [...host.querySelectorAll('.create-menu [role="menuitem"]')].map((b) => b.id);
    expect(items).toEqual(['btn-new-notebook', 'btn-import-pdf', 'btn-sample-diary']);
  });

  it('고르면 메뉴가 닫히고 그 창이 열린다', () => {
    render();
    click('#btn-create');
    click('#btn-new-notebook');
    expect($('.create-menu')).toBeNull();
    expect($('#btn-confirm-create-notebook')).not.toBeNull();
    click('.modal-header [aria-label="닫기"]');
    click('#btn-create');
    click('#btn-sample-diary');
    expect($('.create-menu')).toBeNull();
    expect($('#btn-sample-diary-create')).not.toBeNull();
  });

  it('PDF 불러오기는 파일 선택을 연다', () => {
    render();
    const pick = vi.spyOn($<HTMLInputElement>('input[type="file"]')!, 'click').mockImplementation(() => undefined);
    click('#btn-create');
    click('#btn-import-pdf');
    expect(pick).toHaveBeenCalledTimes(1);
    expect($('.create-menu')).toBeNull();
  });

  it('바깥을 누르거나 Esc를 누르면 닫힌다', () => {
    render();
    click('#btn-create');
    act(() => {
      $('.library-content')!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect($('.create-menu')).toBeNull();
    click('#btn-create');
    act(() => {
      $('#btn-create')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect($('.create-menu')).toBeNull();
  });

  it('휴대전화에서는 빠른 메모가 메뉴 안으로 들어간다', () => {
    const memo = vi.fn(async () => undefined);
    render({ openQuickMemo: memo });
    expect($('.library-topbar #btn-quick-memo')).not.toBeNull();
    act(() => root.unmount());
    root = createRoot(host);
    phone(true);
    render();
    expect($('#btn-quick-memo')).toBeNull();
    click('#btn-create');
    click('.create-menu #btn-quick-memo');
    expect(memo).toHaveBeenCalledTimes(1);
  });
});

describe('서재 위쪽 줄', () => {
  it('화면 테마는 위쪽 줄에 없다 (설정에 있다)', () => {
    render();
    expect($('#btn-library-theme')).toBeNull();
  });

  it('동기화 상태는 그림 버튼의 이름과 점으로 알린다', () => {
    const label = () => $('#btn-library-sync')!.getAttribute('aria-label');
    const dot = () => $('#btn-library-sync .sync-dot')?.className ?? null;
    render();
    expect(label()).toBe('동기화 상태: 연결 안 됨');
    expect(dot()).toContain('is-warn');
    render({ googleConnected: true, syncStatus: 'idle', pendingSyncCount: 0 });
    expect(label()).toBe('동기화 상태: 동기화됨');
    expect(dot()).toContain('is-ok');
    render({ pendingSyncCount: 3 });
    expect(label()).toBe('동기화 상태: 올릴 변경 3건');
    expect(dot()).toContain('is-pending');
    render({ syncStatus: 'syncing' });
    expect(label()).toBe('동기화 상태: 동기화 중');
    expect($('#btn-library-sync')!.disabled).toBe(true);
    render({ syncStatus: 'offline' });
    expect(label()).toBe('동기화 상태: 오프라인');
    render({ syncStatus: 'idle', googleSessionExpired: true });
    expect(label()).toBe('동기화 상태: 다시 연결 필요');
    expect(dot()).toContain('is-error');
    render({ syncStatus: 'error', googleSessionExpired: false });
    expect(label()).toBe('동기화 상태: 동기화 실패');
    expect(dot()).toContain('is-error');
  });
});

describe('오늘 페이지 열기', () => {
  it('대표 다이어리가 있으면 버튼 하나로 연다 (오늘 날짜가 보인다)', () => {
    const open = vi.fn(async () => undefined);
    render({ notebooks: [nb('다이어리', { isPrimaryDiary: true })], openTodayDiaryPage: open });
    const [, m, d] = getTodayDateKey().split('-').map(Number);
    expect($('#btn-today-diary')!.textContent).toContain('오늘 페이지 열기');
    expect($('#btn-today-diary')!.textContent).toContain(`${m}월 ${d}일`);
    click('#btn-today-diary');
    // Beside the list too, where the sidebar is hidden
    expect($('.library-content .today-strip')!.textContent).toContain('다이어리');
    click('.library-content .today-strip');
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('대표 다이어리가 없으면 다이어리 만들기를 권한다', () => {
    render({ notebooks: [nb('노트')] });
    expect($('#btn-today-diary')).toBeNull();
    expect($('.today-strip')).toBeNull();
    click('#btn-start-diary');
    expect($('#btn-sample-diary-create')).not.toBeNull();
  });
});

describe('노트 카드', () => {
  it('제목 아래에 대표 다이어리·쪽수·날짜만 보이고 별은 표지 위에 있다', () => {
    const fav = vi.fn(async () => undefined);
    render({
      notebooks: [nb('여행', { isPrimaryDiary: true, tags: ['휴가'], updatedAt: new Date(2026, 11, 28).getTime() })],
      toggleNotebookFavorite: fav,
    });
    expect($('.library-section-heading')!.textContent).toContain('전체 노트1권');
    expect($('.notebook-card-primary')!.textContent).toBe('대표 다이어리');
    expect($('.notebook-card-sub')!.textContent).toBe('0쪽 · 12월 28일');
    expect($('.notebook-cover')!.textContent).not.toContain('대표 다이어리');
    const star = $('.notebook-cover .notebook-star')!;
    expect(star.getAttribute('aria-pressed')).toBe('false');
    act(() => star.click());
    expect(fav).toHaveBeenCalledWith('여행');
  });

  it('휴지통에서는 별과 메뉴 대신 남은 날과 복원이 보인다', () => {
    render({ notebooks: [nb('버림', { trashedAt: Date.now() })], libraryFilter: 'trash' });
    expect($('.notebook-star')).toBeNull();
    expect($('[aria-label="노트북 메뉴"]')).toBeNull();
    expect($('.notebook-cover')!.textContent).toContain('후 영구 삭제');
    expect($('.btn-trash-restore')).not.toBeNull();
  });
});

describe('표지 색', () => {
  it('가장 적게 쓴 색을 차례로 고른다', () => {
    expect(new Set(COVER_PALETTE).size).toBe(COVER_PALETTE.length);
    expect(nextCoverColor([])).toBe(COVER_PALETTE[0]);
    expect(nextCoverColor([nb('a', { coverColor: COVER_PALETTE[0] })])).toBe(COVER_PALETTE[1]);
    expect(nextCoverColor(COVER_PALETTE.map((c, i) => nb(`n${i}`, { coverColor: c })))).toBe(COVER_PALETTE[0]);
    // Trashed notebooks do not count
    expect(nextCoverColor([nb('a', { coverColor: COVER_PALETTE[0], trashedAt: 1 })])).toBe(COVER_PALETTE[0]);
  });

  it('새 노트북은 다른 노트와 겹치지 않는 색으로 시작한다', () => {
    const create = vi.fn(async () => nb('새'));
    render({ notebooks: [nb('a', { coverColor: COVER_PALETTE[0] })], createNewNotebook: create });
    click('#btn-create');
    click('#btn-new-notebook');
    click('#btn-confirm-create-notebook');
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ coverColor: COVER_PALETTE[1] }));
  });
});
