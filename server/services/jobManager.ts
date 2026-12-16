import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AppSettings,
  DownloadJob,
  ExtractedFormat,
  ExtractionMethod,
  GeminiProfileId,
} from '../types.ts';
import {
  extractCleanUrlInput,
  JOB_TEMP_DIR,
  resolveConfinedPath,
  sanitizeFilename,
} from '../security.ts';
import { downloadWithYtDlp } from '../engines/ytdlp.ts';
import {
  captureWithFfmpeg,
  convertLocalFileWithFfmpeg,
  generateThumbnailWithFfmpeg,
  verifyLocalMediaFile,
} from '../engines/manifestEngine.ts';
import { downloadDirectStream } from '../engines/directDownloader.ts';
import { extractVideoAllMethods, recoverMediaWithAi } from '../engines/aiOrchestrator.ts';

// Strictly ephemeral server TTL: 5 minutes max after completion, 30 minutes while active.
// Nothing is saved to any account or persisted across restarts.
const SERVER_EPHEMERAL_TTL_MS = 5 * 60 * 1000;
const SERVER_ACTIVE_TTL_MS = 30 * 60 * 1000;
const SERVER_RELEASE_GRACE_MS = 60 * 1000;
const CLEANUP_INTERVAL_MS = 30 * 1000;
const LOCAL_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

interface InternalJobRecord {
  job: DownloadJob;
  sessionId: string;
  filePath?: string;
  localThumbPath?: string;
  activeStreams: number;
  releaseRequestedAt?: number;
  releaseTimer?: NodeJS.Timeout;
}

const jobs = new Map<string, InternalJobRecord>();
export const jobEvents = new EventEmitter();
jobEvents.setMaxListeners(100);

let initialized = false;
let cleanupTimer: NodeJS.Timeout | null = null;

async function ensureTempDir(): Promise<void> {
  await fs.mkdir(JOB_TEMP_DIR, { recursive: true });
}

export async function initializeJobManager(): Promise<void> {
  if (initialized) return;
  initialized = true;

  // Wipe any leftover ephemeral directories from previous process runs
  try {
    await fs.rm(JOB_TEMP_DIR, { recursive: true, force: true });
  } catch {
    // ignore
  }
  await ensureTempDir();

  if (!cleanupTimer) {
    cleanupTimer = setInterval(() => {
      void purgeExpiredServerJobs();
    }, CLEANUP_INTERVAL_MS);
    cleanupTimer.unref();
  }
}

async function wipeJobTempFiles(id: string): Promise<void> {
  try {
    const jobDir = resolveConfinedPath(JOB_TEMP_DIR, id);
    await fs.rm(jobDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }
}

async function tryFinalizeDeferredRelease(id: string): Promise<void> {
  const rec = jobs.get(id);
  if (!rec || !rec.releaseRequestedAt) return;
  if (rec.activeStreams > 0) return;

  const elapsed = Date.now() - rec.releaseRequestedAt;
  if (elapsed < SERVER_RELEASE_GRACE_MS) {
    if (!rec.releaseTimer) {
      rec.releaseTimer = setTimeout(() => {
        const current = jobs.get(id);
        if (current) current.releaseTimer = undefined;
        void tryFinalizeDeferredRelease(id);
      }, SERVER_RELEASE_GRACE_MS - elapsed + 50);
      rec.releaseTimer.unref();
    }
    return;
  }

  if (rec.releaseTimer) {
    clearTimeout(rec.releaseTimer);
    rec.releaseTimer = undefined;
  }
  await wipeJobTempFiles(id);
  updateJob(
    id,
    {
      status: 'cached',
      activeStage: 'Terminé · Cache 30 j',
      cachedLocally: true,
    },
    undefined,
    { filePath: undefined, localThumbPath: undefined }
  );
}

export function incrementJobStream(id: string): void {
  const rec = jobs.get(id);
  if (!rec) return;
  rec.activeStreams += 1;
}

export function decrementJobStream(id: string): void {
  const rec = jobs.get(id);
  if (!rec) return;
  rec.activeStreams = Math.max(0, rec.activeStreams - 1);
  if (rec.activeStreams === 0 && rec.releaseRequestedAt) {
    void tryFinalizeDeferredRelease(id);
  }
}

async function purgeExpiredServerJobs(): Promise<void> {
  const now = Date.now();
  for (const [id, rec] of jobs.entries()) {
    if (rec.activeStreams > 0) continue;
    const updatedMs = new Date(rec.job.updatedAt).getTime();
    const isActive =
      rec.job.status === 'analyzing' ||
      rec.job.status === 'queued' ||
      rec.job.status === 'downloading' ||
      rec.job.status === 'processing';
    const ttl = isActive ? SERVER_ACTIVE_TTL_MS : SERVER_EPHEMERAL_TTL_MS;
    if (now - updatedMs > ttl) {
      if (rec.releaseTimer) {
        clearTimeout(rec.releaseTimer);
        rec.releaseTimer = undefined;
      }
      jobs.delete(id);
      await wipeJobTempFiles(id);
    }
  }
}

function getPublicJob(rec: InternalJobRecord): DownloadJob {
  return {
    ...rec.job,
    hasServerFile: Boolean(rec.filePath),
  };
}

function updateJob(
  id: string,
  patch: Partial<DownloadJob>,
  logLine?: string,
  internalPatch?: { filePath?: string; localThumbPath?: string }
): DownloadJob | null {
  const existing = jobs.get(id);
  if (!existing) return null;
  const nextLogs = logLine ? [...existing.job.logs, logLine].slice(-30) : existing.job.logs;

  if (internalPatch && 'filePath' in internalPatch) {
    existing.filePath = internalPatch.filePath;
  }
  if (internalPatch && 'localThumbPath' in internalPatch) {
    existing.localThumbPath = internalPatch.localThumbPath;
  }

  existing.job = {
    ...existing.job,
    ...patch,
    hasServerFile: Boolean(existing.filePath),
    logs: nextLogs,
    updatedAt: new Date().toISOString(),
  };

  const publicView = getPublicJob(existing);
  jobEvents.emit(`job:${id}`, publicView);
  return publicView;
}

export function getInternalJobForSession(
  id: string,
  sessionId: string
): InternalJobRecord | undefined {
  const rec = jobs.get(id);
  if (!rec) return undefined;
  if (rec.sessionId !== sessionId) return undefined;
  return rec;
}

export function getJobForSession(id: string, sessionId: string): DownloadJob | undefined {
  const rec = getInternalJobForSession(id, sessionId);
  return rec ? getPublicJob(rec) : undefined;
}

export function listJobsForSession(sessionId: string): DownloadJob[] {
  return Array.from(jobs.values())
    .filter((rec) => rec.sessionId === sessionId)
    .sort((a, b) => new Date(b.job.createdAt).getTime() - new Date(a.job.createdAt).getTime())
    .map(getPublicJob);
}

export function setJobLocalThumbPath(id: string, localThumbPath: string): void {
  updateJob(id, {}, undefined, { localThumbPath });
}

export async function releaseServerTempFile(id: string, sessionId: string): Promise<DownloadJob | null> {
  const rec = getInternalJobForSession(id, sessionId);
  if (!rec) return null;
  if (rec.job.status === 'error') {
    return getPublicJob(rec);
  }

  if (!rec.releaseRequestedAt) {
    rec.releaseRequestedAt = Date.now();
  }

  const updated = updateJob(
    id,
    {
      status: 'cached',
      activeStage: 'Terminé · Cache 30 j',
      cachedLocally: true,
    },
    undefined
  );

  void tryFinalizeDeferredRelease(id);
  return updated;
}

export async function deleteJobForSession(id: string, sessionId: string): Promise<boolean> {
  const rec = getInternalJobForSession(id, sessionId);
  if (!rec) return false;
  if (rec.releaseTimer) {
    clearTimeout(rec.releaseTimer);
    rec.releaseTimer = undefined;
  }
  jobs.delete(id);
  await wipeJobTempFiles(id);
  return true;
}

async function executeFormatDownload(params: {
  jobId: string;
  jobDir: string;
  safeBase: string;
  filename: string;
  sourceUrl: string;
  format: ExtractedFormat;
  durationSeconds?: number;
}): Promise<string> {
  const safeExt = ['mp4', 'webm', 'mov', 'mkv', 'mp3', 'm4a'].includes(
    params.format.ext.toLowerCase()
  )
    ? params.format.ext.toLowerCase()
    : 'mp4';

  if (params.format.method === 'yt-dlp') {
    const template = resolveConfinedPath(params.jobDir, `${params.safeBase}.%(ext)s`);
    return downloadWithYtDlp({
      sourceUrl: params.sourceUrl,
      formatId: params.format.formatId,
      ext: safeExt,
      outputTemplate: template,
      referer: params.format.headers?.Referer,
      userAgent: params.format.headers?.['User-Agent'],
      onProgress: (info) => {
        updateJob(
          params.jobId,
          {
            status: info.progress >= 95 ? 'processing' : 'downloading',
            progress: Math.max(15, info.progress),
            speedText: info.speedText,
            etaText: info.etaText,
          },
          info.log
        );
      },
    });
  }

  if (
    params.format.isManifest ||
    params.format.method === 'hls-m3u8' ||
    params.format.method === 'dash-mpd'
  ) {
    const outPath = resolveConfinedPath(params.jobDir, params.filename);
    return captureWithFfmpeg({
      inputUrl: params.format.downloadUrl,
      outputPath: outPath,
      ext: safeExt,
      durationHintSeconds: params.durationSeconds,
      headers: params.format.headers,
      onProgress: (info) => {
        updateJob(
          params.jobId,
          {
            status: 'processing',
            progress: Math.max(15, info.progress),
            speedText: info.speedText,
          },
          info.log
        );
      },
    });
  }

  const isAudioTranscode = safeExt === 'mp3' || safeExt === 'm4a';
  const targetOutPath = resolveConfinedPath(
    params.jobDir,
    isAudioTranscode ? `raw_${params.filename}` : params.filename
  );
  try {
    await downloadDirectStream({
      sourceUrl: params.format.downloadUrl,
      outputPath: targetOutPath,
      headers: params.format.headers,
      onProgress: (info) => {
        updateJob(params.jobId, {
          status: 'downloading',
          progress: Math.max(15, info.progress),
          bytesDownloaded: info.bytesDownloaded,
          totalBytes: info.totalBytes,
          speedText: info.speedText,
        });
      },
    });
  } catch (directErr) {
    if (params.format.method !== 'browser-nav') {
      throw directErr;
    }
    const ffmpegOut = resolveConfinedPath(params.jobDir, params.filename);
    updateJob(
      params.jobId,
      { status: 'processing', progress: 25 },
      'Capture directe rejetée — bascule FFmpeg avec cookies de session...'
    );
    return captureWithFfmpeg({
      inputUrl: params.format.downloadUrl,
      outputPath: ffmpegOut,
      ext: safeExt,
      durationHintSeconds: params.durationSeconds,
      headers: params.format.headers,
      onProgress: (info) => {
        updateJob(
          params.jobId,
          {
            status: 'processing',
            progress: Math.max(25, info.progress),
            speedText: info.speedText,
          },
          info.log
        );
      },
    });
  }

  if (isAudioTranscode) {
    const finalAudioPath = resolveConfinedPath(params.jobDir, params.filename);
    updateJob(params.jobId, { status: 'processing', progress: 88 }, `Conversion ${safeExt.toUpperCase()}...`);
    await convertLocalFileWithFfmpeg({
      inputPath: targetOutPath,
      outputPath: finalAudioPath,
      ext: safeExt,
    });
    await fs.rm(targetOutPath, { force: true }).catch(() => {});
    return finalAudioPath;
  }

  return targetOutPath;
}

async function verifiedExecuteFormatDownload(params: {
  jobId: string;
  jobDir: string;
  safeBase: string;
  filename: string;
  sourceUrl: string;
  format: ExtractedFormat;
  durationSeconds?: number;
}): Promise<{ filePath: string; durationSeconds?: number }> {
  const filePath = await executeFormatDownload(params);
  const check = await verifyLocalMediaFile(filePath);
  const wantVideo =
    params.format.hasVideo && !['mp3', 'm4a', 'aac', 'ogg', 'wav'].includes(params.format.ext.toLowerCase());
  if (!check.valid) {
    await fs.rm(filePath, { force: true }).catch(() => {});
    throw new Error(check.reason || 'Le fichier téléchargé est corrompu.');
  }
  if (wantVideo && !check.hasVideo) {
    await fs.rm(filePath, { force: true }).catch(() => {});
    throw new Error('Flux audio-only détecté au lieu de la vidéo — bascule automatique.');
  }
  return { filePath, durationSeconds: check.durationSeconds ?? params.durationSeconds };
}

function pickOrderedCandidates(
  formats: ExtractedFormat[],
  preferredQuality: AppSettings['preferredQuality']
): ExtractedFormat[] {
  if (formats.length === 0) return [];
  if (preferredQuality === 'audio') {
    const audio = formats.filter((f) => !f.hasVideo && f.hasAudio);
    const rest = formats.filter((f) => f.hasVideo || !f.hasAudio);
    return [...audio, ...rest];
  }

  const videoFormats = formats.filter((f) => f.hasVideo);
  const other = formats.filter((f) => !f.hasVideo);
  const targetH = preferredQuality === '720p' ? 720 : 1080;

  const sortedVideo = [...videoFormats].sort((a, b) => {
    const hA = a.height ?? 0;
    const hB = b.height ?? 0;
    const aFit = hA <= targetH ? 1 : 0;
    const bFit = hB <= targetH ? 1 : 0;
    if (aFit !== bFit) return bFit - aFit;
    if (hB !== hA) return hB - hA;
    const aMp4 = a.ext.toLowerCase() === 'mp4' ? 1 : 0;
    const bMp4 = b.ext.toLowerCase() === 'mp4' ? 1 : 0;
    return bMp4 - aMp4;
  });

  return [...sortedVideo, ...other];
}

function diversifyCandidates(ordered: ExtractedFormat[]): ExtractedFormat[] {
  const result: ExtractedFormat[] = [];
  const methodCounts = new Map<string, number>();

  for (const fmt of ordered) {
    const key = fmt.method;
    const count = methodCounts.get(key) ?? 0;
    if (count < 2) {
      result.push(fmt);
      methodCounts.set(key, count + 1);
    }
  }
  for (const fmt of ordered) {
    if (!result.includes(fmt)) {
      result.push(fmt);
    }
  }
  return result;
}

async function finalizeJobReady(params: {
  jobId: string;
  jobDir: string;
  finalFilePath: string;
  durationSeconds?: number;
}): Promise<void> {
  const stat = await fs.stat(params.finalFilePath);
  const finalExt = path.extname(params.finalFilePath).replace('.', '').toLowerCase() || 'mp4';
  const finalName = path.basename(params.finalFilePath);

  updateJob(
    params.jobId,
    {
      status: 'ready',
      activeStage: 'Prêt',
      progress: 100,
      filename: finalName,
      ext: finalExt,
      totalBytes: stat.size,
      bytesDownloaded: stat.size,
      durationSeconds: params.durationSeconds,
      speedText: undefined,
      etaText: undefined,
    },
    'Téléchargement terminé.',
    {
      filePath: params.finalFilePath,
    }
  );

  if (!['mp3', 'm4a', 'aac', 'ogg', 'wav'].includes(finalExt)) {
    const candidateThumb = resolveConfinedPath(params.jobDir, 'thumb.jpg');
    void generateThumbnailWithFfmpeg(params.finalFilePath, candidateThumb)
      .then((ok) => {
        if (ok && jobs.has(params.jobId)) {
          setJobLocalThumbPath(params.jobId, candidateThumb);
        }
      })
      .catch(() => {});
  }
}

export async function submitBackgroundAutoJob(params: {
  sessionId: string;
  sourceUrl: string;
  selectedModel?: GeminiProfileId;
  parallelAiDebate?: boolean;
  preferredQuality?: AppSettings['preferredQuality'];
}): Promise<DownloadJob> {
  await initializeJobManager();

  const cleanUrl = extractCleanUrlInput(params.sourceUrl);
  const id = crypto.randomUUID().slice(0, 12);
  let hostname = 'source';
  try {
    hostname = new URL(cleanUrl).hostname;
  } catch {
    hostname = 'video';
  }

  const jobDir = resolveConfinedPath(JOB_TEMP_DIR, id);
  await fs.mkdir(jobDir, { recursive: true });

  const now = Date.now();
  const job: DownloadJob = {
    id,
    sourceUrl: cleanUrl,
    title: hostname,
    filename: `${sanitizeFilename(hostname, 'video')}.mp4`,
    ext: 'mp4',
    method: 'gemini-ai',
    status: 'analyzing',
    activeStage: 'Analyse multi-moteurs',
    progress: 5,
    platform: hostname,
    hasServerFile: false,
    expiresAt: new Date(now + LOCAL_CACHE_TTL_MS).toISOString(),
    logs: ['Tâche temporaire créée — analyse multi-moteurs en cours...'],
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  };

  jobs.set(id, { job, sessionId: params.sessionId, activeStreams: 0 });

  void (async () => {
    const failureReasons: string[] = [];

    const tryCandidateList = async (
      candidates: ExtractedFormat[],
      safeBase: string,
      fallbackUrl: string,
      durationSeconds?: number
    ): Promise<boolean> => {
      for (const candidate of candidates) {
        try {
          const ext = ['mp4', 'webm', 'mov', 'mkv', 'mp3', 'm4a'].includes(
            candidate.ext.toLowerCase()
          )
            ? candidate.ext.toLowerCase()
            : 'mp4';
          const candidateName = `${safeBase}.${ext}`;

          updateJob(
            id,
            {
              method: candidate.method,
              ext,
              filename: candidateName,
              status: 'downloading',
              activeStage: `Téléchargement (${candidate.method})`,
              progress: Math.max(jobs.get(id)?.job.progress ?? 20, 22),
            },
            `Tentative : ${candidate.label} (${candidate.method})`
          );

          const verified = await verifiedExecuteFormatDownload({
            jobId: id,
            jobDir,
            safeBase,
            filename: candidateName,
            sourceUrl: candidate.method === 'yt-dlp' ? fallbackUrl : candidate.downloadUrl,
            format: candidate,
            durationSeconds,
          });

          await finalizeJobReady({
            jobId: id,
            jobDir,
            finalFilePath: verified.filePath,
            durationSeconds: verified.durationSeconds,
          });
          return true;
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          failureReasons.push(`${candidate.method}: ${reason.slice(0, 140)}`);
          updateJob(
            id,
            {},
            `Méthode ${candidate.method} rejetée (${reason.slice(0, 90)}) — bascule automatique...`
          );
        }
      }
      return false;
    };

    try {
      const extraction = await extractVideoAllMethods(cleanUrl, {
        selectedModel: params.selectedModel || 'gemini-4-hydrogen',
        parallelAiDebate: params.parallelAiDebate ?? true,
        onStepLog: (line) => {
          updateJob(id, { activeStage: 'Analyse parallèle & IA' }, line);
        },
      });

      const safeBase = sanitizeFilename(extraction.title, `vidtry_${id}`);
      const ordered = pickOrderedCandidates(
        extraction.formats,
        params.preferredQuality || 'best'
      );
      const candidates = diversifyCandidates(ordered).slice(0, 8);
      if (!candidates.some((c) => c.method === 'yt-dlp')) {
        candidates.push({
          id: 'auto-ytdlp-retry',
          label: 'Relais universel yt-dlp',
          ext: 'mp4',
          hasVideo: true,
          hasAudio: true,
          downloadUrl: extraction.canonicalUrl || cleanUrl,
          method: 'yt-dlp',
          formatId: 'bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b',
        });
      }

      updateJob(
        id,
        {
          title: extraction.title,
          thumbnailUrl: extraction.thumbnailUrl,
          durationSeconds: extraction.durationSeconds,
          platform: extraction.platform,
          progress: 20,
          status: 'downloading',
          activeStage: 'Téléchargement temporaire',
        },
        `${ordered.length} méthode(s) prête(s) : exécution multi-outils en cours.`
      );

      const phase1Ok = await tryCandidateList(
        candidates,
        safeBase,
        extraction.canonicalUrl || cleanUrl,
        extraction.durationSeconds
      );
      if (phase1Ok) return;

      updateJob(
        id,
        {
          status: 'analyzing',
          activeStage: 'Relance IA post-échec',
          progress: 35,
        },
        'Relance approfondie pour trouver de nouvelles méthodes...'
      );

      const recovered = await recoverMediaWithAi({
        rawUrl: cleanUrl,
        failureReasons,
        selectedModel: params.selectedModel || 'gemini-4-hydrogen',
        onStepLog: (line) => updateJob(id, { activeStage: 'Relance IA post-échec' }, line),
      });

      if (recovered.title) {
        updateJob(id, {
          title: recovered.title,
          thumbnailUrl: recovered.thumbnailUrl || extraction.thumbnailUrl,
        });
      }

      if (recovered.formats.length > 0) {
        const recoveredOrdered = diversifyCandidates(
          pickOrderedCandidates(recovered.formats, params.preferredQuality || 'best')
        ).slice(0, 6);

        const phase2Ok = await tryCandidateList(
          recoveredOrdered,
          safeBase,
          cleanUrl,
          recovered.durationSeconds || extraction.durationSeconds
        );
        if (phase2Ok) return;
      }

      throw new Error(
        failureReasons[failureReasons.length - 1] ||
          'Aucune source vidéo valide trouvée après toutes les tentatives.'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      updateJob(
        id,
        {
          status: 'error',
          activeStage: 'Échec du téléchargement',
          error: msg,
        },
        `Échec final : ${msg}`
      );
    }
  })();

  return job;
}

export async function startDownloadJob(params: {
  sessionId: string;
  sourceUrl: string;
  downloadUrl: string;
  title: string;
  ext: string;
  method: ExtractionMethod;
  formatId?: string;
  isManifest?: boolean;
  durationSeconds?: number;
  thumbnailUrl?: string;
  platform?: string;
  headers?: Record<string, string>;
}): Promise<DownloadJob> {
  await initializeJobManager();

  const cleanSourceUrl = extractCleanUrlInput(params.sourceUrl);
  const id = crypto.randomUUID().slice(0, 12);
  const safeExt = ['mp4', 'webm', 'mov', 'mkv', 'mp3', 'm4a'].includes(params.ext.toLowerCase())
    ? params.ext.toLowerCase()
    : 'mp4';
  const safeBase = sanitizeFilename(params.title, 'vid_try_video');
  const filename = `${safeBase}.${safeExt}`;

  const jobDir = resolveConfinedPath(JOB_TEMP_DIR, id);
  await fs.mkdir(jobDir, { recursive: true });

  const now = Date.now();
  const job: DownloadJob = {
    id,
    sourceUrl: cleanSourceUrl,
    title: params.title,
    filename,
    ext: safeExt,
    method: params.method,
    status: 'queued',
    activeStage: 'Démarrage relais temporaire',
    progress: 3,
    durationSeconds: params.durationSeconds,
    thumbnailUrl: params.thumbnailUrl,
    platform: params.platform,
    hasServerFile: false,
    expiresAt: new Date(now + LOCAL_CACHE_TTL_MS).toISOString(),
    logs: [`Relais temporaire démarré (${params.method})`],
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  };

  jobs.set(id, { job, sessionId: params.sessionId, activeStreams: 0 });

  void (async () => {
    try {
      updateJob(
        id,
        { status: 'downloading', activeStage: `Téléchargement (${params.method})`, progress: 6 },
        'Téléchargement temporaire en cours...'
      );
      const verified = await verifiedExecuteFormatDownload({
        jobId: id,
        jobDir,
        safeBase,
        filename,
        sourceUrl: cleanSourceUrl,
        durationSeconds: params.durationSeconds,
        format: {
          id: 'manual',
          label: params.title,
          ext: safeExt,
          hasVideo: safeExt !== 'mp3' && safeExt !== 'm4a',
          hasAudio: true,
          downloadUrl: params.downloadUrl,
          method: params.method,
          formatId: params.formatId,
          isManifest: params.isManifest,
          headers: params.headers,
        },
      });

      await finalizeJobReady({
        jobId: id,
        jobDir,
        finalFilePath: verified.filePath,
        durationSeconds: verified.durationSeconds,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      updateJob(
        id,
        { status: 'error', activeStage: 'Échec du téléchargement', error: msg },
        `Erreur : ${msg}`
      );
    }
  })();

  return job;
}
