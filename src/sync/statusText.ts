import type { AppState } from '../store/useAppStore.ts';

type SyncState = Pick<
  AppState,
  'googleConnected' | 'googleSessionExpired' | 'syncStatus' | 'pendingSyncCount'
>;

/** Sync state in a few words, and the class of the dot that goes with it */
export function describeSyncStatus(s: SyncState): { text: string; tone: string } {
  if (!s.googleConnected) return { text: '연결 안 됨', tone: 'is-warn' };
  if (s.syncStatus === 'syncing') return { text: '동기화 중', tone: '' };
  if (s.syncStatus === 'offline') return { text: '오프라인', tone: 'is-off' };
  if (s.googleSessionExpired) return { text: '다시 연결 필요', tone: 'is-error' };
  if (s.syncStatus === 'error') return { text: '동기화 실패', tone: 'is-error' };
  if (s.pendingSyncCount > 0) return { text: `올릴 변경 ${s.pendingSyncCount}건`, tone: 'is-pending' };
  return { text: '동기화됨', tone: 'is-ok' };
}
