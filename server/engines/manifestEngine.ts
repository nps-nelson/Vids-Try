import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import * as cheerio from 'cheerio';
import { Parser as M3u8Parser } from 'm3u8-parser';
import type { ExtractedFormat } from '../types.ts';
import { safeFetch, validateExternalUrl } from '../security.ts';

const execFileAsync = promisify(execFile);

export async function getFfmpegStatus(): Promise<{
  ffmpeg: { available: boolean; version?: string };
  ffprobe: { available: boolean; version?: string };
}> {
  const check = async (bin: string) => {
    try {
      const { stdout } = await execFileAsync(bin, ['-version'], { timeout: 4000 });
      const firstLine = stdout.split(/\r?\n/)[0] || '';
      const verMatch = firstLine.match(/version\s+([^\s]+)/i);
      return { available: true, version: verMatch?.[1] || 'disponible' };
    } catch {
      return { available: false };
    }
  };

  const [ffmpeg, ffprobe] = await Promise.all([check('/usr/bin/ffmpeg'), check('/usr/bin/ffprobe')]);
  return { ffmpeg, ffprobe };
}

export async function parseHlsManifest(
  manifestUrl: string,
  headers?: Record<string, string>
): Promise<ExtractedFormat[]> {
  const { response, finalUrl } = await safeFetch(manifestUrl, { headers }, 4, 15000);
  if (!response.ok) {
    throw new Error(`Impossible de charger le manifeste HLS (${response.status})`);
  }

  const manifestText = await response.text();
  const parser = new M3u8Parser();
  parser.push(manifestText);
  parser.end();

  const manifest = parser.manifest;
  const formats: ExtractedFormat[] = [];

  if (manifest.playlists && manifest.playlists.length > 0) {
    const sorted = [...manifest.playlists].sort((a, b) => {
      const hA = a.attributes?.RESOLUTION?.height ?? 0;
      const hB = b.attributes?.RESOLUTION?.height ?? 0;
      if (hB !== hA) return hB - hA;
      return (b.attributes?.BANDWIDTH ?? 0) - (a.attributes?.BANDWIDTH ?? 0);
    });

    sorted.forEach((pl, i) => {
      if (!pl.uri) return;
      const resolvedUrl = new URL(pl.uri, finalUrl).toString();
      const res = pl.attributes?.RESOLUTION;
      const bw = pl.attributes?.BANDWIDTH ? Math.round(pl.attributes.BANDWIDTH / 1000) : undefined;
      const codecs = pl.attributes?.CODECS;
      const resStr = res ? `${res.height}p` : bw ? `${bw} kbps` : `Variante ${i + 1}`;

      formats.push({
        id: `hls-var-${i}`,
        label: `HLS ${resStr} · MP4 (Remux FFmpeg)${bw ? ` · ${bw} kbps` : ''}`,
        ext: 'mp4',
        resolution: resStr,
        width: res?.width,
        height: res?.height,
        fps: pl.attributes?.['FRAME-RATE'],
        vcodec: codecs,
        bitrateKbps: bw,
        hasVideo: true,
        hasAudio: true,
        isManifest: true,
        protocol: 'hls',
        downloadUrl: resolvedUrl,
        method: 'hls-m3u8',
        headers,
      });
    });
  } else if (manifest.segments && manifest.segments.length > 0) {
    formats.push({
      id: 'hls-media-0',
      label: `Flux HLS direct (${manifest.segments.length} segments) · MP4`,
      ext: 'mp4',
      resolution: 'Flux unique',
      hasVideo: true,
      hasAudio: true,
      isManifest: true,
      protocol: 'hls',
      downloadUrl: finalUrl,
      method: 'hls-m3u8',
      headers,
    });
  }

  return formats;
}

export async function parseDashManifest(
  manifestUrl: string,
  headers?: Record<string, string>
): Promise<ExtractedFormat[]> {
  const { response, finalUrl } = await safeFetch(manifestUrl, { headers }, 4, 15000);
  if (!response.ok) {
    throw new Error(`Impossible de charger le manifeste DASH (${response.status})`);
  }
  const xmlText = await response.text();
  const $ = cheerio.load(xmlText, { xmlMode: true });
  const formats: ExtractedFormat[] = [];

  $('AdaptationSet').each((aIdx, adaptEl) => {
    const mime = $(adaptEl).attr('mimeType') || '';
    const isAudio = mime.startsWith('audio');
    $(adaptEl)
      .find('Representation')
      .each((rIdx, repEl) => {
        const height = Number.parseInt($(repEl).attr('height') || '0', 10) || undefined;
        const width = Number.parseInt($(repEl).attr('width') || '0', 10) || undefined;
        const bw = Number.parseInt($(repEl).attr('bandwidth') || '0', 10);
        const kbps = bw ? Math.round(bw / 1000) : undefined;
        const codecs = $(repEl).attr('codecs');
        const repId = $(repEl).attr('id') || `${aIdx}-${rIdx}`;

        formats.push({
          id: `dash-${repId}`,
          label: isAudio
            ? `DASH Audio · M4A${kbps ? ` · ${kbps} kbps` : ''}`
            : `DASH ${height ? `${height}p` : 'Vidéo'} · MP4${kbps ? ` · ${kbps} kbps` : ''}`,
          ext: isAudio ? 'm4a' : 'mp4',
          resolution: height ? `${height}p` : isAudio ? 'Audio' : 'Adaptatif',
          width,
          height,
          vcodec: isAudio ? undefined : codecs,
          acodec: isAudio ? codecs : undefined,
          bitrateKbps: kbps,
          hasVideo: !isAudio,
          hasAudio: true,
          isManifest: true,
          protocol: 'dash',
          downloadUrl: finalUrl,
          method: 'dash-mpd',
          headers,
        });
      });
  });

  if (formats.length === 0) {
    formats.push({
      id: 'dash-auto',
      label: 'Flux DASH complet · MP4 (Capture FFmpeg)',
      ext: 'mp4',
      resolution: 'Auto',
      hasVideo: true,
      hasAudio: true,
      isManifest: true,
      protocol: 'dash',
      downloadUrl: finalUrl,
      method: 'dash-mpd',
      headers,
    });
  }

  return formats;
}

const DEFAULT_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

function buildFfmpegHeaderList(headers?: Record<string, string>): { userAgent: string; headerString: string } {
  const merged: Record<string, string> = { ...(headers ?? {}) };
  const userAgent = merged['User-Agent'] || merged['user-agent'] || DEFAULT_BROWSER_UA;
  delete merged['User-Agent'];
  delete merged['user-agent'];

  const lines = Object.entries(merged)
    .filter(([, v]) => Boolean(v))
    .map(([k, v]) => `${k}: ${v}`);

  return {
    userAgent,
    headerString: lines.length > 0 ? `${lines.join('\r\n')}\r\n` : '',
  };
}

export interface FfprobeInfo {
  durationSeconds?: number;
  width?: number;
  height?: number;
  vcodec?: string;
  acodec?: string;
  bitrateKbps?: number;
  filesizeBytes?: number;
  formatName?: string;
}

export async function probeWithFfprobe(
  rawUrl: string,
  headers?: Record<string, string>
): Promise<FfprobeInfo> {
  const validated = await validateExternalUrl(rawUrl);
  const args = ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams'];
  const { userAgent, headerString } = buildFfmpegHeaderList(headers);
  args.push('-user_agent', userAgent);
  if (headerString) {
    args.push('-headers', headerString);
  }

  args.push(validated.toString());

  const { stdout } = await execFileAsync('/usr/bin/ffprobe', args, { timeout: 15000 });
  const data = JSON.parse(stdout);
  const streams: Array<Record<string, unknown>> = data.streams || [];
  const vStream = streams.find((s) => s.codec_type === 'video');
  const aStream = streams.find((s) => s.codec_type === 'audio');
  const format = data.format || {};

  return {
    durationSeconds: format.duration ? Math.round(Number.parseFloat(String(format.duration))) : undefined,
    width: vStream?.width ? Number(vStream.width) : undefined,
    height: vStream?.height ? Number(vStream.height) : undefined,
    vcodec: vStream?.codec_name ? String(vStream.codec_name) : undefined,
    acodec: aStream?.codec_name ? String(aStream.codec_name) : undefined,
    bitrateKbps: format.bit_rate ? Math.round(Number(format.bit_rate) / 1000) : undefined,
    filesizeBytes: format.size ? Number(format.size) : undefined,
    formatName: format.format_name ? String(format.format_name) : undefined,
  };
}

function parseTimeToSeconds(timeStr: string): number {
  const parts = timeStr.split(':').map((p) => Number.parseFloat(p));
  if (parts.length !== 3 || parts.some(Number.isNaN)) return 0;
  return parts[0] * 3600 + parts[1] * 60 + parts[2];
}

async function downloadHlsViaNodeAndMux(params: {
  manifestUrl: string;
  outputPath: string;
  ext: string;
  headers?: Record<string, string>;
  onProgress: (info: { progress: number; speedText?: string; log?: string }) => void;
}): Promise<string> {
  const fsMod = await import('node:fs/promises');
  const pathMod = await import('node:path');
  const fetchHeaders: Record<string, string> = {
    'User-Agent': DEFAULT_BROWSER_UA,
    Accept: '*/*',
    ...(params.headers ?? {}),
  };

  params.onProgress({ progress: 12, log: 'Capture HLS via moteur Node + FFmpeg local...' });

  const loadPlaylist = async (url: string) => {
    const { response, finalUrl } = await safeFetch(url, { headers: fetchHeaders }, 5, 20000);
    if (!response.ok) {
      throw new Error(`Manifeste HLS refusé (${response.status})`);
    }
    const text = await response.text();
    const parser = new M3u8Parser();
    parser.push(text);
    parser.end();
    return { manifest: parser.manifest, finalUrl };
  };

  let { manifest, finalUrl } = await loadPlaylist(params.manifestUrl);

  // If master playlist, pick highest-quality sub-playlist
  if (manifest.playlists && manifest.playlists.length > 0 && (!manifest.segments || manifest.segments.length === 0)) {
    const sorted = [...manifest.playlists].sort(
      (a, b) => (b.attributes?.BANDWIDTH ?? 0) - (a.attributes?.BANDWIDTH ?? 0)
    );
    const topUri = sorted[0]?.uri;
    if (topUri) {
      const subUrl = new URL(topUri, finalUrl).toString();
      const loaded = await loadPlaylist(subUrl);
      manifest = loaded.manifest;
      finalUrl = loaded.finalUrl;
    }
  }

  const segments = manifest.segments ?? [];
  if (segments.length === 0) {
    throw new Error('Aucun segment HLS trouvé dans le manifeste.');
  }

  const segmentUrls: string[] = [];
  const firstMapUri = segments[0]?.map?.uri;
  if (firstMapUri) {
    segmentUrls.push(new URL(firstMapUri, finalUrl).toString());
  }
  for (const seg of segments) {
    if (seg.uri) {
      segmentUrls.push(new URL(seg.uri, finalUrl).toString());
    }
  }

  const tempTsPath = pathMod.join(
    pathMod.dirname(params.outputPath),
    `hls_buf_${Date.now()}.ts`
  );

  try {
    const buffers: Buffer[] = new Array(segmentUrls.length);
    let completed = 0;
    const concurrency = 4;
    let nextIdx = 0;

    const worker = async () => {
      while (true) {
        const idx = nextIdx++;
        if (idx >= segmentUrls.length) break;
        const { response } = await safeFetch(segmentUrls[idx], { headers: fetchHeaders }, 4, 25000);
        if (!response.ok) {
          throw new Error(`Segment HLS ${idx + 1} HTTP ${response.status}`);
        }
        buffers[idx] = Buffer.from(await response.arrayBuffer());
        completed++;
        const pct = Math.min(88, Math.max(15, Math.round((completed / segmentUrls.length) * 85)));
        params.onProgress({ progress: pct });
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, segmentUrls.length) }, worker));
    await fsMod.writeFile(tempTsPath, Buffer.concat(buffers));

    params.onProgress({ progress: 92, log: 'Assemblage final FFmpeg (faststart)...' });
    try {
      await execFileAsync(
        '/usr/bin/ffmpeg',
        ['-y', '-hide_banner', '-loglevel', 'error', '-i', tempTsPath, '-c', 'copy', '-movflags', '+faststart', params.outputPath],
        { timeout: 120000 }
      );
    } catch {
      await execFileAsync(
        '/usr/bin/ffmpeg',
        ['-y', '-hide_banner', '-loglevel', 'error', '-i', tempTsPath, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', params.outputPath],
        { timeout: 180000 }
      );
    }

    return params.outputPath;
  } finally {
    await fsMod.unlink(tempTsPath).catch(() => {});
  }
}

export async function captureWithFfmpeg(params: {
  inputUrl: string;
  outputPath: string;
  ext: string;
  durationHintSeconds?: number;
  headers?: Record<string, string>;
  onProgress: (info: { progress: number; speedText?: string; log?: string }) => void;
}): Promise<string> {
  const validated = await validateExternalUrl(params.inputUrl);
  const { userAgent, headerString } = buildFfmpegHeaderList(params.headers);
  const args = ['-y', '-hide_banner', '-loglevel', 'info', '-user_agent', userAgent];

  if (headerString) {
    args.push('-headers', headerString);
  }

  args.push('-i', validated.toString());

  if (params.ext === 'mp3') {
    args.push('-vn', '-c:a', 'libmp3lame', '-q:a', '2');
  } else if (params.ext === 'm4a') {
    args.push('-vn', '-c:a', 'aac', '-b:a', '192k');
  } else if (params.ext === 'webm') {
    args.push('-c:v', 'libvpx-vp9', '-crf', '30', '-b:v', '0', '-c:a', 'libopus');
  } else {
    // Try fast lossless stream copy first for MP4/HLS remuxing
    args.push('-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart');
  }

  args.push(params.outputPath);

  const runSpawn = (spawnArgs: string[]) =>
    new Promise<void>((resolve, reject) => {
      const child = spawn('/usr/bin/ffmpeg', spawnArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
      let stderrTail = '';
      let detectedDuration = params.durationHintSeconds ?? 0;

      child.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stderrTail = (stderrTail + text).slice(-2000);

        const durMatch = text.match(/Duration:\s*(\d{2}:\d{2}:\d{2}\.\d+)/);
        if (durMatch && !detectedDuration) {
          detectedDuration = parseTimeToSeconds(durMatch[1]);
        }

        const timeMatch = text.match(/time=(\d{2}:\d{2}:\d{2}\.\d+)/);
        const speedMatch = text.match(/speed=\s*([^\s]+)/);
        if (timeMatch) {
          const currentSec = parseTimeToSeconds(timeMatch[1]);
          const pct = detectedDuration > 0
            ? Math.min(98, Math.round((currentSec / detectedDuration) * 100))
            : Math.min(90, Math.round(currentSec % 90));
          params.onProgress({
            progress: Math.max(5, pct),
            speedText: speedMatch?.[1],
          });
        }
      });

      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(stderrTail.split(/\r?\n/).slice(-3).join(' | ') || `FFmpeg code ${code}`));
      });
    });

  try {
    await runSpawn(args);
    return params.outputPath;
  } catch (err) {
    // If stream copy fails due to incompatible codecs for MP4 container, fallback to clean H.264/AAC transcode
    if (params.ext === 'mp4') {
      try {
        params.onProgress({ progress: 15, log: 'Remuxage direct incompatible, transcodage H.264/AAC en cours...' });
        const fallbackArgs = args.filter((a) => a !== '-c' && a !== 'copy' && a !== '-bsf:a' && a !== 'aac_adtstoasc');
        const outIdx = fallbackArgs.length - 1;
        fallbackArgs.splice(outIdx, 0, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-c:a', 'aac', '-b:a', '192k');
        await runSpawn(fallbackArgs);
        return params.outputPath;
      } catch (ffmpegErr) {
        // Ultimate fallback for HLS: download all segments cleanly via Node fetch + mux locally
        if (validated.toString().toLowerCase().includes('m3u8')) {
          return downloadHlsViaNodeAndMux({
            manifestUrl: validated.toString(),
            outputPath: params.outputPath,
            ext: params.ext,
            headers: params.headers,
            onProgress: params.onProgress,
          });
        }
        throw ffmpegErr;
      }
    }
    throw err;
  }
}

export async function convertLocalFileWithFfmpeg(params: {
  inputPath: string;
  outputPath: string;
  ext: string;
}): Promise<string> {
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', params.inputPath];
  if (params.ext === 'mp3') {
    args.push('-vn', '-c:a', 'libmp3lame', '-q:a', '2');
  } else if (params.ext === 'm4a') {
    args.push('-vn', '-c:a', 'aac', '-b:a', '192k');
  } else {
    args.push('-c', 'copy', '-movflags', '+faststart');
  }
  args.push(params.outputPath);

  await execFileAsync('/usr/bin/ffmpeg', args, { timeout: 120000 });
  return params.outputPath;
}

export async function generateThumbnailWithFfmpeg(
  inputPath: string,
  outputThumbPath: string
): Promise<boolean> {
  try {
    await execFileAsync(
      '/usr/bin/ffmpeg',
      ['-y', '-hide_banner', '-loglevel', 'error', '-ss', '00:00:01', '-i', inputPath, '-vframes', '1', '-q:v', '3', outputThumbPath],
      { timeout: 15000 }
    );
    return true;
  } catch {
    try {
      await execFileAsync(
        '/usr/bin/ffmpeg',
        ['-y', '-hide_banner', '-loglevel', 'error', '-i', inputPath, '-vframes', '1', '-q:v', '3', outputThumbPath],
        { timeout: 15000 }
      );
      return true;
    } catch {
      return false;
    }
  }
}

export async function verifyLocalMediaFile(filePath: string): Promise<{
  valid: boolean;
  durationSeconds?: number;
  hasVideo: boolean;
  hasAudio: boolean;
  reason?: string;
}> {
  const fsMod = await import('node:fs/promises');
  let statSize = 0;
  try {
    const stat = await fsMod.stat(filePath);
    statSize = stat.size;
  } catch {
    return { valid: false, hasVideo: false, hasAudio: false, reason: 'Fichier introuvable sur disque.' };
  }

  if (statSize < 4096) {
    return {
      valid: false,
      hasVideo: false,
      hasAudio: false,
      reason: `Fichier trop petit (${statSize} octets) — média invalide rejeté.`,
    };
  }

  // Reject HTML / Netscape cookies / JSON accidentally saved as media
  try {
    const handle = await fsMod.open(filePath, 'r');
    const buf = Buffer.alloc(256);
    const { bytesRead } = await handle.read(buf, 0, 256, 0);
    await handle.close();
    const head = buf.subarray(0, bytesRead).toString('utf8').trimStart().toLowerCase();
    if (
      head.startsWith('<!doctype') ||
      head.startsWith('<html') ||
      head.startsWith('<?xml') ||
      head.startsWith('# netscape http cookie') ||
      head.startsWith('# http cookie file') ||
      (head.startsWith('{') && head.includes('":'))
    ) {
      return {
        valid: false,
        hasVideo: false,
        hasAudio: false,
        reason: 'Contenu non média détecté (HTML, JSON ou fichier cookies).',
      };
    }
  } catch {
    return { valid: false, hasVideo: false, hasAudio: false, reason: 'Lecture fichier impossible.' };
  }

  try {
    const { stdout } = await execFileAsync(
      '/usr/bin/ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { timeout: 15000 }
    );
    const data = JSON.parse(stdout) as {
      streams?: Array<{ codec_type?: string }>;
      format?: { duration?: string };
    };
    const streams = data.streams ?? [];
    const hasVideo = streams.some((s) => s.codec_type === 'video');
    const hasAudio = streams.some((s) => s.codec_type === 'audio');
    const durationRaw = data.format?.duration ? Number.parseFloat(String(data.format.duration)) : undefined;
    const durationSeconds =
      durationRaw && Number.isFinite(durationRaw) ? Math.round(durationRaw) : undefined;

    if (!hasVideo && !hasAudio) {
      return {
        valid: false,
        hasVideo: false,
        hasAudio: false,
        reason: 'Aucune piste vidéo ou audio détectée par FFprobe.',
      };
    }

    if (durationRaw !== undefined && durationRaw < 0.3 && statSize < 25000) {
      return {
        valid: false,
        hasVideo,
        hasAudio,
        reason: `Durée quasi nulle (${durationRaw.toFixed(2)}s) — flux factice rejeté.`,
      };
    }

    return { valid: true, durationSeconds, hasVideo, hasAudio };
  } catch {
    return {
      valid: false,
      hasVideo: false,
      hasAudio: false,
      reason: 'Fichier non reconnu comme média valide par FFprobe.',
    };
  }
}
