import type { CachedMediaItem, DownloadJob } from '../types';
import { getLocalSessionId, getSessionHeaders, resilientFetch, resolveApiUrl } from './api';

const DB_NAME = 'vidtry_local_cache_v1';
const DB_VERSION = 1;
const STORE_MEDIA = 'cached_media';
export const LOCAL_CACHE_TTL_DAYS = 30;
export const LOCAL_CACHE_TTL_MS = LOCAL_CACHE_TTL_DAYS * 24 * 60 * 60 * 1000;

interface StoredMediaRecord extends CachedMediaItem {
  blob: Blob;
  thumbBlob?: Blob;
}

function openCacheDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Stockage local IndexedDB indisponible sur ce navigateur.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_MEDIA)) {
        const store = db.createObjectStore(STORE_MEDIA, { keyPath: 'id' });
        store.createIndex('expiresAt', 'expiresAt', { unique: false });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Impossible d’ouvrir le cache local.'));
  });
}

function toPublicItem(rec: StoredMediaRecord): CachedMediaItem {
  return {
    id: rec.id,
    title: rec.title,
    filename: rec.filename,
    ext: rec.ext,
    mimeType: rec.mimeType,
    size: rec.size,
    durationSeconds: rec.durationSeconds,
    platform: rec.platform,
    sourceUrl: rec.sourceUrl,
    hasThumbnail: Boolean(rec.thumbBlob && rec.thumbBlob.size > 0),
    createdAt: rec.createdAt,
    expiresAt: rec.expiresAt,
  };
}

function inferMimeType(filename: string, headerCt?: string | null): string {
  if (headerCt && !headerCt.includes('application/octet-stream')) {
    return headerCt.split(';')[0].trim();
  }
  const lower = filename.toLowerCase();
  if (lower.endsWith('.mp4') || lower.endsWith('.m4v')) return 'video/mp4';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.mkv')) return 'video/x-matroska';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  return 'video/mp4';
}

function isLikelyHtmlBytes(bytes: Uint8Array): boolean {
  const sampleLen = Math.min(bytes.length, 256);
  let text = '';
  for (let i = 0; i < sampleLen; i++) {
    text += String.fromCharCode(bytes[i]);
  }
  const trimmed = text.trimStart().toLowerCase();
  return trimmed.startsWith('<!doctype html') || trimmed.startsWith('<html');
}

export async function purgeExpiredLocalCache(): Promise<number> {
  const db = await openCacheDb();
  const now = Date.now();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    const store = tx.objectStore(STORE_MEDIA);
    const req = store.openCursor();
    let removed = 0;

    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) return;
      const rec = cursor.value as StoredMediaRecord;
      const exp = new Date(rec.expiresAt).getTime();
      if (!Number.isFinite(exp) || exp <= now) {
        cursor.delete();
        removed++;
      }
      cursor.continue();
    };
    tx.oncomplete = () => {
      db.close();
      resolve(removed);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function listCachedMedia(): Promise<CachedMediaItem[]> {
  await purgeExpiredLocalCache();
  const db = await openCacheDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, 'readonly');
    const store = tx.objectStore(STORE_MEDIA);
    const req = store.getAll();
    req.onsuccess = () => {
      const rows = (req.result || []) as StoredMediaRecord[];
      const items = rows
        .map(toPublicItem)
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      db.close();
      resolve(items);
    };
    req.onerror = () => {
      db.close();
      reject(req.error);
    };
  });
}

export async function getCachedMediaRecord(
  id: string
): Promise<{ item: CachedMediaItem; blob: Blob; thumbBlob?: Blob } | null> {
  const db = await openCacheDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    const store = tx.objectStore(STORE_MEDIA);
    const req = store.get(id);
    req.onsuccess = () => {
      const rec = req.result as StoredMediaRecord | undefined;
      if (!rec) {
        db.close();
        resolve(null);
        return;
      }
      const exp = new Date(rec.expiresAt).getTime();
      if (!Number.isFinite(exp) || exp <= Date.now()) {
        store.delete(id);
        db.close();
        resolve(null);
        return;
      }
      db.close();
      resolve({
        item: toPublicItem(rec),
        blob: rec.blob,
        thumbBlob: rec.thumbBlob,
      });
    };
    req.onerror = () => {
      db.close();
      reject(req.error);
    };
  });
}

export async function putCachedMediaRecord(record: StoredMediaRecord): Promise<CachedMediaItem> {
  if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
    void navigator.storage.persist().catch(() => {});
  }
  const db = await openCacheDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    const store = tx.objectStore(STORE_MEDIA);
    store.put(record);
    tx.oncomplete = () => {
      db.close();
      resolve(toPublicItem(record));
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error || new Error('Espace de cache local insuffisant sur l’appareil.'));
    };
  });
}

export async function deleteCachedMedia(id: string): Promise<void> {
  const db = await openCacheDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    tx.objectStore(STORE_MEDIA).delete(id);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function clearAllCachedMedia(): Promise<void> {
  const db = await openCacheDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    tx.objectStore(STORE_MEDIA).clear();
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

const CHUNK_BYTES = 4 * 1024 * 1024;
const PARALLEL_CHUNKS = 4;

async function fetchSingleRangeChunk(params: {
  fileUrl: string;
  start: number;
  end: number;
}): Promise<Response> {
  const response = await resilientFetch(
    params.fileUrl,
    {
      method: 'GET',
      credentials: 'same-origin',
      headers: {
        ...getSessionHeaders(),
        Range: `bytes=${params.start}-${params.end}`,
      },
    },
    3,
    90000
  );

  if (!response.ok && response.status !== 206) {
    let msg = `Téléchargement impossible (${response.status}).`;
    try {
      const errJson = (await response.json()) as { error?: string };
      if (errJson?.error) msg = errJson.error;
    } catch {
      // ignore non-json
    }
    const err = new Error(msg) as Error & { status?: number };
    err.status = response.status;
    throw err;
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    throw new Error('Réponse HTML reçue au lieu du fichier média.');
  }
  return response;
}

export async function downloadMediaChunks(params: {
  fileUrl: string;
  filename: string;
  knownTotalBytes?: number;
  onProgress?: (percent: number | null) => void;
}): Promise<{ blob: Blob; mimeType: string }> {
  params.onProgress?.(0);

  // First chunk probes Content-Range total size, MIME type, and validates non-HTML payload
  const firstEnd =
    params.knownTotalBytes && params.knownTotalBytes > 0
      ? Math.min(params.knownTotalBytes - 1, CHUNK_BYTES - 1)
      : CHUNK_BYTES - 1;

  const firstRes = await fetchSingleRangeChunk({
    fileUrl: params.fileUrl,
    start: 0,
    end: firstEnd,
  });

  const firstCt = (firstRes.headers.get('content-type') || '').toLowerCase();
  const resolvedMime = inferMimeType(params.filename, firstCt);

  let totalBytes = params.knownTotalBytes || 0;
  const contentRange = firstRes.headers.get('content-range');
  if (contentRange) {
    const match = contentRange.match(/bytes\s+\d+-\d+\/(\d+)/i);
    if (match) {
      totalBytes = Number.parseInt(match[1], 10) || totalBytes;
    }
  } else {
    const headerLen = Number.parseInt(firstRes.headers.get('content-length') || '0', 10) || 0;
    if (headerLen > 0) totalBytes = headerLen;
  }

  const firstArrayBuf = await firstRes.arrayBuffer();
  const firstBuf = new Uint8Array(firstArrayBuf);
  if (firstBuf.byteLength > 0 && isLikelyHtmlBytes(firstBuf)) {
    throw new Error('Contenu HTML détecté à la place du fichier média.');
  }

  let received = firstBuf.byteLength;
  if (totalBytes > 0) {
    params.onProgress?.(Math.min(99, Math.round((received / totalBytes) * 100)));
  }

  // Single-request complete file
  if (firstRes.status === 200 || (totalBytes > 0 && received >= totalBytes) || firstBuf.byteLength === 0) {
    const blob = new Blob([firstArrayBuf], { type: resolvedMime });
    if (blob.size === 0) {
      throw new Error('Le fichier reçu est vide.');
    }
    return { blob, mimeType: resolvedMime };
  }

  // Turbo parallel Range download for remaining bytes
  const ranges: Array<{ index: number; start: number; end: number }> = [];
  let offset = received;
  let idx = 1;
  while (totalBytes > 0 && offset < totalBytes) {
    const end = Math.min(totalBytes - 1, offset + CHUNK_BYTES - 1);
    ranges.push({ index: idx++, start: offset, end });
    offset = end + 1;
  }

  const orderedParts: BlobPart[] = new Array(ranges.length + 1);
  orderedParts[0] = firstArrayBuf;

  let cursor = 0;
  const workerCount = Math.min(PARALLEL_CHUNKS, ranges.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < ranges.length) {
        const current = ranges[cursor++];
        const res = await fetchSingleRangeChunk({
          fileUrl: params.fileUrl,
          start: current.start,
          end: current.end,
        });
        const buf = await res.arrayBuffer();
        orderedParts[current.index] = buf;
        received += buf.byteLength;
        if (totalBytes > 0) {
          params.onProgress?.(Math.min(99, Math.round((received / totalBytes) * 100)));
        }
      }
    })
  );

  const blob = new Blob(orderedParts, { type: resolvedMime });
  if (blob.size === 0) {
    throw new Error('Le fichier reçu est vide.');
  }
  return { blob, mimeType: resolvedMime };
}

export async function fetchAndCacheJobLocally(
  job: DownloadJob,
  onProgress?: (percent: number | null) => void
): Promise<{ item: CachedMediaItem; blob: Blob; storedInCache: boolean }> {
  const existing = await getCachedMediaRecord(job.id).catch(() => null);
  if (existing) {
    onProgress?.(100);
    return { item: existing.item, blob: existing.blob, storedInCache: true };
  }

  const session = getLocalSessionId();
  const fileUrl = `/api/jobs/${encodeURIComponent(job.id)}/file?session=${encodeURIComponent(session)}`;
  const thumbUrl = `/api/jobs/${encodeURIComponent(job.id)}/thumb?session=${encodeURIComponent(session)}`;

  const { blob: mediaBlob, mimeType: resolvedMime } = await downloadMediaChunks({
    fileUrl,
    filename: job.filename,
    knownTotalBytes: job.totalBytes,
    onProgress,
  });

  let thumbBlob: Blob | undefined;
  try {
    const thumbRes = await fetch(resolveApiUrl(thumbUrl), {
      credentials: 'same-origin',
      headers: getSessionHeaders(),
    });
    if (thumbRes.ok) {
      const ct = (thumbRes.headers.get('content-type') || '').toLowerCase();
      if (ct.startsWith('image/')) {
        const b = await thumbRes.blob();
        if (b.size > 0) thumbBlob = b;
      }
    }
  } catch {
    // thumbnail optional
  }

  const createdAtMs = Date.now();
  const expiresAtIso = job.expiresAt || new Date(createdAtMs + LOCAL_CACHE_TTL_MS).toISOString();
  const itemMeta: StoredMediaRecord = {
    id: job.id,
    title: job.title || job.filename,
    filename: job.filename || 'video.mp4',
    ext: job.ext || 'mp4',
    mimeType: resolvedMime,
    size: mediaBlob.size,
    durationSeconds: job.durationSeconds,
    platform: job.platform,
    sourceUrl: job.sourceUrl,
    hasThumbnail: Boolean(thumbBlob),
    createdAt: job.createdAt || new Date(createdAtMs).toISOString(),
    expiresAt: expiresAtIso,
    blob: mediaBlob,
    thumbBlob,
  };

  let savedItem: CachedMediaItem = toPublicItem(itemMeta);
  let storedInCache = false;
  try {
    savedItem = await putCachedMediaRecord(itemMeta);
    storedInCache = true;
  } catch {
    storedInCache = false;
  }

  onProgress?.(100);

  // Only schedule server release if local cache succeeded (server keeps 60s grace for active streaming)
  if (storedInCache) {
    await fetch(resolveApiUrl(`/api/jobs/${encodeURIComponent(job.id)}/release`), {
      method: 'POST',
      credentials: 'same-origin',
      headers: getSessionHeaders(),
    }).catch(() => {});
  }

  return { item: savedItem, blob: mediaBlob, storedInCache };
}

export function getRemainingCacheDays(expiresAt: string): {
  daysLeft: number;
  label: string;
  expiringSoon: boolean;
} {
  const diffMs = new Date(expiresAt).getTime() - Date.now();
  if (!Number.isFinite(diffMs) || diffMs <= 0) {
    return { daysLeft: 0, label: 'Expiré', expiringSoon: true };
  }
  const days = Math.ceil(diffMs / (24 * 60 * 60 * 1000));
  if (days <= 1) {
    const hours = Math.max(1, Math.ceil(diffMs / (60 * 60 * 1000)));
    return { daysLeft: 1, label: `${hours} h restantes`, expiringSoon: true };
  }
  return {
    daysLeft: days,
    label: `Expire dans ${days} j`,
    expiringSoon: days <= 3,
  };
}
