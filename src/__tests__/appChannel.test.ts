import { describe, expect, it } from 'vitest';
import {
  APP_CHANNEL,
  DRIVE_ROOT_FOLDER_NAME,
  IS_BETA,
  LOCAL_DB_NAME,
  channelStorageKey,
} from '../utils/appChannel.ts';

describe('appChannel (stable build defaults)', () => {
  it('keeps the existing database, Drive folder and storage keys for the stable app', () => {
    expect(APP_CHANNEL).toBe('stable');
    expect(IS_BETA).toBe(false);
    expect(LOCAL_DB_NAME).toBe('syncote_db_v1');
    expect(DRIVE_ROOT_FOLDER_NAME).toBe('Syncote');
    expect(channelStorageKey('syncote_google_session_v1')).toBe('syncote_google_session_v1');
  });
});
