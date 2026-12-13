/**
 * Beta channel convenience: reuse the Google OAuth client ID (and account hint) that the stable
 * app on the same device already has, so the beta only needs a single "connect" tap.
 * Strictly read-only towards the stable app: nothing of it is written, created or upgraded.
 */
import { IS_BETA } from '../utils/appChannel.ts';

const STABLE_SESSION_KEY = 'syncote_google_session_v1';
const STABLE_DB_NAME = 'syncote_db_v1';
const STABLE_SETTINGS_KEY = 'app_settings_v1';

export interface StableGoogleSetup {
  clientId: string;
  email?: string;
}

function readStableSession(): StableGoogleSetup | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STABLE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { clientId?: unknown; user?: { email?: unknown } };
    const clientId = typeof parsed.clientId === 'string' ? parsed.clientId.trim() : '';
    if (!clientId) return null;
    const email = typeof parsed.user?.email === 'string' ? parsed.user.email : undefined;
    return { clientId, email };
  } catch {
    return null;
  }
}

/** Account e-mail of the stable app's Google session, used as the sign-in hint */
export function readStableGoogleEmail(): string | undefined {
  return IS_BETA ? readStableSession()?.email : undefined;
}

/** Reads the client ID saved in the stable app's settings without ever creating its database */
function readStableSettingsClientId(): Promise<string | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(STABLE_DB_NAME);
    } catch {
      resolve(null);
      return;
    }
    // Database does not exist: cancel instead of creating an empty one
    req.onupgradeneeded = () => {
      req.transaction?.abort();
    };
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
    req.onsuccess = () => {
      const database = req.result;
      const done = (value: string | null) => {
        database.close();
        resolve(value);
      };
      try {
        if (!database.objectStoreNames.contains('settings')) {
          done(null);
          return;
        }
        const get = database
          .transaction('settings', 'readonly')
          .objectStore('settings')
          .get(STABLE_SETTINGS_KEY);
        get.onsuccess = () => {
          const value = (get.result as { value?: { googleClientId?: unknown } } | undefined)
            ?.value;
          const id = typeof value?.googleClientId === 'string' ? value.googleClientId.trim() : '';
          done(id || null);
        };
        get.onerror = () => done(null);
      } catch {
        done(null);
      }
    };
  });
}

export async function readStableGoogleSetup(): Promise<StableGoogleSetup | null> {
  if (!IS_BETA) return null;
  const fromSession = readStableSession();
  if (fromSession) return fromSession;
  const clientId = await readStableSettingsClientId();
  return clientId ? { clientId } : null;
}
