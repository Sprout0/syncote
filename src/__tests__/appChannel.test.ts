import { describe, expect, it } from 'vitest';
import {
  APP_CHANNEL,
  DRIVE_ROOT_FOLDER_NAME,
  IS_BETA,
  LOCAL_DB_NAME,
  channelStorageKey,
} from '../utils/appChannel.ts';

// The same suite runs in the stable build and in the beta build (VITE_APP_CHANNEL=beta)
describe('appChannel', () => {
  it('stable keeps the existing names; beta is fully separated', () => {
    if (!IS_BETA) {
      expect(APP_CHANNEL).toBe('stable');
      expect(LOCAL_DB_NAME).toBe('syncote_db_v1');
      expect(DRIVE_ROOT_FOLDER_NAME).toBe('Syncote');
      expect(channelStorageKey('syncote_google_session_v1')).toBe('syncote_google_session_v1');
    } else {
      expect(APP_CHANNEL).toBe('beta');
      expect(LOCAL_DB_NAME).toBe('syncote_beta_db_v1');
      expect(DRIVE_ROOT_FOLDER_NAME).toBe('Syncote-beta');
      expect(channelStorageKey('syncote_google_session_v1')).toBe(
        'beta:syncote_google_session_v1',
      );
    }
  });
});
