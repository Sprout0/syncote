import type { GoogleUserProfile } from '../types/schema.ts';
import { channelStorageKey } from '../utils/appChannel.ts';
import { fetchWithTimeout } from './fetchWithTimeout.ts';

/** Google could not be asked at all; says nothing about whether the sign-in is still good */
export class GoogleUnreachableError extends Error {}

const SILENT_TOKEN_TIMEOUT_MS = 45_000;

export const GOOGLE_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/calendar.events',
  'email',
  'profile',
].join(' ');

export const SESSION_STORAGE_KEY = channelStorageKey('syncote_google_session_v1');
const GSI_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';

export interface GoogleSession {
  accessToken: string;
  expiresAt: number;
  user: GoogleUserProfile;
  clientId: string;
  scope?: string;
}

interface GisTokenResponse {
  access_token?: string;
  expires_in?: number | string;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string; hint?: string }) => void;
}

interface GisGlobal {
  accounts?: {
    oauth2?: {
      initTokenClient: (config: {
        client_id: string;
        scope: string;
        hint?: string;
        callback: (resp: GisTokenResponse) => void;
        error_callback?: (err: { type?: string; message?: string }) => void;
      }) => GisTokenClient;
      revoke?: (token: string, done?: () => void) => void;
    };
  };
}

let gsiLoadPromise: Promise<void> | null = null;

export function getBuildGoogleClientId(): string {
  const raw = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_GOOGLE_CLIENT_ID;
  return typeof raw === 'string' ? raw.trim() : '';
}

export function getConfiguredClientId(settingsClientId: string): string {
  const manual = settingsClientId.trim();
  if (manual) return manual;
  return getBuildGoogleClientId();
}

export function loadStoredGoogleSession(): GoogleSession | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GoogleSession>;
    if (
      typeof parsed.accessToken !== 'string' ||
      !parsed.accessToken ||
      typeof parsed.expiresAt !== 'number' ||
      !parsed.user ||
      typeof parsed.user.email !== 'string'
    ) {
      return null;
    }
    return {
      accessToken: parsed.accessToken,
      expiresAt: parsed.expiresAt,
      user: parsed.user,
      clientId: typeof parsed.clientId === 'string' ? parsed.clientId : '',
      scope: parsed.scope,
    };
  } catch {
    return null;
  }
}

export function saveGoogleSession(session: GoogleSession): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage quota / private mode restrictions
  }
}

export function clearGoogleSession(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function isSessionValid(
  session: Pick<GoogleSession, 'accessToken' | 'expiresAt'> | null | undefined,
  bufferMs = 120_000,
): boolean {
  if (!session || !session.accessToken) return false;
  return session.expiresAt - bufferMs > Date.now();
}

export async function ensureGsiLoaded(timeoutMs = 10_000): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    throw new Error('브라우저 환경에서만 Google 로그인을 사용할 수 있습니다.');
  }
  const win = window as unknown as { google?: GisGlobal };
  if (win.google?.accounts?.oauth2) {
    return;
  }
  if (gsiLoadPromise) {
    return gsiLoadPromise;
  }

  gsiLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${GSI_SCRIPT_SRC}"]`,
    );
    const timer = setTimeout(() => {
      gsiLoadPromise = null;
      reject(new GoogleUnreachableError('Google 로그인 스크립트 로드가 시간 초과되었습니다.'));
    }, timeoutMs);

    const onReady = () => {
      clearTimeout(timer);
      if ((window as unknown as { google?: GisGlobal }).google?.accounts?.oauth2) {
        resolve();
      } else {
        gsiLoadPromise = null;
        reject(new Error('Google Identity Services 초기화에 실패했습니다.'));
      }
    };

    const onErr = () => {
      clearTimeout(timer);
      gsiLoadPromise = null;
      reject(new GoogleUnreachableError('오프라인 상태이거나 Google 로그인 스크립트를 불러올 수 없습니다.'));
    };

    if (existing) {
      existing.addEventListener('load', onReady, { once: true });
      existing.addEventListener('error', onErr, { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = GSI_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = onReady;
    script.onerror = onErr;
    document.head.appendChild(script);
  });

  return gsiLoadPromise;
}

export async function requestGoogleAccessToken(
  clientId: string,
  opts?: { prompt?: '' | 'consent' | 'select_account'; loginHint?: string },
): Promise<{ accessToken: string; expiresAt: number; scope?: string }> {
  const trimmedId = clientId.trim();
  if (!trimmedId) {
    throw new Error('Google OAuth 클라이언트 ID를 먼저 입력해 주세요.');
  }

  await ensureGsiLoaded();
  const win = window as unknown as { google?: GisGlobal };
  const oauth2 = win.google?.accounts?.oauth2;
  if (!oauth2) {
    throw new Error('Google OAuth2 클라이언트를 사용할 수 없습니다.');
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    // Without a window to sign in, nobody can end the wait
    if (!opts?.prompt) {
      setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new GoogleUnreachableError('Google이 응답하지 않습니다.'));
      }, SILENT_TOKEN_TIMEOUT_MS);
    }
    const client = oauth2.initTokenClient({
      client_id: trimmedId,
      scope: GOOGLE_OAUTH_SCOPES,
      hint: opts?.loginHint,
      callback: (resp) => {
        if (settled) return;
        settled = true;
        if (resp.error || !resp.access_token) {
          reject(
            new Error(resp.error_description || resp.error || 'Google 인증에 실패했습니다.'),
          );
          return;
        }
        const expiresInSec = Number(resp.expires_in) || 3500;
        resolve({
          accessToken: resp.access_token,
          expiresAt: Date.now() + expiresInSec * 1000,
          scope: resp.scope,
        });
      },
      error_callback: (err) => {
        if (settled) return;
        settled = true;
        const msg =
          err.type === 'popup_closed'
            ? 'Google 로그인 창이 닫혔습니다.'
            : err.type === 'popup_failed_to_open'
              ? '팝업이 차단되었습니다. 브라우저 팝업 차단을 해제해 주세요.'
              : err.message || 'Google 인증 요청에 실패했습니다.';
        reject(new Error(msg));
      },
    });

    client.requestAccessToken({
      prompt: opts?.prompt ?? '',
      hint: opts?.loginHint,
    });
  });
}

export async function fetchGoogleUserProfile(accessToken: string): Promise<GoogleUserProfile> {
  const res = await fetchWithTimeout('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!res.ok) {
    throw new Error(`Google 프로필 조회 실패 (HTTP ${res.status})`);
  }
  const data = (await res.json()) as {
    email?: string;
    name?: string;
    picture?: string;
  };
  return {
    email: data.email || 'google-user',
    name: data.name,
    picture: data.picture,
  };
}

export async function revokeGoogleToken(accessToken: string): Promise<void> {
  if (!accessToken) return;
  if (typeof window !== 'undefined') {
    const win = window as unknown as { google?: GisGlobal };
    const revoke = win.google?.accounts?.oauth2?.revoke;
    if (revoke) {
      await new Promise<void>((resolve) => {
        try {
          revoke(accessToken, () => resolve());
        } catch {
          resolve();
        }
      });
      return;
    }
  }
  await fetchWithTimeout('https://oauth2.googleapis.com/revoke', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: `token=${encodeURIComponent(accessToken)}`,
  }).catch(() => undefined);
}
