/**
 * Persistent storage helpers (local-first data protection).
 *
 * Without `navigator.storage.persist()`, browsers treat IndexedDB as "best-effort" storage
 * and may evict it under storage pressure — and Safari/iPadOS can clear the data of sites
 * that have not been used for a while. Persisted storage is only cleared by the user.
 */

export type PersistResult = 'granted' | 'denied' | 'unsupported';

export interface StorageStatus {
  /** null when the browser cannot report it */
  persisted: boolean | null;
  usageBytes: number | null;
  quotaBytes: number | null;
}

type StorageManagerLike = {
  persist?: () => Promise<boolean>;
  persisted?: () => Promise<boolean>;
  estimate?: () => Promise<{ usage?: number; quota?: number }>;
};

function getStorageManager(): StorageManagerLike | null {
  if (typeof navigator === 'undefined') return null;
  const sm = (navigator as Navigator & { storage?: StorageManagerLike }).storage;
  return sm ?? null;
}

export async function isStoragePersisted(): Promise<boolean | null> {
  const sm = getStorageManager();
  if (!sm?.persisted) return null;
  try {
    return await sm.persisted();
  } catch {
    return null;
  }
}

/** Ask the browser to keep this origin's data. Never throws. */
export async function requestPersistentStorage(): Promise<PersistResult> {
  const sm = getStorageManager();
  if (!sm?.persist) return 'unsupported';
  try {
    if (sm.persisted && (await sm.persisted())) return 'granted';
    return (await sm.persist()) ? 'granted' : 'denied';
  } catch {
    return 'denied';
  }
}

export async function getStorageStatus(): Promise<StorageStatus> {
  const sm = getStorageManager();
  const persisted = await isStoragePersisted();
  let usageBytes: number | null = null;
  let quotaBytes: number | null = null;
  if (sm?.estimate) {
    try {
      const est = await sm.estimate();
      usageBytes = typeof est.usage === 'number' ? est.usage : null;
      quotaBytes = typeof est.quota === 'number' ? est.quota : null;
    } catch {
      // Ignore: some browsers reject estimate() in private mode
    }
  }
  return { persisted, usageBytes, quotaBytes };
}

/**
 * Request persistence at startup. Chrome grants it from engagement heuristics (e.g. installed
 * PWA, bookmarked site) which may only become true after the user interacts, so when the first
 * attempt is denied we retry once on the first pointer/key interaction.
 * Returns a cleanup function that removes the retry listeners.
 */
export function ensurePersistentStorage(
  onResult?: (result: PersistResult) => void,
): () => void {
  let disposed = false;
  let retried = false;

  const removeListeners = () => {
    window.removeEventListener('pointerdown', retry, true);
    window.removeEventListener('keydown', retry, true);
  };

  function retry() {
    if (retried || disposed) return;
    retried = true;
    removeListeners();
    void requestPersistentStorage().then((r) => {
      if (!disposed) onResult?.(r);
    });
  }

  void requestPersistentStorage().then((first) => {
    if (disposed) return;
    onResult?.(first);
    if (first === 'denied' && typeof window !== 'undefined') {
      window.addEventListener('pointerdown', retry, true);
      window.addEventListener('keydown', retry, true);
    }
  });

  return () => {
    disposed = true;
    if (typeof window !== 'undefined') removeListeners();
  };
}
