import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsModal } from '../components/common/SettingsModal.tsx';
import { DEFAULT_SETTINGS } from '../db/defaults.ts';
import { useAppStore } from '../store/useAppStore.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const original = useAppStore.getState();
const S = () => useAppStore.getState();
let host: HTMLDivElement;
let root: Root;
const $ = <T extends HTMLElement = HTMLButtonElement>(sel: string) => host.querySelector<T>(sel);
const click = (sel: string) => act(() => $(sel)!.click());
const render = async (state: Partial<typeof original> = {}) => {
  act(() => useAppStore.setState(state));
  await act(async () => root.render(<SettingsModal />));
};
const phone = () =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
const TABS = ['display', 'pen', 'toolbar', 'sync', 'backup', 'storage'];

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  useAppStore.setState({ ...original, settings: DEFAULT_SETTINGS, settingsOpen: true }, true);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  useAppStore.setState(original, true);
});

describe('설정: 태블릿', () => {
  it('왼쪽에 여섯 항목과 지금 값이 보이고 화면 설정부터 열린다', async () => {
    await render({
      settings: { ...DEFAULT_SETTINGS, themeMode: 'light', toolbarDock: 'top', palmRejection: false, shapeSnapEnabled: true, scribbleEraseEnabled: true },
    });
    const text = (tab: string) => $(`#tab-settings-${tab}`)!.textContent;
    expect([...host.querySelectorAll('.settings-nav button')].map((b) => b.id)).toEqual(TABS.map((t) => `tab-settings-${t}`));
    expect(text('display')).toBe('화면라이트 · 도구줄 위쪽');
    expect(text('pen')).toBe('필기도형 보정, 문질러 지우기 켜짐');
    expect(text('sync')).toBe('Google 동기화연결 안 됨');
    expect(text('backup')).toBe('백업아직 백업한 적 없음');
    expect($('#tab-settings-display')!.getAttribute('aria-current')).toBe('true');
    expect($('.settings-pane h2')!.textContent).toBe('화면');
  });

  it('항목마다 그 내용만 보인다', async () => {
    await render();
    const has = { display: '#theme-selector', pen: '#toggle-scribble-erase', toolbar: '#toolbar-settings-panel', sync: '#btn-google-connect', backup: '#backup-card', storage: '#image-quality-selector' };
    for (const [tab, own] of Object.entries(has)) {
      await act(async () => $(`#tab-settings-${tab}`)!.click());
      for (const sel of Object.values(has)) expect(Boolean($(sel)), `${tab} ${sel}`).toBe(sel === own);
    }
  });

  it('테마와 도구줄 위치를 바꾼다', async () => {
    await render();
    click('#theme-dark');
    expect(S().settings.themeMode).toBe('dark');
    expect($('#tab-settings-display')!.textContent).toContain('다크');
    click('#dock-left');
    expect(S().settings.toolbarDock).toBe('left');
    click('#toggle-pdf-night');
    expect(S().settings.pdfNightMode).toBe(!DEFAULT_SETTINGS.pdfNightMode);
  });

  it('필기 설정은 스위치이고, S펜 항목은 눌러야 펼쳐진다', async () => {
    await render({ settingsTab: 'pen' });
    for (const [id, key] of [['toggle-palm', 'palmRejection'], ['toggle-shape-snap', 'shapeSnapEnabled'], ['toggle-scribble-erase', 'scribbleEraseEnabled']] as const) {
      const before = S().settings[key];
      expect($(`#${id}`)!.getAttribute('role')).toBe('switch');
      click(`#${id}`);
      expect(S().settings[key]).toBe(!before);
    }
    expect($('#btn-spen-action')!.textContent).toContain('끄기');
    expect($('#spen-action-selector')).toBeNull();
    click('#btn-spen-action');
    act(() => [...host.querySelectorAll<HTMLButtonElement>('#spen-action-selector button')].find((b) => b.textContent!.includes('1회 지우기'))!.click());
    expect(S().settings.sPenButtonAction).toBe('one-shot');
    expect($('#btn-spen-action')!.textContent).toContain('1회 지우기');
    expect($('#spen-signal-tester')).toBeNull();
    click('#btn-spen-test');
    expect($('#spen-signal-tester')).not.toBeNull();
  });

  it('클라이언트 ID는 고급 설정 안에 접혀 있다', async () => {
    await render({
      settingsTab: 'sync',
      pendingSyncCount: 13,
      settings: { ...DEFAULT_SETTINGS, googleClientId: 'x.apps.googleusercontent.com' },
    });
    expect($('#btn-google-connect')!.disabled).toBe(false);
    const advanced = $<HTMLDetailsElement>('#sync-advanced')!;
    expect(advanced.open).toBe(false);
    expect(advanced.querySelector('#input-google-client-id')).not.toBeNull();
    expect($('.settings-pane')!.textContent).toContain('올릴 변경 13건');
    expect($('.settings-pane')!.textContent).toContain('기록 없음');
  });

  it('클라이언트 ID가 없으면 연결 버튼이 꺼지고 고급 설정이 열려 있다', async () => {
    await render({ settingsTab: 'sync', settings: { ...DEFAULT_SETTINGS, googleClientId: '' } });
    // No ID is built into the test build
    expect($('#btn-google-connect')!.disabled).toBe(true);
    expect($<HTMLDetailsElement>('#sync-advanced')!.open).toBe(true);
    expect($('.settings-pane')!.textContent).toContain('클라이언트 ID를 먼저 입력');
  });

  it('연결된 뒤에는 계정과 지금 동기화가 보인다', async () => {
    const sync = vi.fn(async () => true);
    await render({ settingsTab: 'sync', googleConnected: true, googleUser: { email: 'a@example.com' } as never, syncNow: sync });
    expect($('.settings-pane')!.textContent).toContain('a@example.com');
    expect($('#btn-google-connect')).toBeNull();
    click('#btn-sync-now');
    expect(sync).toHaveBeenCalled();
  });

  it('X나 Esc로 닫으면 다음에는 처음 항목부터 열린다', async () => {
    await render({ settingsTab: 'storage' });
    click('.settings-modal [aria-label="닫기"]');
    expect([S().settingsOpen, S().settingsTab]).toEqual([false, null]);
    act(() => useAppStore.setState({ settingsOpen: true }));
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(S().settingsOpen).toBe(false);
  });
});

describe('설정: 휴대전화', () => {
  it('목록에서 고르면 그 화면으로 가고, 뒤로 가면 목록이다', async () => {
    phone();
    await render();
    expect(host.querySelectorAll('.settings-nav button')).toHaveLength(6);
    expect($('.settings-pane')).toBeNull();
    click('#tab-settings-pen');
    expect($('.settings-nav')).toBeNull();
    expect($('.settings-pane h2')!.textContent).toBe('필기');
    click('[aria-label="설정 목록으로"]');
    expect($('.settings-pane')).toBeNull();
    expect(host.querySelectorAll('.settings-nav button')).toHaveLength(6);
  });

  it('도구줄 편집처럼 항목을 정해 열면 바로 그 화면이다', async () => {
    phone();
    S().openSettingsTab('toolbar');
    await render();
    expect($('#toolbar-settings-panel')).not.toBeNull();
  });
});
