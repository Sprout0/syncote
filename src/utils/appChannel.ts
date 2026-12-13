/**
 * Release channel. The beta build (deployed at /syncote/beta/) is fully isolated from the
 * stable app on the same origin: its own IndexedDB database, its own localStorage keys and its
 * own Google Drive folder, so testing a work branch never touches real notes.
 */
export type AppChannel = 'stable' | 'beta';

function readChannel(): AppChannel {
  const raw = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_APP_CHANNEL;
  return raw === 'beta' ? 'beta' : 'stable';
}

export const APP_CHANNEL: AppChannel = readChannel();
export const IS_BETA = APP_CHANNEL === 'beta';

/** IndexedDB database name */
export const LOCAL_DB_NAME = IS_BETA ? 'syncote_beta_db_v1' : 'syncote_db_v1';

/** Top-level Google Drive folder used for sync */
export const DRIVE_ROOT_FOLDER_NAME = IS_BETA ? 'Syncote-beta' : 'Syncote';

/** localStorage key namespaced per channel */
export function channelStorageKey(key: string): string {
  return IS_BETA ? `beta:${key}` : key;
}
