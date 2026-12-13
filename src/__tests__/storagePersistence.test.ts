import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ensurePersistentStorage,
  getStorageStatus,
  requestPersistentStorage,
} from '../utils/storagePersistence.ts';

function mockStorage(impl: Record<string, unknown> | undefined) {
  Object.defineProperty(navigator, 'storage', { value: impl, configurable: true });
}

afterEach(() => {
  mockStorage(undefined);
  vi.restoreAllMocks();
});

describe('storagePersistence', () => {
  it('reports unsupported when the StorageManager API is missing', async () => {
    mockStorage(undefined);
    expect(await requestPersistentStorage()).toBe('unsupported');
    expect(await getStorageStatus()).toEqual({ persisted: null, usageBytes: null, quotaBytes: null });
  });

  it('does not call persist() again when already persisted', async () => {
    const persist = vi.fn().mockResolvedValue(true);
    mockStorage({ persisted: vi.fn().mockResolvedValue(true), persist });
    expect(await requestPersistentStorage()).toBe('granted');
    expect(persist).not.toHaveBeenCalled();
  });

  it('maps persist() result and swallows errors', async () => {
    mockStorage({ persisted: vi.fn().mockResolvedValue(false), persist: vi.fn().mockResolvedValue(false) });
    expect(await requestPersistentStorage()).toBe('denied');
    mockStorage({ persist: vi.fn().mockRejectedValue(new Error('nope')) });
    expect(await requestPersistentStorage()).toBe('denied');
  });

  it('reads usage / quota from estimate()', async () => {
    mockStorage({
      persisted: vi.fn().mockResolvedValue(true),
      estimate: vi.fn().mockResolvedValue({ usage: 2048, quota: 1_000_000 }),
    });
    expect(await getStorageStatus()).toEqual({ persisted: true, usageBytes: 2048, quotaBytes: 1_000_000 });
  });

  it('retries once on the first user interaction after a denied startup request', async () => {
    const persist = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    mockStorage({ persisted: vi.fn().mockResolvedValue(false), persist });
    const results: string[] = [];
    const dispose = ensurePersistentStorage((r) => results.push(r));
    await vi.waitFor(() => expect(results).toEqual(['denied']));

    window.dispatchEvent(new Event('pointerdown'));
    window.dispatchEvent(new Event('pointerdown'));
    await vi.waitFor(() => expect(results).toEqual(['denied', 'granted']));
    expect(persist).toHaveBeenCalledTimes(2);
    dispose();
  });
});
