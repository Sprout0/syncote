import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

async function loadModule(isBeta: boolean) {
  vi.resetModules();
  vi.doMock('../utils/appChannel.ts', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../utils/appChannel.ts')>()),
    IS_BETA: isBeta,
  }));
  return import('../sync/stableGoogleSetup.ts');
}

function createStableDb(clientId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('syncote_db_v1', 50);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('settings', { keyPath: 'key' });
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const database = req.result;
      const tx = database.transaction('settings', 'readwrite');
      tx.objectStore('settings').put({ key: 'app_settings_v1', value: { googleClientId: clientId } });
      tx.oncomplete = () => {
        database.close();
        resolve();
      };
    };
  });
}

function deleteDb(name: string): Promise<void> {
  return new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
  });
}

describe('beta reuses the stable app Google client ID (read-only)', () => {
  beforeEach(async () => {
    localStorage.clear();
    await deleteDb('syncote_db_v1');
  });

  afterEach(() => {
    vi.doUnmock('../utils/appChannel.ts');
  });

  it('takes the client ID and account hint from the stable Google session', async () => {
    localStorage.setItem(
      'syncote_google_session_v1',
      JSON.stringify({ clientId: ' stable-id.apps.googleusercontent.com ', user: { email: 'me@example.com' } }),
    );
    const mod = await loadModule(true);
    await expect(mod.readStableGoogleSetup()).resolves.toEqual({
      clientId: 'stable-id.apps.googleusercontent.com',
      email: 'me@example.com',
    });
    expect(mod.readStableGoogleEmail()).toBe('me@example.com');
  });

  it('falls back to the client ID saved in the stable settings database', async () => {
    await createStableDb('settings-id.apps.googleusercontent.com');
    const mod = await loadModule(true);
    await expect(mod.readStableGoogleSetup()).resolves.toEqual({
      clientId: 'settings-id.apps.googleusercontent.com',
    });
  });

  it('never creates the stable database when it does not exist', async () => {
    const mod = await loadModule(true);
    await expect(mod.readStableGoogleSetup()).resolves.toBeNull();
    const names = (await indexedDB.databases()).map((d) => d.name);
    expect(names).not.toContain('syncote_db_v1');
  });

  it('does nothing in the stable app', async () => {
    localStorage.setItem(
      'syncote_google_session_v1',
      JSON.stringify({ clientId: 'stable-id', user: { email: 'me@example.com' } }),
    );
    const mod = await loadModule(false);
    await expect(mod.readStableGoogleSetup()).resolves.toBeNull();
    expect(mod.readStableGoogleEmail()).toBeUndefined();
  });
});
