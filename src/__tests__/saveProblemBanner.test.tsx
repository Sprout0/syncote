import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { SaveProblemBanner } from '../components/common/SaveProblemBanner.tsx';
import { useAppStore } from '../store/useAppStore.ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('shows until everything is saved, with a way to retry and to see what takes the room', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const retryFailedSaves = vi.fn(async () => {
    useAppStore.setState({ saveProblem: null });
    return true;
  });
  useAppStore.setState({ saveProblem: null, retryFailedSaves });
  await act(async () => root.render(<SaveProblemBanner />));
  expect(host.textContent).toBe('');

  await act(async () => useAppStore.setState({ saveProblem: 'failed' }));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('저장하지 못했습니다');
  expect(host.querySelector('#btn-save-problem-storage')).toBeNull();

  await act(async () => useAppStore.setState({ saveProblem: 'full' }));
  expect(host.textContent).toContain('저장 공간이 부족해');
  await act(async () => (host.querySelector('#btn-save-problem-storage') as HTMLButtonElement).click());
  expect(useAppStore.getState().settingsTab).toBe('storage');
  expect(host.textContent).toBe('');

  await act(async () => useAppStore.setState({ settingsOpen: false }));
  await act(async () => (host.querySelector('#btn-retry-save') as HTMLButtonElement).click());
  expect(retryFailedSaves).toHaveBeenCalledOnce();
  expect(host.textContent).toBe('');
  await act(async () => root.unmount());
});
