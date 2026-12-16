import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ExtractedFormat } from '../types.ts';
import { validateExternalUrl } from '../security.ts';

const execFileAsync = promisify(execFile);

const LOCAL_BIN_CANDIDATES = [
  path.resolve('node_modules/youtube-dl-exec/bin/yt-dlp'),
  '/usr/local/bin/yt-dlp',
  '/usr/bin/yt-dlp',
  '/tmp/vidtry-bin/yt-dlp',
];

let cachedYtDlpPath: string | null = null;

export async function ensureYtDlpBinary(): Promise<string | null> {
  if (cachedYtDlpPath) {
    try {
      await fs.access(cachedYtDlpPath, fs.constants.X_OK);
      return cachedYtDlpPath;
    } catch {
      cachedYtDlpPath = null;
    }
  }

  for (const candidate of LOCAL_BIN_CANDIDATES) {
    try {
      await fs.access(candidate, fs.constants.X_OK);
      cachedYtDlpPath = candidate;
      return candidate;
    } catch {
      // continue checking next candidate
    }
  }

  // Fallback: download official yt-dlp Linux binary into /tmp/vidtry-bin/yt-dlp
  try {
    const binDir = '/tmp/vidtry-bin';
    const targetPath = path.join(binDir, 'yt-dlp');
    await fs.mkdir(binDir, { recursive: true });
    const res = await fetch('https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp', {
      redirect: 'follow',
    });
    if (!res.ok) return null;
    const buffer = Buffer.from(await res.arrayBuffer());
    await fs.writeFile(targetPath, buffer);
    await fs.chmod(targetPath, 0o755);
    cachedYtDlpPath = targetPath;
    return targetPath;
  } catch {
    return null;
  }
}

export async function getYtDlpVersion(): Promise<{ available: boolean; version?: string }> {
  const bin = await ensureYtDlpBinary();
  if (!bin) return { available: false };
  try {
    const { stdout } = await execFileAsync(bin, ['--version'], { timeout: 5000 });
    return { available: true, version: stdout.trim() };
  } catch {
    return { available: false };
  }
}

export interface YtDlpProbeResult {
  title: string;
  canonicalUrl: string;
  uploader?: string;
  platform?: string;
  durationSeconds?: number;
  thumbnailUrl?: string;
  description?: string;
  formats: ExtractedFormat[];
}

interface RawYtDlpFormat {
  format_id?: string;
  ext?: string;
  url?: string;
  width?: number;
  height?: number;
  fps?: number;
  vcodec?: string;
  acodec?: string;
  filesize?: number;
  filesize_approx?: number;
  tbr?: number;
  protocol?: string;
  format_note?: string;
  http_headers?: Record<string, string>;
}

interface RawYtDlpJson {
  title?: string;
  webpage_url?: string;
  uploader?: string;
  channel?: string;
  extractor_key?: string;
  extractor?: string;
  duration?: number;
  thumbnail?: string;
  description?: string;
  formats?: RawYtDlpFormat[];
  entries?: RawYtDlpJson[];
  url?: string;
}

export async function probeWithYtDlp(
  rawUrl: string,
  options?: { userAgent?: string; referer?: string }
): Promise<YtDlpProbeResult> {
  const validated = await validateExternalUrl(rawUrl);
  const bin = await ensureYtDlpBinary();
  if (!bin) {
    throw new Error('Binaire yt-dlp introuvable sur le serveur.');
  }

  const defaultUa =
    options?.userAgent ||
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

  const args = [
    '--dump-single-json',
    '--no-warnings',
    '--no-playlist',
    '--no-check-certificates',
    '--geo-bypass',
    '--js-runtimes',
    'node:/usr/local/bin/node',
    '--socket-timeout',
    '15',
    '--user-agent',
    defaultUa,
  ];

  if (options?.referer) {
    args.push('--referer', options.referer);
  }
  args.push(validated.toString());

  const { stdout } = await execFileAsync(bin, args, {
    maxBuffer: 20 * 1024 * 1024,
    timeout: 45000,
  });

  const parsed: RawYtDlpJson = JSON.parse(stdout);
  const entry = parsed.entries?.[0] ?? parsed;
  const rawFormats = entry.formats ?? [];

  const formats: ExtractedFormat[] = [];
  const seenKeys = new Set<string>();

  // Synthesize best muxed MP4 option at top when video+audio formats exist
  const hasMuxable = rawFormats.some((f) => f.vcodec && f.vcodec !== 'none');
  if (hasMuxable) {
    formats.push({
      id: 'ytdlp-best-mp4',
      label: 'Meilleure qualité MP4 (Vidéo + Audio fusionnés)',
      ext: 'mp4',
      resolution: 'Max disponible',
      vcodec: 'h264/av1',
      acodec: 'aac',
      hasVideo: true,
      hasAudio: true,
      downloadUrl: validated.toString(),
      method: 'yt-dlp',
      formatId: 'bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[height<=1080][ext=mp4]/bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b',
    });
    formats.push({
      id: 'ytdlp-best-audio',
      label: 'Audio seul MP3 / M4A (Haute qualité)',
      ext: 'mp3',
      resolution: 'Audio',
      acodec: 'mp3',
      hasVideo: false,
      hasAudio: true,
      downloadUrl: validated.toString(),
      method: 'yt-dlp',
      formatId: 'ba/b',
    });
  }

  // Sort formats descending by height and bitrate
  const sorted = [...rawFormats].sort((a, b) => {
    const hDiff = (b.height ?? 0) - (a.height ?? 0);
    if (hDiff !== 0) return hDiff;
    return (b.tbr ?? 0) - (a.tbr ?? 0);
  });

  for (const f of sorted) {
    if (!f.url || !f.format_id) continue;
    const hasVideo = Boolean(f.vcodec && f.vcodec !== 'none');
    const hasAudio = Boolean(f.acodec && f.acodec !== 'none');
    if (!hasVideo && !hasAudio) continue;

    const ext = (f.ext || 'mp4').toLowerCase();
    if (ext === 'mhtml') continue;

    const resLabel = hasVideo
      ? f.height
        ? `${f.height}p${f.fps && f.fps > 30 ? Math.round(f.fps) : ''}`
        : f.format_note || 'Vidéo'
      : 'Audio';

    const dedupeKey = `${resLabel}-${ext}-${hasVideo}-${hasAudio}-${f.vcodec ?? ''}`;
    if (seenKeys.has(dedupeKey) && formats.length > 10) continue;
    seenKeys.add(dedupeKey);

    const needsAudioMerge = hasVideo && !hasAudio;
    const formatSelector = needsAudioMerge ? `${f.format_id}+ba/b` : f.format_id;

    formats.push({
      id: `ytdlp-${f.format_id}`,
      label: `${resLabel} · ${ext.toUpperCase()}${needsAudioMerge ? ' (+ audio fusionné)' : !hasVideo ? ' (Audio)' : ''}`,
      ext: needsAudioMerge ? 'mp4' : ext,
      resolution: resLabel,
      width: f.width,
      height: f.height,
      fps: f.fps ? Math.round(f.fps) : undefined,
      vcodec: hasVideo ? f.vcodec : undefined,
      acodec: hasAudio ? f.acodec : needsAudioMerge ? 'aac' : undefined,
      filesizeBytes: f.filesize ?? f.filesize_approx,
      bitrateKbps: f.tbr ? Math.round(f.tbr) : undefined,
      hasVideo,
      hasAudio: hasAudio || needsAudioMerge,
      isManifest: f.protocol?.includes('m3u8') || f.protocol?.includes('dash'),
      protocol: f.protocol,
      downloadUrl: f.url,
      method: 'yt-dlp',
      formatId: formatSelector,
      headers: f.http_headers,
    });

    if (formats.length >= 24) break;
  }

  return {
    title: entry.title || 'Vidéo extraite',
    canonicalUrl: entry.webpage_url || validated.toString(),
    uploader: entry.uploader || entry.channel,
    platform: entry.extractor_key || entry.extractor || validated.hostname,
    durationSeconds: entry.duration ? Math.round(entry.duration) : undefined,
    thumbnailUrl: entry.thumbnail,
    description: entry.description?.slice(0, 400),
    formats,
  };
}

export async function downloadWithYtDlp(params: {
  sourceUrl: string;
  formatId?: string;
  ext: string;
  outputTemplate: string;
  referer?: string;
  userAgent?: string;
  onProgress: (info: { progress: number; speedText?: string; etaText?: string; log?: string }) => void;
}): Promise<string> {
  const validated = await validateExternalUrl(params.sourceUrl);
  const bin = await ensureYtDlpBinary();
  if (!bin) {
    throw new Error('Binaire yt-dlp introuvable.');
  }

  const isAudioOnly = params.ext === 'mp3' || params.ext === 'm4a';
  const defaultUa =
    params.userAgent ||
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
  const args = [
    '--newline',
    '--no-warnings',
    '--no-playlist',
    '--no-check-certificates',
    '--geo-bypass',
    '--concurrent-fragments',
    '8',
    '--buffer-size',
    '64K',
    '--js-runtimes',
    'node:/usr/local/bin/node',
    '--ffmpeg-location',
    '/usr/bin/ffmpeg',
    '--user-agent',
    defaultUa,
    '-o',
    params.outputTemplate,
  ];

  if (params.referer) {
    args.push('--referer', params.referer);
  }

  if (isAudioOnly) {
    args.push('-x', '--audio-format', params.ext === 'm4a' ? 'm4a' : 'mp3', '--audio-quality', '0');
  } else {
    if (params.formatId) {
      args.push('-f', params.formatId);
    }
    args.push('--merge-output-format', params.ext === 'webm' ? 'webm' : 'mp4');
  }

  args.push(validated.toString());

  await new Promise<void>((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderrBuf = '';

    const parseLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;

      const pctMatch = trimmed.match(/\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+[^a]*(?:at\s+(\S+))?(?:\s+ETA\s+(\S+))?/i);
      if (pctMatch) {
        const progress = Math.min(99, Math.max(0, Number.parseFloat(pctMatch[1])));
        params.onProgress({
          progress,
          speedText: pctMatch[2],
          etaText: pctMatch[3],
        });
      } else if (trimmed.includes('[Merger]') || trimmed.includes('[ExtractAudio]') || trimmed.includes('[ffmpeg]')) {
        params.onProgress({
          progress: 96,
          log: trimmed,
        });
      }
    };

    child.stdout.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        parseLine(line);
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderrBuf += text;
      for (const line of text.split(/\r?\n/)) {
        parseLine(line);
      }
    });

    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        const lastErr = stderrBuf.trim().split(/\r?\n/).slice(-3).join(' | ');
        reject(new Error(lastErr || `yt-dlp a quitté avec le code ${code}`));
      }
    });
  });

  // Resolve actual written file path (since yt-dlp merges to .mp4 / .mp3)
  const dir = path.dirname(params.outputTemplate);
  const basePrefix = path.basename(params.outputTemplate).replace(/\.%\(ext\)s$/, '');
  const entries = await fs.readdir(dir);
  const matched = entries.find((f) => f.startsWith(basePrefix) && !f.endsWith('.part') && !f.endsWith('.ytdl'));
  if (!matched) {
    throw new Error('Fichier téléchargé introuvable après fusion.');
  }
  return path.join(dir, matched);
}
