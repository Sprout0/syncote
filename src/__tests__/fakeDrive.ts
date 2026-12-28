import { db } from '../db/storage.ts';
import { resetAssetCachesForTests } from '../db/pageAssets.ts';

let lastId = 0;

type DriveClient = typeof import('../sync/driveClient.ts');

/**
 * In-memory Google Drive for tests that sync with the real database code:
 * `vi.mock('../sync/driveClient.ts', async (original) => (await import('./fakeDrive.ts')).fakeDriveClient(await original()))`
 */
export const drive = {
  nodes: new Map<string, { id: string; name: string; parent?: string; json?: string; blob?: Blob }>(),
  uploads: [] as string[],
  failDownloads: false,
  /** Runs before a file is up- or downloaded, e.g. to change something in the middle of a sync */
  onTransfer: null as ((name: string) => unknown) | null,
  reset() {
    this.nodes.clear();
    this.uploads.length = 0;
    this.failDownloads = false;
    this.onTransfer = null;
  },
};

export function fakeDriveClient(actual: DriveClient): DriveClient {
  const find = (name: string, parent?: string) =>
    [...drive.nodes.values()].find((n) => n.name === name && (!parent || n.parent === parent)) ?? null;
  const put = (p: { fileId?: string; name: string; parentId?: string }, body: { json?: string; blob?: Blob }) => {
    const id = p.fileId ?? find(p.name, p.parentId)?.id ?? `drv_${(lastId += 1)}`;
    drive.nodes.set(id, { id, name: p.name, parent: p.parentId, ...body });
    drive.uploads.push(p.name);
    return id;
  };
  const get = (id: string) => {
    const node = drive.nodes.get(id);
    if (!node) throw new actual.DriveApiError('Not Found', 404);
    return node;
  };
  return {
    ...actual,
    findDriveItem: async (_t, p) => {
      const n = find(p.name, p.parentId);
      return n ? { id: n.id, name: n.name, mimeType: '' } : null;
    },
    verifyDriveItemExists: async (_t, id) => drive.nodes.has(id),
    ensureDriveFolder: async (_t, name, parentId) => find(name, parentId)?.id ?? put({ name, parentId }, {}),
    uploadDriveJsonFile: async (_t, p) => {
      const json = JSON.stringify(p.data);
      await drive.onTransfer?.(p.name);
      return put(p, { json });
    },
    uploadDriveBinaryFile: async (_t, p) => put(p, { blob: p.blob }),
    downloadDriveJsonFile: async <T>(_t: string, id: string) => {
      await drive.onTransfer?.(get(id).name);
      return JSON.parse(get(id).json!) as T;
    },
    downloadDriveBlobFile: async (_t, id) => {
      if (drive.failDownloads) throw new actual.DriveApiError('Unavailable', 503);
      return get(id).blob!;
    },
    trashDriveFile: async (_t, id) => {
      drive.nodes.delete(id);
    },
  };
}

export const wipeDevice = async (): Promise<void> => {
  await Promise.all(db.tables.map((t) => t.clear()));
  resetAssetCachesForTests();
};

/** This device's database, to switch between devices: `const a = await saveDevice(); … await a.load()` */
export async function saveDevice(): Promise<{ load: () => Promise<void> }> {
  const tables = await Promise.all(db.tables.map(async (t) => [t, await t.toArray()] as const));
  return {
    load: async () => {
      await wipeDevice();
      for (const [table, rows] of tables) await table.bulkPut(rows as never[]);
    },
  };
}
