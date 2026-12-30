import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App.tsx';
import { ErrorBoundary } from '../components/common/ErrorBoundary.tsx';
import * as storage from '../db/storage.ts';
import { useAppStore } from '../store/useAppStore.ts';
import * as reload from '../utils/reloadApp.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const app = () => useAppStore.getState();
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 60))));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  sessionStorage.clear();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  useAppStore.setState({ initialized: false, loading: false, loadFailed: false, notebooks: [], activeNotebookId: null, settingsOpen: false, toastMessage: null });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});
const button = (id: string) => host.querySelector<HTMLButtonElement>(id)!;

describe('notebooks that cannot be read', () => {
  it('are not shown as an empty library, and appear after trying again', async () => {
    const nb = await storage.createTemplateNotebook({ title: '일기장', template: 'lined' });
    const list = vi.spyOn(storage.db.notebooks, 'toArray').mockRejectedValue(new Error('disk'));
    const order = vi.spyOn(storage.db.notebooks, 'orderBy').mockImplementation(() => {
      throw new Error('disk');
    });
    await act(async () => root.render(<App />));
    await settle();
    expect(host.textContent).toContain('노트를 읽지 못했습니다');
    expect(host.textContent).not.toContain('0권');
    list.mockRestore();
    order.mockRestore();
    await act(async () => button('#btn-retry-load').click());
    await settle();
    expect(app().notebooks.map((n) => n.id)).toContain(nb.id);
    expect(host.textContent).toContain('일기장');
  });

  it('say so when one notebook cannot be opened', async () => {
    const nb = await storage.createTemplateNotebook({ title: '한 권', template: 'lined' });
    useAppStore.setState({ initialized: true, notebooks: [nb] });
    vi.spyOn(storage.db.pages, 'where').mockImplementation(() => {
      throw new Error('disk');
    });
    await app().openNotebook(nb.id);
    expect(app().activeNotebookId).toBeNull();
    expect(app().toastMessage).toContain('노트를 읽지 못했습니다');
  });
});

describe('a screen that breaks', () => {
  let broken: Error | null;
  const Part = () => {
    if (broken) throw broken;
    return <p>정상 화면</p>;
  };

  it('shows what happened and can be opened again', async () => {
    broken = new Error('boom');
    await act(async () => root.render(<ErrorBoundary onLeave={() => undefined}><Part /></ErrorBoundary>));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('문제가 생겼습니다');
    expect(host.textContent).toContain('boom');
    broken = null;
    await act(async () => button('#btn-error-retry').click());
    expect(host.textContent).toBe('정상 화면');
  });

  it('starts the app again when a file of the app is missing', async () => {
    const again = vi.spyOn(reload, 'reloadApp').mockResolvedValue();
    broken = new TypeError('Failed to fetch dynamically imported module: /assets/EditorView-x.js');
    await act(async () => root.render(<ErrorBoundary onLeave={() => undefined}><Part /></ErrorBoundary>));
    expect(host.textContent).toContain('화면을 불러오지 못했습니다');
    await act(async () => button('#btn-error-retry').click());
    expect(again).toHaveBeenCalledOnce();
  });

  it('can be left', async () => {
    broken = new Error('boom');
    const leave = vi.fn(() => (broken = null));
    await act(async () => root.render(<ErrorBoundary onLeave={leave}><Part /></ErrorBoundary>));
    await act(async () => button('#btn-error-leave').click());
    expect(leave).toHaveBeenCalledOnce();
    expect(host.textContent).toBe('정상 화면');
  });
});

it('opens the same notebook again after the app was started again on purpose', async () => {
  const nb = await storage.createTemplateNotebook({ title: '열려 있던 노트', template: 'lined' });
  reload.rememberOpenNotebook(nb.id);
  const open = vi.fn(async () => undefined);
  const original = app().openNotebook;
  useAppStore.setState({ openNotebook: open });
  await act(async () => root.render(<App />));
  await settle();
  expect(open).toHaveBeenCalledWith(nb.id);
  expect(reload.takeRememberedNotebook()).toBeNull();
  useAppStore.setState({ openNotebook: original });
});
