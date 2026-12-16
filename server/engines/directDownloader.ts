import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { safeFetch, validateExternalUrl } from '../security.ts';

const execFileAsync = promisify(execFile);

const REJECTED_MIME_PREFIXES = [
  'text/html',
  'text/plain',
  'text/css',
  'text/javascript',
  'application/json',
  'application/javascript',
  'application/xml',
  'text/xml',
  'image/',
];

function looksLikeTextOrCookieHeader(chunk: Buffer): boolean {
  const sample = chunk.subarray(0, 256).toString('utf8').trimStart().toLowerCase();
  return (
    sample.startsWith('<!doctype') ||
    sample.startsWith('<html') ||
    sample.startsWith('<?xml') ||
    sample.startsWith('# netscape http cookie') ||
    sample.startsWith('# http cookie file') ||
    (sample.startsWith('{') && sample.includes('":'))
  );
}

async function downloadWithCurlFallback(params: {
  sourceUrl: string;
  outputPath: string;
  headers: Record<string, string>;
}): Promise<void> {
  const validated = await validateExternalUrl(params.sourceUrl);
  const args = ['-L', '-f', '-sS', '--max-time', '120', '-o', params.outputPath];

  for (const [k, v] of Object.entries(params.headers)) {
    if (v) {
      args.push('-H', `${k}: ${v}`);
    }
  }
  args.push(validated.toString());

  await execFileAsync('/usr/bin/curl', args, { timeout: 125000 });
  const handle = await fs.open(params.outputPath, 'r');
  try {
    const buf = Buffer.alloc(256);
    const { bytesRead } = await handle.read(buf, 0, 256, 0);
    if (looksLikeTextOrCookieHeader(buf.subarray(0, bytesRead))) {
      throw new Error('Contenu HTML, JSON ou cookie reçu via curl.');
    }
  } finally {
    await handle.close();
  }
}

export async function downloadDirectStream(params: {
  sourceUrl: string;
  outputPath: string;
  headers?: Record<string, string>;
  onProgress: (info: { progress: number; bytesDownloaded: number; totalBytes?: number; speedText?: string }) => void;
}): Promise<string> {
  const reqHeaders: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
    Accept: '*/*',
    ...(params.headers ?? {}),
  };

  try {
    const { response } = await safeFetch(params.sourceUrl, { headers: reqHeaders }, 5, 120000);
    if (!response.ok || !response.body) {
      throw new Error(`Échec du téléchargement HTTP (${response.status})`);
    }

    const ct = (response.headers.get('content-type') || '').toLowerCase();
    if (REJECTED_MIME_PREFIXES.some((prefix) => ct.startsWith(prefix))) {
      throw new Error(`Flux rejeté : contenu non média (${ct.split(';')[0]}).`);
    }

    const contentLengthHeader = response.headers.get('content-length');
    const totalBytes = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : undefined;
    if (totalBytes !== undefined && totalBytes > 0 && totalBytes < 4096) {
      throw new Error(`Fichier média trop petit ou vide (${totalBytes} octets).`);
    }

    let bytesDownloaded = 0;
    let firstChunkChecked = false;
    const startedAt = Date.now();
    let lastEmit = 0;

    const nodeStream = Readable.fromWeb(
      response.body as unknown as import('node:stream/web').ReadableStream
    );

    const guardTransform = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        if (!firstChunkChecked && chunk.length > 0) {
          firstChunkChecked = true;
          if (looksLikeTextOrCookieHeader(chunk)) {
            callback(new Error('Contenu HTML, JSON ou cookie détecté à la place du média.'));
            return;
          }
        }
        bytesDownloaded += chunk.length;
        const now = Date.now();
        if (now - lastEmit > 250) {
          lastEmit = now;
          const elapsedSec = Math.max(0.1, (now - startedAt) / 1000);
          const bytesPerSec = bytesDownloaded / elapsedSec;
          const speedMb = (bytesPerSec / (1024 * 1024)).toFixed(2);
          const progress =
            totalBytes && totalBytes > 0
              ? Math.min(99, Math.round((bytesDownloaded / totalBytes) * 100))
              : Math.min(90, Math.round((bytesDownloaded / (1024 * 1024)) * 5));

          params.onProgress({
            progress,
            bytesDownloaded,
            totalBytes,
            speedText: `${speedMb} Mo/s`,
          });
        }
        callback(null, chunk);
      },
    });

    await pipeline(nodeStream, guardTransform, createWriteStream(params.outputPath));

    if (bytesDownloaded < 4096) {
      throw new Error(`Fichier reçu incomplet (${bytesDownloaded} octets).`);
    }

    return params.outputPath;
  } catch (fetchErr) {
    await fs.unlink(params.outputPath).catch(() => {});

    // Automatic curl fallback if Node fetch encountered HTTP/TLS rejection (403/470/etc.)
    try {
      await downloadWithCurlFallback({
        sourceUrl: params.sourceUrl,
        outputPath: params.outputPath,
        headers: reqHeaders,
      });
      const stat = await fs.stat(params.outputPath);
      if (stat.size >= 4096) {
        params.onProgress({ progress: 98, bytesDownloaded: stat.size, totalBytes: stat.size });
        return params.outputPath;
      }
      await fs.unlink(params.outputPath).catch(() => {});
    } catch {
      await fs.unlink(params.outputPath).catch(() => {});
    }

    throw fetchErr;
  }
}
