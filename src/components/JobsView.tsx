import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  Film,
  HardDrive,
  Loader2,
  Maximize2,
  Music,
  RefreshCw,
  Search,
  Share2,
  Terminal,
  Trash2,
} from 'lucide-react';
import { formatBytes, formatDuration, type DownloadJob } from '../types';
import { getLocalSessionId, resolveApiUrl } from '../utils/api';
import { saveBlobToDevice, saveMediaToDevice } from '../utils/deviceSave';
import { getCachedMediaRecord, getRemainingCacheDays } from '../utils/localCache';
import { shareCachedFileOrLink } from '../utils/shareMedia';
import { ConfirmModal } from './ConfirmModal';
import { FullscreenVideoPlayer, type PlayableVideoItem } from './FullscreenVideoPlayer';

interface JobsViewProps {
  jobs: DownloadJob[];
  cachedIds: Set<string>;
  cachingJobIds: Set<string>;
  transferProgress: Record<string, number | null>;
  deviceSavedIds: Set<string>;
  onRefreshJobs: () => void;
  onCacheJob: (job: DownloadJob) => Promise<void>;
  onDeleteJob: (jobId: string) => Promise<void>;
  onOpenCacheTab: () => void;
  onSwitchToExtractor: () => void;
}

type JobFilter = 'all' | 'ready' | 'active' | 'cache';

const STATUS_LABELS: Record<DownloadJob['status'], string> = {
  analyzing: 'Analyse...',
  queued: 'En file',
  downloading: 'Téléchargement',
  processing: 'Traitement',
  ready: 'Prêt',
  cached: 'En cache local',
  error: 'Erreur',
};

function isAudioExt(ext?: string): boolean {
  const clean = (ext || '').replace('.', '').toLowerCase();
  return clean === 'mp3' || clean === 'm4a' || clean === 'aac' || clean === 'ogg' || clean === 'wav';
}

function getSourceHost(job: DownloadJob): string {
  if (job.platform) return job.platform;
  try {
    return new URL(job.sourceUrl).hostname;
  } catch {
    return job.method || 'Source Web';
  }
}

export function JobsView({
  jobs,
  cachedIds,
  cachingJobIds,
  transferProgress,
  deviceSavedIds,
  onRefreshJobs,
  onCacheJob,
  onDeleteJob,
  onOpenCacheTab,
  onSwitchToExtractor,
}: JobsViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<JobFilter>('all');
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});
  const [playingJobId, setPlayingJobId] = useState<string | null>(null);
  const [inlineProgress, setInlineProgress] = useState<Record<string, { cur: number; dur: number }>>({});
  const [localObjectUrls, setLocalObjectUrls] = useState<Record<string, string>>({});
  const [failedThumbs, setFailedThumbs] = useState<Record<string, boolean>>({});
  const [savingPct, setSavingPct] = useState<Record<string, number | null | undefined>>({});
  const [saveErrors, setSaveErrors] = useState<Record<string, string | null>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [confirmDeleteJob, setConfirmDeleteJob] = useState<DownloadJob | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [fsOpen, setFsOpen] = useState(false);
  const [fsIndex, setFsIndex] = useState(0);

  const createdUrlsRef = useRef<string[]>([]);
  const videoRefs = useRef<Record<string, HTMLVideoElement | null>>({});
  const sessionId = useMemo(() => getLocalSessionId(), []);

  useEffect(() => {
    return () => {
      for (const u of createdUrlsRef.current) {
        URL.revokeObjectURL(u);
      }
      createdUrlsRef.current = [];
    };
  }, []);

  const filteredJobs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return jobs.filter((job) => {
      const isCached = cachedIds.has(job.id) || Boolean(job.cachedLocally);
      if (statusFilter === 'ready' && job.status !== 'ready' && job.status !== 'cached') {
        return false;
      }
      if (
        statusFilter === 'active' &&
        job.status !== 'analyzing' &&
        job.status !== 'queued' &&
        job.status !== 'downloading' &&
        job.status !== 'processing'
      ) {
        return false;
      }
      if (statusFilter === 'cache' && !isCached) {
        return false;
      }
      if (!q) return true;
      return (
        (job.title || '').toLowerCase().includes(q) ||
        (job.filename || '').toLowerCase().includes(q) ||
        (job.platform || '').toLowerCase().includes(q) ||
        (job.sourceUrl || '').toLowerCase().includes(q)
      );
    });
  }, [jobs, cachedIds, searchQuery, statusFilter]);

  const playableJobs = useMemo(
    () =>
      filteredJobs.filter(
        (j) =>
          (j.status === 'ready' || j.status === 'cached') &&
          Boolean(cachedIds.has(j.id) || j.hasServerFile)
      ),
    [filteredJobs, cachedIds]
  );

  const resolveStreamUrl = async (job: DownloadJob): Promise<string> => {
    if (localObjectUrls[job.id]) {
      return localObjectUrls[job.id];
    }
    if (job.hasServerFile) {
      return resolveApiUrl(`/api/jobs/${encodeURIComponent(job.id)}/file?session=${encodeURIComponent(sessionId)}&inline=1`);
    }
    if (cachedIds.has(job.id)) {
      const rec = await getCachedMediaRecord(job.id);
      if (rec) {
        const objUrl = URL.createObjectURL(rec.blob);
        createdUrlsRef.current.push(objUrl);
        setLocalObjectUrls((prev) => ({ ...prev, [job.id]: objUrl }));
        return objUrl;
      }
    }
    throw new Error('Fichier expiré. Relancez le téléchargement depuis le lien source.');
  };

  const fsPlaylist: PlayableVideoItem[] = useMemo(
    () =>
      playableJobs.map((j) => ({
        id: j.id,
        title: j.title || j.filename,
        src:
          localObjectUrls[j.id] ||
          (j.hasServerFile
            ? resolveApiUrl(`/api/jobs/${encodeURIComponent(j.id)}/file?session=${encodeURIComponent(sessionId)}&inline=1`)
            : undefined),
        poster: j.hasServerFile
          ? resolveApiUrl(`/api/jobs/${encodeURIComponent(j.id)}/thumb?session=${encodeURIComponent(sessionId)}`)
          : undefined,
        shareUrl: j.sourceUrl,
        isAudio: isAudioExt(j.ext),
        durationSeconds: j.durationSeconds,
      })),
    [playableJobs, localObjectUrls, sessionId]
  );

  const handleShare = async (job: DownloadJob) => {
    try {
      const rec = cachedIds.has(job.id) ? await getCachedMediaRecord(job.id) : null;
      await shareCachedFileOrLink({
        blob: rec?.blob,
        filename: job.filename,
        mimeType: rec?.item.mimeType,
        fallbackUrl: job.sourceUrl,
        title: job.title || job.filename,
      });
      setCopiedKey(job.id);
      setTimeout(() => setCopiedKey((prev) => (prev === job.id ? null : prev)), 2500);
    } catch {
      // ignore clipboard denied
    }
  };

  const handleTogglePlay = async (job: DownloadJob) => {
    const canPlay =
      (job.status === 'ready' || job.status === 'cached') &&
      Boolean(cachedIds.has(job.id) || job.hasServerFile);
    if (!canPlay) return;

    if (playingJobId === job.id) {
      videoRefs.current[job.id]?.pause();
      setPlayingJobId(null);
      return;
    }

    setSaveErrors((prev) => ({ ...prev, [job.id]: null }));
    try {
      await resolveStreamUrl(job);
      setPlayingJobId(job.id);
    } catch (err) {
      setSaveErrors((prev) => ({
        ...prev,
        [job.id]: err instanceof Error ? err.message : 'Lecture impossible.',
      }));
    }
  };

  const handleOpenFullscreen = async (job: DownloadJob) => {
    const idx = playableJobs.findIndex((j) => j.id === job.id);
    if (idx < 0) return;
    if (playingJobId === job.id && videoRefs.current[job.id]) {
      videoRefs.current[job.id]?.pause();
      setPlayingJobId(null);
    }
    setFsIndex(idx);
    setFsOpen(true);
  };

  const handleDeviceSave = async (job: DownloadJob) => {
    if (savingPct[job.id] !== undefined) return;
    setSaveErrors((prev) => ({ ...prev, [job.id]: null }));
    setSavingPct((prev) => ({ ...prev, [job.id]: 0 }));

    try {
      const rec = cachedIds.has(job.id) ? await getCachedMediaRecord(job.id) : null;
      if (rec) {
        saveBlobToDevice(rec.blob, job.filename);
      } else if (job.hasServerFile) {
        const url = `/api/jobs/${encodeURIComponent(job.id)}/file?session=${encodeURIComponent(sessionId)}`;
        await saveMediaToDevice(url, job.filename, (pct) => {
          setSavingPct((prev) => ({ ...prev, [job.id]: pct }));
        });
      } else {
        throw new Error('Fichier expiré. Relancez le téléchargement depuis le lien source.');
      }
    } catch (err) {
      setSaveErrors((prev) => ({
        ...prev,
        [job.id]: err instanceof Error ? err.message : 'Enregistrement impossible.',
      }));
    } finally {
      setSavingPct((prev) => {
        const next = { ...prev };
        delete next[job.id];
        return next;
      });
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteJob) return;
    setDeletingId(confirmDeleteJob.id);
    try {
      await onDeleteJob(confirmDeleteJob.id);
      setConfirmDeleteJob(null);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white">
          Tâches
        </h1>

        <button
          type="button"
          onClick={onRefreshJobs}
          className="min-h-[42px] px-3.5 inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-gray-200 bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] hover:bg-slate-100 dark:hover:bg-[#141f36] rounded-xl transition-colors whitespace-nowrap"
        >
          <RefreshCw className="w-4 h-4" />
          <span>Actualiser</span>
        </button>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filtrer par titre, plateforme..."
            className="w-full h-11 pl-10 pr-4 text-sm bg-white dark:bg-[#0c1424] text-slate-900 dark:text-white placeholder:text-slate-400 border border-slate-200 dark:border-[#1c2a44] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#05b97c]"
          />
        </div>

        <div className="inline-flex items-center gap-1 p-1 bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] rounded-xl overflow-x-auto max-w-full">
          {(
            [
              ['all', 'Toutes'],
              ['ready', 'Prêtes'],
              ['active', 'En cours'],
              ['cache', 'En cache'],
            ] as Array<[JobFilter, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setStatusFilter(id)}
              className={`min-h-[34px] px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                statusFilter === id
                  ? 'bg-[#05b97c] text-[#02130e]'
                  : 'text-slate-600 dark:text-[#8b97ad] hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {filteredJobs.length === 0 ? (
        <div className="bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] rounded-[28px] p-10 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-[#05b97c]/12 text-[#05b97c] mx-auto flex items-center justify-center">
            <Film className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <p className="font-display text-lg font-bold text-slate-900 dark:text-white">
              Aucune tâche
            </p>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-[#8b97ad] max-w-md mx-auto">
              {jobs.length === 0
                ? 'Collez un lien vidéo dans Télécharger pour démarrer une extraction.'
                : 'Aucune tâche ne correspond à vos filtres actuels.'}
            </p>
          </div>
          {jobs.length === 0 && (
            <button
              type="button"
              onClick={onSwitchToExtractor}
              className="min-h-[44px] px-5 py-2 text-sm font-bold text-[#02130e] bg-[#05b97c] hover:bg-emerald-400 rounded-xl transition-colors"
            >
              Télécharger une vidéo
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {filteredJobs.map((job) => {
            const isCached = cachedIds.has(job.id);
            const isCachingNow = cachingJobIds.has(job.id);
            const isBusy =
              job.status === 'analyzing' ||
              job.status === 'queued' ||
              job.status === 'downloading' ||
              job.status === 'processing';
            const isDeviceSaved = deviceSavedIds.has(job.id) || Boolean(job.cachedLocally);
            const canPlayOrSave =
              (job.status === 'ready' || job.status === 'cached') &&
              Boolean(isCached || job.hasServerFile);
            const isExpired =
              (job.status === 'ready' || job.status === 'cached') &&
              !isCached &&
              !job.hasServerFile;
            const isPlaying = playingJobId === job.id;
            const isAudio = isAudioExt(job.ext);
            const logsExpanded = Boolean(expandedLogs[job.id]);
            const isSaving = job.id in savingPct;
            const savePctValue = savingPct[job.id];
            const saveErr = saveErrors[job.id];
            const showLogs = job.status === 'error' || logsExpanded;

            const thumbUrl = job.hasServerFile
              ? resolveApiUrl(`/api/jobs/${encodeURIComponent(job.id)}/thumb?session=${encodeURIComponent(sessionId)}`)
              : undefined;
            const hasThumbAttempt = Boolean(thumbUrl && !failedThumbs[job.id]);
            const streamSrc =
              localObjectUrls[job.id] ||
              (job.hasServerFile
                ? resolveApiUrl(`/api/jobs/${encodeURIComponent(job.id)}/file?session=${encodeURIComponent(sessionId)}&inline=1`)
                : '');

            const prog = inlineProgress[job.id];
            const playbackPct =
              isPlaying && prog && prog.dur > 0 ? Math.min(100, (prog.cur / prog.dur) * 100) : null;
            const unifiedDownloadPct = Math.max(4, Math.min(100, Math.round(job.progress || 0)));
            const bottomBarPct =
              playbackPct !== null
                ? playbackPct
                : isBusy
                  ? unifiedDownloadPct
                  : canPlayOrSave
                    ? 100
                    : 0;
            const durationBadge =
              isPlaying && prog && prog.dur > 0
                ? `${formatDuration(prog.cur)} / ${formatDuration(prog.dur)}`
                : isBusy
                  ? `${unifiedDownloadPct}%`
                  : job.durationSeconds
                    ? formatDuration(job.durationSeconds)
                    : '00:00';
            const expiryInfo = job.expiresAt ? getRemainingCacheDays(job.expiresAt) : null;

            return (
              <article
                key={job.id}
                className="bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] rounded-3xl p-4 flex flex-col"
              >
                <div
                  onClick={() => {
                    if (canPlayOrSave && !isAudio) void handleTogglePlay(job);
                  }}
                  className={`relative w-full aspect-video rounded-2xl overflow-hidden bg-[#02060d] ring-1 ring-slate-200 dark:ring-[#1c2a44] ${
                    canPlayOrSave ? 'cursor-pointer' : ''
                  }`}
                >
                  {isPlaying && canPlayOrSave && streamSrc ? (
                    isAudio ? (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="w-full h-full flex flex-col items-center justify-center p-4 bg-[#07101f] gap-3"
                      >
                        <Music className="w-10 h-10 text-[#05b97c]" />
                        <audio
                          controls
                          autoPlay
                          preload="metadata"
                          src={streamSrc}
                          onEnded={() => setPlayingJobId(null)}
                          className="w-full max-w-sm"
                        />
                      </div>
                    ) : (
                      <video
                        ref={(el) => {
                          videoRefs.current[job.id] = el;
                        }}
                        src={streamSrc}
                        poster={thumbUrl}
                        controls
                        playsInline
                        autoPlay
                        preload="auto"
                        onClick={(e) => e.stopPropagation()}
                        onTimeUpdate={(e) => {
                          const cur = e.currentTarget.currentTime;
                          const dur = e.currentTarget.duration;
                          if (Number.isFinite(dur) && dur > 0) {
                            setInlineProgress((prev) => ({
                              ...prev,
                              [job.id]: { cur, dur },
                            }));
                          }
                        }}
                        onEnded={() => setPlayingJobId(null)}
                        className="w-full h-full object-contain bg-black"
                      />
                    )
                  ) : hasThumbAttempt && thumbUrl ? (
                    <img
                      src={thumbUrl}
                      alt={job.title || job.filename}
                      referrerPolicy="no-referrer"
                      onError={() => setFailedThumbs((prev) => ({ ...prev, [job.id]: true }))}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center gap-2 text-slate-400">
                      {isAudio ? <Music className="w-8 h-8" /> : <Film className="w-8 h-8" />}
                      <span className="text-xs font-mono uppercase">{job.ext || 'MP4'}</span>
                    </div>
                  )}

                  {!isPlaying && (
                    <div className="absolute inset-0 bg-gradient-to-b from-[#02060d]/20 to-[#02060d]/60 pointer-events-none" />
                  )}

                  {canPlayOrSave && !isPlaying && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleTogglePlay(job);
                      }}
                      aria-label="Lire la vidéo"
                      className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[58px] h-[58px] rounded-full bg-[#05b97c] text-[#02130e] flex items-center justify-center shadow-[0_0_0_8px_rgba(5,185,124,0.18),0_8px_24px_rgba(5,185,124,0.35)] hover:scale-105 transition-transform"
                    >
                      <svg viewBox="0 0 24 24" fill="currentColor" className="w-[24px] h-[24px] ml-0.5">
                        <path d="M7 4.5v15l12-7.5z" />
                      </svg>
                    </button>
                  )}

                  {isBusy && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 pointer-events-none px-4 text-center">
                      <span className="w-12 h-12 rounded-full bg-[#02060d]/85 border border-[#05b97c]/40 flex items-center justify-center">
                        <Loader2 className="w-6 h-6 text-[#05b97c] animate-spin" />
                      </span>
                      <span className="px-3 py-1 rounded-lg bg-[#02060d]/85 text-white text-xs font-medium max-w-full truncate">
                        {job.activeStage || STATUS_LABELS[job.status]}
                      </span>
                    </div>
                  )}

                  <span className="absolute left-2.5 bottom-3.5 bg-[#02060d]/80 text-white px-2.5 py-1 rounded-lg font-mono text-xs font-medium pointer-events-none tabular-nums">
                    {durationBadge}
                  </span>

                  {canPlayOrSave && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleOpenFullscreen(job);
                      }}
                      aria-label="Plein écran"
                      className="absolute right-2.5 bottom-2.5 w-9 h-9 rounded-[10px] bg-[#02060d]/80 hover:bg-[#02060d] text-white flex items-center justify-center transition-colors"
                    >
                      <Maximize2 className="w-4 h-4" />
                    </button>
                  )}

                  <div className="absolute left-0 right-0 bottom-0 h-1 bg-white/15 pointer-events-none">
                    <div
                      className={`h-full transition-all duration-200 ${
                        job.status === 'error' ? 'bg-amber-500' : 'bg-[#05b97c]'
                      }`}
                      style={{ width: `${bottomBarPct}%` }}
                    />
                  </div>
                </div>

                {/* 4-Column Square Icon Action Grid */}
                <div className="grid grid-cols-4 gap-2.5 mt-3.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (isCached) {
                        onOpenCacheTab();
                      } else if (job.hasServerFile) {
                        void onCacheJob(job);
                      }
                    }}
                    disabled={(!isCached && !job.hasServerFile) || isCachingNow}
                    aria-label={isCached ? 'Voir dans le cache local' : 'Mettre en cache local'}
                    title={isCached ? 'En cache local (30 j) — Ouvrir' : 'Mettre en cache local'}
                    className="relative h-[50px] rounded-2xl border border-slate-200 dark:border-[#1c2a44] bg-slate-100 dark:bg-[#141f36] hover:bg-slate-200 dark:hover:bg-[#1b2946] active:scale-95 transition-all flex items-center justify-center text-[#05b97c] disabled:opacity-45"
                  >
                    {isCachingNow ? (
                      <Loader2 className="w-5 h-5 animate-spin" />
                    ) : (
                      <HardDrive className="w-5 h-5" />
                    )}
                    {isCached && (
                      <span className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full bg-[#05b97c] text-[#02130e] flex items-center justify-center">
                        <Check className="w-2.5 h-2.5 stroke-[3]" />
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleShare(job)}
                    disabled={!canPlayOrSave}
                    aria-label="Partager"
                    title="Partager"
                    className="h-[50px] rounded-2xl border border-slate-200 dark:border-[#1c2a44] bg-slate-100 dark:bg-[#141f36] hover:bg-slate-200 dark:hover:bg-[#1b2946] active:scale-95 transition-all flex items-center justify-center text-[#05b97c] disabled:opacity-45"
                  >
                    {copiedKey === job.id ? (
                      <Check className="w-5 h-5" />
                    ) : (
                      <Share2 className="w-5 h-5" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => setConfirmDeleteJob(job)}
                    aria-label="Supprimer de la liste"
                    title="Supprimer cette tâche"
                    className="h-[50px] rounded-2xl border border-slate-200 dark:border-[#1c2a44] bg-slate-100 dark:bg-[#141f36] hover:bg-red-500/15 hover:border-red-500/30 active:scale-95 transition-all flex items-center justify-center text-slate-600 dark:text-slate-300 hover:text-red-400"
                  >
                    <Trash2 className="w-5 h-5" />
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleDeviceSave(job)}
                    disabled={!canPlayOrSave || isSaving}
                    aria-label="Enregistrer"
                    title="Enregistrer"
                    className={`h-[50px] rounded-2xl active:scale-95 transition-all flex items-center justify-center gap-1 font-mono text-xs font-bold disabled:opacity-45 ${
                      isCached || isDeviceSaved
                        ? 'border border-slate-200 dark:border-[#1c2a44] bg-slate-100 dark:bg-[#141f36] hover:bg-slate-200 dark:hover:bg-[#1b2946] text-[#05b97c]'
                        : 'bg-[#05b97c] hover:bg-emerald-400 text-[#02130e]'
                    }`}
                  >
                    {isSaving ? (
                      <>
                        <Loader2 className="w-5 h-5 animate-spin" />
                        {savePctValue != null && <span>{savePctValue}%</span>}
                      </>
                    ) : (
                      <Download className="w-5 h-5 stroke-[2.2]" />
                    )}
                  </button>
                </div>

                {saveErr && (
                  <p className="mt-3 text-xs text-amber-600 dark:text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl px-3 py-2">
                    {saveErr}
                  </p>
                )}

                <div className="mt-4 space-y-1.5">
                  <h2 className="font-display text-[17px] sm:text-[18px] font-bold tracking-tight text-slate-900 dark:text-[#f4f7fb] leading-snug line-clamp-2 break-words">
                    {job.title || job.filename}
                  </h2>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono text-slate-500 dark:text-[#8b97ad] tabular-nums">
                    <span className="truncate max-w-[170px]">{getSourceHost(job)}</span>
                    {job.totalBytes || job.bytesDownloaded ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{formatBytes(job.totalBytes || job.bytesDownloaded)}</span>
                      </>
                    ) : null}
                    {isCached || isDeviceSaved ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 text-[#049b68] dark:text-[#05b97c] font-sans font-semibold">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>
                            Terminé
                            {expiryInfo ? ` · ${expiryInfo.label}` : ''}
                          </span>
                        </span>
                      </>
                    ) : isCachingNow ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-[#05b97c] font-sans font-semibold">
                          Téléchargement...
                        </span>
                      </>
                    ) : isExpired ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-amber-500 font-sans font-semibold">
                          Expiré
                        </span>
                      </>
                    ) : job.status === 'error' ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-amber-500 font-sans font-semibold">Échec</span>
                      </>
                    ) : null}
                  </div>
                </div>

                {job.logs.length > 0 && (
                  <div className="mt-3.5 pt-3 border-t border-slate-200 dark:border-[#1c2a44]">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedLogs((prev) => ({ ...prev, [job.id]: !prev[job.id] }))
                      }
                      aria-expanded={showLogs}
                      className="w-full min-h-[40px] flex items-center gap-2.5 text-slate-700 dark:text-[#cfd8e6] text-sm font-medium hover:text-slate-900 dark:hover:text-white transition-colors"
                    >
                      <Terminal className="w-4 h-4 text-slate-400 dark:text-[#8b97ad] shrink-0" />
                      <span>Détails</span>
                      <span className="ml-auto text-xs text-slate-500 dark:text-[#8b97ad] font-mono truncate max-w-[160px]">
                        {job.activeStage || STATUS_LABELS[job.status]}
                      </span>
                      <ChevronDown
                        className={`w-4 h-4 text-slate-400 dark:text-[#8b97ad] transition-transform duration-200 shrink-0 ${
                          showLogs ? 'rotate-180' : ''
                        }`}
                      />
                    </button>

                    {showLogs && (
                      <div className="mt-2.5 border border-slate-200 dark:border-[#1c2a44] rounded-2xl overflow-hidden divide-y divide-slate-200 dark:divide-[#1c2a44] max-h-56 overflow-y-auto bg-slate-50/70 dark:bg-[#050a14]/60">
                        {job.logs.map((line, i) => (
                          <div
                            key={`${job.id}-log-${i}`}
                            className="flex items-start gap-2.5 px-3.5 py-2.5 text-xs text-slate-700 dark:text-[#cfd8e6]"
                          >
                            {isBusy && i === job.logs.length - 1 ? (
                              <Loader2 className="w-3.5 h-3.5 text-[#05b97c] animate-spin shrink-0 mt-0.5" />
                            ) : (
                              <Check className="w-3.5 h-3.5 text-[#05b97c] shrink-0 mt-0.5 stroke-[2.4]" />
                            )}
                            <span className="flex-1 break-words leading-snug">{line}</span>
                            <em className="not-italic font-mono text-[11px] text-slate-400 dark:text-[#8b97ad] shrink-0 tabular-nums">
                              {i + 1}/{job.logs.length}
                            </em>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      <FullscreenVideoPlayer
        open={fsOpen}
        playlist={fsPlaylist}
        currentIndex={fsIndex}
        onClose={() => setFsOpen(false)}
        onSelectIndex={(nextIdx) => setFsIndex(nextIdx)}
        onResolveSrc={async (item) => {
          const found = playableJobs.find((j) => j.id === item.id);
          return found ? resolveStreamUrl(found) : undefined;
        }}
        onShare={(item) => {
          const found = playableJobs.find((j) => j.id === item.id);
          if (found) void handleShare(found);
        }}
      />

      <ConfirmModal
        open={Boolean(confirmDeleteJob)}
        title="Supprimer cette tâche ?"
        description={
          confirmDeleteJob
            ? `Voulez-vous retirer « ${confirmDeleteJob.title || confirmDeleteJob.filename} » et sa copie locale ?`
            : ''
        }
        confirmLabel="Supprimer"
        cancelLabel="Annuler"
        destructive
        loading={Boolean(deletingId)}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => !deletingId && setConfirmDeleteJob(null)}
      />
    </div>
  );
}
