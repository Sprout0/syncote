import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../db/defaults.ts';
import { useAppStore } from '../store/useAppStore.ts';
import { DriveApiError } from '../sync/driveClient.ts';
import { saveGoogleSession } from '../sync/googleAuth.ts';
import * as engine from '../sync/syncEngine.ts';

vi.mock('../sync/syncEngine.ts', async (original) => ({
  ...(await original<typeof engine>()),
  runIncrementalSync: vi.fn(),
}));
const sync = vi.mocked(engine.runIncrementalSync);
const app = () => useAppStore.getState();

describe('after a sync that failed', () => {
  beforeEach(() => {
    localStorage.clear();
    saveGoogleSession({ accessToken: 't', expiresAt: Date.now() + 9e7, clientId: 'c', user: { email: 'a@example.com' } });
    useAppStore.setState({ googleConnected: true, googleSessionExpired: false, syncStatus: 'idle', syncError: null, settings: { ...DEFAULT_SETTINGS, autoSyncEnabled: true } });
    sync.mockReset();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => vi.useRealTimers());

  const realTimeout = setTimeout;
  const later = async (s: number) => {
    await vi.advanceTimersByTimeAsync(s * 1000);
    for (let i = 0; i < 12; i++) await new Promise((r) => realTimeout(r, 1));
  };

  it('tries again by itself, less and less often, until it works', async () => {
    sync.mockRejectedValue(new Error('서버가 응답하지 않습니다.'));
    await app().syncNow({ silent: true });
    expect(app().syncStatus).toBe('error');
    expect(app().syncError).toContain('자동으로 다시 시도');
    await later(14);
    expect(sync).toHaveBeenCalledTimes(1);
    await later(2);
    expect(sync).toHaveBeenCalledTimes(2);
    await later(30);
    expect(sync).toHaveBeenCalledTimes(2);
    await later(31);
    expect(sync).toHaveBeenCalledTimes(3);
    sync.mockResolvedValue({ lastSyncedAt: 5 } as never);
    await later(301);
    expect(sync).toHaveBeenCalledTimes(4);
    expect(app().syncStatus).toBe('idle');
    await later(1000);
    expect(sync).toHaveBeenCalledTimes(4);
    // The next trouble starts with the short wait again
    sync.mockRejectedValue(new Error('x'));
    await app().syncNow({ silent: true });
    await later(16);
    expect(sync).toHaveBeenCalledTimes(6);
  });

  it('does not try again when signing in is needed, or automatic sync is off', async () => {
    sync.mockRejectedValue(new DriveApiError('no', 401));
    await app().syncNow({ silent: true });
    await later(1000);
    expect(sync).toHaveBeenCalledTimes(1);
    saveGoogleSession({ accessToken: 't', expiresAt: Date.now() + 9e7, clientId: 'c', user: { email: 'a@example.com' } });
    useAppStore.setState({ googleSessionExpired: false, settings: { ...DEFAULT_SETTINGS, autoSyncEnabled: false } });
    sync.mockRejectedValue(new Error('x'));
    await app().syncNow({ silent: true });
    expect(app().syncError).not.toContain('자동');
    await later(1000);
    expect(sync).toHaveBeenCalledTimes(2);
  });
});
