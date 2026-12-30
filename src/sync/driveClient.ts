import { fetchWithTimeout } from './fetchWithTimeout.ts';

const DRIVE_FILES_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export class DriveApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'DriveApiError';
    this.status = status;
  }
}

export interface DriveFileEntry {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  size?: string;
  trashed?: boolean;
}

function escapeDriveQueryValue(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function throwDriveError(res: Response, fallbackMsg: string): Promise<never> {
  let detail = '';
  try {
    const text = await res.text();
    if (text) {
      try {
        const parsed = JSON.parse(text) as { error?: { message?: string } };
        detail = parsed.error?.message || text.slice(0, 180);
      } catch {
        detail = text.slice(0, 180);
      }
    }
  } catch {
    // Ignore body parse error
  }
  throw new DriveApiError(
    detail ? `${fallbackMsg}: ${detail}` : `${fallbackMsg} (HTTP ${res.status})`,
    res.status,
  );
}

export async function findDriveItem(
  accessToken: string,
  params: { name: string; parentId?: string; mimeType?: string },
): Promise<DriveFileEntry | null> {
  const clauses = [
    `name = '${escapeDriveQueryValue(params.name)}'`,
    'trashed = false',
  ];
  if (params.parentId) {
    clauses.push(`'${escapeDriveQueryValue(params.parentId)}' in parents`);
  }
  if (params.mimeType) {
    clauses.push(`mimeType = '${escapeDriveQueryValue(params.mimeType)}'`);
  }

  const qs = new URLSearchParams({
    q: clauses.join(' and '),
    fields: 'files(id,name,mimeType,modifiedTime,size,trashed)',
    pageSize: '10',
    spaces: 'drive',
  });

  const res = await fetchWithTimeout(`${DRIVE_FILES_API}?${qs.toString()}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (!res.ok) {
    await throwDriveError(res, 'Drive 파일 검색 실패');
  }
  const json = (await res.json()) as { files?: DriveFileEntry[] };
  const list = Array.isArray(json.files) ? json.files : [];
  return list[0] ?? null;
}

export async function verifyDriveItemExists(
  accessToken: string,
  fileId: string,
): Promise<boolean> {
  const res = await fetchWithTimeout(
    `${DRIVE_FILES_API}/${encodeURIComponent(fileId)}?fields=id,trashed`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  );
  if (res.status === 404) return false;
  if (!res.ok) {
    await throwDriveError(res, 'Drive 항목 상태 확인 실패');
  }
  const json = (await res.json()) as { id?: string; trashed?: boolean };
  return Boolean(json.id && !json.trashed);
}

export async function ensureDriveFolder(
  accessToken: string,
  name: string,
  parentId?: string,
): Promise<string> {
  const existing = await findDriveItem(accessToken, {
    name,
    parentId,
    mimeType: FOLDER_MIME,
  });
  if (existing) return existing.id;

  const body: Record<string, unknown> = {
    name,
    mimeType: FOLDER_MIME,
  };
  if (parentId) {
    body.parents = [parentId];
  }

  const res = await fetchWithTimeout(`${DRIVE_FILES_API}?fields=id`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    await throwDriveError(res, `Drive 폴더 생성 실패 (${name})`);
  }
  const created = (await res.json()) as { id: string };
  return created.id;
}

export async function uploadDriveJsonFile(
  accessToken: string,
  params: { fileId?: string; name: string; parentId: string; data: unknown },
): Promise<string> {
  const payload = JSON.stringify(params.data);
  if (params.fileId) {
    const res = await fetchWithTimeout(
      `${DRIVE_UPLOAD_API}/${encodeURIComponent(params.fileId)}?uploadType=media&fields=id`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: payload,
      },
    );
    if (!res.ok) {
      await throwDriveError(res, `Drive JSON 업데이트 실패 (${params.name})`);
    }
    const updated = (await res.json()) as { id: string };
    return updated.id;
  }

  const boundary = `syncote_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const metadata = JSON.stringify({
    name: params.name,
    parents: [params.parentId],
    mimeType: 'application/json',
  });
  const multipartBody = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    metadata,
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    payload,
    `--${boundary}--`,
  ].join('\r\n');

  const res = await fetchWithTimeout(`${DRIVE_UPLOAD_API}?uploadType=multipart&fields=id`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body: multipartBody,
  });
  if (!res.ok) {
    await throwDriveError(res, `Drive JSON 업로드 실패 (${params.name})`);
  }
  const created = (await res.json()) as { id: string };
  return created.id;
}

export async function uploadDriveBinaryFile(
  accessToken: string,
  params: {
    fileId?: string;
    name: string;
    parentId: string;
    blob: Blob;
    mimeType: string;
  },
): Promise<string> {
  if (params.fileId) {
    const res = await fetchWithTimeout(
      `${DRIVE_UPLOAD_API}/${encodeURIComponent(params.fileId)}?uploadType=media&fields=id`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': params.mimeType,
        },
        body: params.blob,
      },
    );
    if (!res.ok) {
      await throwDriveError(res, `Drive 바이너리 업데이트 실패 (${params.name})`);
    }
    const updated = (await res.json()) as { id: string };
    return updated.id;
  }

  const boundary = `syncote_bin_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const metadata = JSON.stringify({
    name: params.name,
    parents: [params.parentId],
    mimeType: params.mimeType,
  });
  const prePart =
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    `${metadata}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${params.mimeType}\r\n\r\n`;
  const postPart = `\r\n--${boundary}--`;
  const multipartBlob = new Blob([prePart, params.blob, postPart], {
    type: `multipart/related; boundary=${boundary}`,
  });

  const res = await fetchWithTimeout(`${DRIVE_UPLOAD_API}?uploadType=multipart&fields=id`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body: multipartBlob,
  });
  if (!res.ok) {
    await throwDriveError(res, `Drive 바이너리 업로드 실패 (${params.name})`);
  }
  const created = (await res.json()) as { id: string };
  return created.id;
}

export async function downloadDriveJsonFile<T>(
  accessToken: string,
  fileId: string,
): Promise<T> {
  const res = await fetchWithTimeout(
    `${DRIVE_FILES_API}/${encodeURIComponent(fileId)}?alt=media`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  );
  if (!res.ok) {
    await throwDriveError(res, 'Drive JSON 다운로드 실패');
  }
  return res.json() as Promise<T>;
}

export async function downloadDriveBlobFile(
  accessToken: string,
  fileId: string,
): Promise<Blob> {
  const res = await fetchWithTimeout(
    `${DRIVE_FILES_API}/${encodeURIComponent(fileId)}?alt=media`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  );
  if (!res.ok) {
    await throwDriveError(res, 'Drive 파일 다운로드 실패');
  }
  return res.blob();
}

export async function trashDriveFile(accessToken: string, fileId: string): Promise<void> {
  const res = await fetchWithTimeout(`${DRIVE_FILES_API}/${encodeURIComponent(fileId)}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: JSON.stringify({ trashed: true }),
  });
  if (res.status === 404) return;
  if (!res.ok) {
    await throwDriveError(res, 'Drive 항목 휴지통 이동 실패');
  }
}
