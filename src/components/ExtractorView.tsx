import { useMemo, useState, type FormEvent, type RefObject } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ClipboardPaste,
  Download,
  Film,
  Layers,
  Link2,
  Loader2,
  Music,
  Play,
  Server,
  X,
  Zap,
} from 'lucide-react';
import {
  formatBytes,
  formatDuration,
  type AppSettings,
  type DownloadJob,
  type ExtractedFormat,
  type ExtractionResult,
} from '../types';
import { getLocalSessionId, resolveApiUrl } from '../utils/api';
import { saveBlobToDevice } from '../utils/deviceSave';
import { getCachedMediaRecord } from '../utils/localCache';
import { shareCachedFileOrLink } from '../utils/shareMedia';
import { FullscreenVideoPlayer, type PlayableVideoItem } from './FullscreenVideoPlayer';

interface ExtractorViewProps {
  urlInputRef: RefObject<HTMLInputElement | null>;
  extraction: ExtractionResult | null;
  extracting: boolean;
  submittingBg: boolean;
  noticeText: string | null;
  errorText: string | null;
  showServerSettingsShortcut?: boolean;
  settings: AppSettings;
  liveJobs: DownloadJob[];
  cachedIds: Set<string>;
  cachingJobIds: Set<string>;
  transferProgress: Record<string, number | null>;
  deviceSavedIds: Set<string>;
  onExtract: (url: string) => Promise<void>;
  onSubmitBackground: (url: string) => Promise<void>;
  onStartDownload: (format: ExtractedFormat) => Promise<void>;
  onOpenCacheTab: () => void;
  onDismissError: () => void;
  onOpenServerSettings: () => void;
}

type FormatFilter = 'all' | 'video' | 'audio' | 'manifest';

export function ExtractorView({
  urlInputRef,
  extraction,
  extracting,
  submittingBg,
  noticeText,
  errorText,
  showServerSettingsShortcut,
  settings,
  liveJobs,
  cachedIds,
  cachingJobIds,
  transferProgress,
  deviceSavedIds,
  onExtract,
  onSubmitBackground,
  onStartDownload,
  onOpenCacheTab,
  onDismissError,
  onOpenServerSettings,
}: ExtractorViewProps) {
  const [urlValue, setUrlValue] = useState('');
  const [filter, setFilter] = useState<FormatFilter>('all');
  const [showTrace, setShowTrace] = useState(false);
  const [thumbFailed, setThumbFailed] = useState(false);
  const [fsOpen, setFsOpen] = useState(false);
  const [fsIndex, setFsIndex] = useState(0);
  const sessionId = useMemo(() => getLocalSessionId(), []);

  const filteredFormats = useMemo(() => {
    if (!extraction) return [];
    return extraction.formats.filter((fmt) => {
      if (filter === 'video') return fmt.hasVideo;
      if (filter === 'audio') return !fmt.hasVideo && fmt.hasAudio;
      if (filter === 'manifest') {
        return fmt.isManifest || fmt.method === 'hls-m3u8' || fmt.method === 'dash-mpd';
      }
      return true;
    });
  }, [extraction, filter]);

  const handlePaste = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (clip) setUrlValue(clip.trim());
    } catch {
      urlInputRef.current?.focus();
    }
  };

  const handleSubmitDirect = (e: FormEvent) => {
    e.preventDefault();
    if (!urlValue.trim()) return;
    setThumbFailed(false);
    void onSubmitBackground(urlValue.trim());
  };

  const handleManualExtract = () => {
    if (!urlValue.trim()) return;
    setThumbFailed(false);
    void onExtract(urlValue.trim());
  };

  const handleManualSaveFromCache = async (job: DownloadJob) => {
    const rec = await getCachedMediaRecord(job.id);
    if (rec) {
      saveBlobToDevice(rec.blob, job.filename);
    }
  };

  const playableLiveJobs = useMemo(
    () =>
      liveJobs.filter(
        (j) =>
          (j.status === 'ready' || j.status === 'cached') &&
          Boolean(j.hasServerFile || cachedIds.has(j.id))
      ),
    [liveJobs, cachedIds]
  );

  const fsPlaylist: PlayableVideoItem[] = useMemo(
    () =>
      playableLiveJobs.map((j) => ({
        id: j.id,
        title: j.title || j.filename,
        src: j.hasServerFile
          ? resolveApiUrl(`/api/jobs/${encodeURIComponent(j.id)}/file?session=${encodeURIComponent(sessionId)}&inline=1`)
          : undefined,
        poster: j.hasServerFile
          ? resolveApiUrl(`/api/jobs/${encodeURIComponent(j.id)}/thumb?session=${encodeURIComponent(sessionId)}`)
          : undefined,
        shareUrl: j.sourceUrl,
        isAudio: ['mp3', 'm4a', 'aac', 'ogg', 'wav'].includes((j.ext || '').toLowerCase()),
        durationSeconds: j.durationSeconds,
      })),
    [playableLiveJobs, sessionId]
  );

  const handleOpenPlay = (job: DownloadJob) => {
    const idx = playableLiveJobs.findIndex((j) => j.id === job.id);
    if (idx < 0) return;
    setFsIndex(idx);
    setFsOpen(true);
  };

  return (
    <div className="space-y-6">
      <section className="max-w-3xl">
        <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white leading-tight">
          Télécharger une vidéo
        </h1>
      </section>

      <section className="bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] rounded-[28px] p-5 sm:p-6 space-y-4">
        <form onSubmit={handleSubmitDirect} className="space-y-4">
          <div className="relative flex items-center">
            <Link2 className="w-[18px] h-[18px] text-slate-400 dark:text-[#6e7b91] absolute left-4 pointer-events-none" />
            <input
              ref={urlInputRef}
              type="text"
              inputMode="url"
              required
              value={urlValue}
              onChange={(e) => setUrlValue(e.target.value)}
              placeholder="https://..."
              className="w-full h-[54px] pl-11 pr-32 text-sm font-mono bg-slate-50 dark:bg-[#050a14] text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-[#6e7b91] border border-slate-300 dark:border-[#1c2a44] rounded-2xl focus:outline-none focus:ring-2 focus:ring-[#05b97c] focus:border-transparent transition-shadow"
            />
            <div className="absolute right-2 flex items-center gap-1">
              {urlValue && (
                <button
                  type="button"
                  onClick={() => setUrlValue('')}
                  aria-label="Effacer le lien"
                  className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-white/[0.06] transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={handlePaste}
                className="min-h-[38px] px-3.5 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-gray-200 bg-slate-200/80 dark:bg-[#141f36] hover:bg-slate-300 dark:hover:bg-[#1b2946] border border-slate-300/60 dark:border-[#1c2a44] rounded-xl transition-colors"
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                <span>Coller</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="submit"
              disabled={submittingBg || !urlValue.trim()}
              className="min-h-[50px] px-5 inline-flex items-center justify-center gap-2 text-sm font-bold text-[#02130e] bg-[#05b97c] hover:bg-emerald-400 active:scale-[0.99] disabled:opacity-50 rounded-2xl transition-all whitespace-nowrap"
            >
              {submittingBg ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Démarrage...</span>
                </>
              ) : (
                <>
                  <Zap className="w-4 h-4" />
                  <span>Télécharger</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleManualExtract}
              disabled={extracting || !urlValue.trim()}
              className="min-h-[50px] px-5 inline-flex items-center justify-center gap-2 text-sm font-semibold text-slate-900 dark:text-white bg-slate-100 dark:bg-[#141f36] hover:bg-slate-200 dark:hover:bg-[#1b2946] border border-slate-200 dark:border-[#1c2a44] active:scale-[0.99] disabled:opacity-50 rounded-2xl transition-all whitespace-nowrap"
            >
              {extracting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-[#05b97c]" />
                  <span>Analyse...</span>
                </>
              ) : (
                <>
                  <Layers className="w-4 h-4 text-[#05b97c]" />
                  <span>Choisir la qualité</span>
                </>
              )}
            </button>
          </div>
        </form>
      </section>

      {noticeText && (
        <div className="p-4 bg-[#05b97c]/10 border border-[#05b97c]/30 rounded-2xl flex items-center gap-3 text-sm text-[#049b68] dark:text-emerald-300">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{noticeText}</span>
        </div>
      )}

      {errorText && (
        <div className="p-4 bg-amber-500/10 border border-amber-500/35 rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-amber-700 dark:text-amber-300">
          <div className="flex items-start gap-3 min-w-0">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
            <span className="leading-relaxed">{errorText}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
            {showServerSettingsShortcut && (
              <button
                type="button"
                onClick={onOpenServerSettings}
                className="min-h-[36px] px-3 inline-flex items-center gap-1.5 text-xs font-bold text-[#02130e] bg-[#05b97c] hover:bg-emerald-400 rounded-xl transition-colors whitespace-nowrap"
              >
                <Server className="w-3.5 h-3.5" />
                <span>Configurer le serveur</span>
              </button>
            )}
            <button
              type="button"
              onClick={onDismissError}
              aria-label="Fermer l'alerte"
              className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-xl hover:bg-amber-500/15 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {liveJobs.length > 0 && (
        <section className="space-y-3" aria-label="Téléchargements actifs">
          {liveJobs.map((job) => {
            const isServerBusy =
              job.status === 'analyzing' ||
              job.status === 'queued' ||
              job.status === 'downloading' ||
              job.status === 'processing';
            const isCachingNow = cachingJobIds.has(job.id);
            const isCached = cachedIds.has(job.id);
            const isDone =
              (job.status === 'cached' && isCached) ||
              (job.status === 'cached' && deviceSavedIds.has(job.id));
            const canPlay =
              (job.status === 'ready' || job.status === 'cached') &&
              Boolean(job.hasServerFile || isCached);
            const isError = job.status === 'error';
            const serverPct = Math.max(4, Math.min(100, Math.round(job.progress || 0)));
            const unifiedPct = isDone || canPlay ? 100 : isServerBusy ? serverPct : 0;
            const statusText = isError
              ? job.error || 'Échec du téléchargement'
              : isDone
                ? 'Terminé · Cache 30 j'
                : canPlay
                  ? 'Prêt'
                  : job.activeStage || 'Téléchargement...';

            return (
              <div
                key={job.id}
                className="bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] rounded-[24px] p-4 sm:p-5 space-y-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <h3 className="font-display text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate">
                      {job.title || job.filename}
                    </h3>
                    <p
                      className={`text-xs font-medium flex items-center gap-1.5 ${
                        isError
                          ? 'text-amber-500'
                          : isDone || canPlay
                            ? 'text-[#049b68] dark:text-[#05b97c]'
                            : 'text-slate-600 dark:text-[#8b97ad]'
                      }`}
                    >
                      {isServerBusy && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#05b97c] shrink-0" />
                      )}
                      {(isDone || canPlay) && !isServerBusy && (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span className="truncate">{statusText}</span>
                    </p>
                  </div>

                  <span className="font-mono text-xs font-bold tabular-nums text-slate-700 dark:text-gray-200 shrink-0">
                    {isError ? 'Échec' : `${unifiedPct}%`}
                  </span>
                </div>

                {!isError && (
                  <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-[#141f36] overflow-hidden">
                    <div
                      className="h-full bg-[#05b97c] transition-all duration-300 rounded-full"
                      style={{ width: `${unifiedPct}%` }}
                    />
                  </div>
                )}

                {canPlay && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => handleOpenPlay(job)}
                      className="min-h-[40px] px-4 inline-flex items-center gap-1.5 text-xs font-bold text-[#02130e] bg-[#05b97c] hover:bg-emerald-400 rounded-xl transition-colors"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span>Lire</span>
                    </button>
                    {isCached && (
                      <button
                        type="button"
                        onClick={() => void handleManualSaveFromCache(job)}
                        className="min-h-[40px] px-3.5 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-gray-200 bg-slate-100 dark:bg-[#141f36] hover:bg-slate-200 dark:hover:bg-[#1b2946] border border-slate-200 dark:border-[#1c2a44] rounded-xl transition-colors"
                      >
                        {isCachingNow ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#05b97c]" />
                        ) : (
                          <Download className="w-3.5 h-3.5 text-[#05b97c]" />
                        )}
                        <span>Enregistrer</span>
                      </button>
                    )}
                    {isCached && (
                      <button
                        type="button"
                        onClick={onOpenCacheTab}
                        className="min-h-[40px] px-3.5 inline-flex items-center gap-1.5 text-xs font-semibold text-[#049b68] dark:text-[#05b97c] bg-[#05b97c]/10 hover:bg-[#05b97c]/15 rounded-xl transition-colors"
                      >
                        <Film className="w-3.5 h-3.5" />
                        <span>Cache local</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      {extracting && (
        <section className="bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] rounded-[28px] p-5 sm:p-6 space-y-4">
          <div className="flex items-center gap-3 text-sm font-medium text-slate-700 dark:text-gray-200">
            <Loader2 className="w-4 h-4 animate-spin text-[#05b97c]" />
            <span>Analyse parallèle et détection des flux disponibles...</span>
          </div>
          <div className="space-y-2.5 animate-pulse">
            <div className="h-12 bg-slate-100 dark:bg-[#141f36] rounded-xl w-full" />
            <div className="h-12 bg-slate-100 dark:bg-[#141f36] rounded-xl w-full" />
            <div className="h-12 bg-slate-100 dark:bg-[#141f36] rounded-xl w-4/5" />
          </div>
        </section>
      )}

      {!extracting && extraction && (
        <section className="bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] rounded-[28px] overflow-hidden">
          <div className="p-5 sm:p-6 border-b border-slate-200 dark:border-[#1c2a44] flex flex-col md:flex-row gap-5">
            <div className="w-full md:w-64 aspect-video shrink-0 rounded-2xl overflow-hidden bg-slate-100 dark:bg-[#050a14] border border-slate-200 dark:border-[#1c2a44] flex items-center justify-center relative">
              {extraction.thumbnailUrl && !thumbFailed ? (
                <img
                  src={resolveApiUrl(`/api/thumb-proxy?url=${encodeURIComponent(extraction.thumbnailUrl)}`)}
                  alt={extraction.title}
                  referrerPolicy="no-referrer"
                  onError={() => setThumbFailed(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="flex flex-col items-center gap-2 text-slate-400 dark:text-slate-600">
                  <Film className="w-7 h-7" />
                  <span className="text-xs font-medium">Aperçu média</span>
                </div>
              )}
              {extraction.durationSeconds ? (
                <span className="absolute bottom-2.5 left-2.5 px-2.5 py-1 rounded-lg bg-[#02060d]/85 text-white font-mono text-[11px] tabular-nums">
                  {formatDuration(extraction.durationSeconds)}
                </span>
              ) : null}
            </div>

            <div className="flex-1 min-w-0 space-y-2.5">
              <h2 className="font-display text-lg sm:text-xl font-bold text-slate-900 dark:text-white text-balance">
                {extraction.title}
              </h2>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-[#8b97ad] font-mono tabular-nums">
                <span>{extraction.platform || 'Source Web'}</span>
                {extraction.uploader && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{extraction.uploader}</span>
                  </>
                )}
                {extraction.durationSeconds ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{formatDuration(extraction.durationSeconds)}</span>
                  </>
                ) : null}
              </div>

              {extraction.aiConsensus && (
                <p className="text-xs sm:text-sm text-slate-600 dark:text-[#cfd8e6] leading-relaxed">
                  {extraction.aiConsensus}
                </p>
              )}

              <button
                type="button"
                onClick={() => setShowTrace((v) => !v)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#049b68] dark:text-[#05b97c] hover:underline pt-1"
              >
                <span>Journal d’extraction ({extraction.trace.length} étapes)</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform ${showTrace ? 'rotate-180' : ''}`}
                />
              </button>
            </div>
          </div>

          {showTrace && (
            <div className="px-5 sm:px-6 py-3 bg-slate-50 dark:bg-[#050a14] border-b border-slate-200 dark:border-[#1c2a44] divide-y divide-slate-200/70 dark:divide-[#1c2a44]">
              {extraction.trace.map((step, i) => (
                <div key={`${step.engine}-${i}`} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono font-semibold text-[#05b97c] shrink-0">
                      {step.engine}
                    </span>
                    <span className="text-slate-600 dark:text-[#8b97ad] truncate">{step.detail}</span>
                  </div>
                  <span className="font-mono tabular-nums text-slate-500 shrink-0">
                    {step.durationMs} ms
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="px-5 sm:px-6 py-3.5 border-b border-slate-200 dark:border-[#1c2a44] flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 dark:bg-[#050a14] border border-slate-200 dark:border-[#1c2a44] rounded-xl overflow-x-auto max-w-full">
              {(
                [
                  ['all', 'Tous'],
                  ['video', 'Vidéo'],
                  ['audio', 'Audio'],
                  ['manifest', 'HLS / DASH'],
                ] as Array<[FormatFilter, string]>
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setFilter(id)}
                  className={`min-h-[34px] px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                    filter === id
                      ? 'bg-[#05b97c] text-[#02130e]'
                      : 'text-slate-600 dark:text-[#8b97ad] hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-[#8b97ad]">
              {filteredFormats.length} flux disponible{filteredFormats.length > 1 ? 's' : ''}
            </span>
          </div>

          <div className="md:hidden divide-y divide-slate-200 dark:divide-[#1c2a44]">
            {filteredFormats.map((fmt, idx) => (
              <div key={`${fmt.id}::${idx}`} className="p-4 space-y-3">
                <div className="flex items-start gap-2.5">
                  {fmt.hasVideo ? (
                    <Film className="w-4 h-4 text-[#05b97c] shrink-0 mt-0.5" />
                  ) : (
                    <Music className="w-4 h-4 text-[#05b97c] shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-slate-900 dark:text-white leading-snug">
                      {fmt.label}
                    </p>
                    <p className="mt-1 text-xs font-mono tabular-nums text-slate-500 dark:text-[#8b97ad]">
                      {[fmt.ext.toUpperCase(), fmt.resolution, fmt.method, formatBytes(fmt.filesizeBytes)]
                        .filter((v) => v && v !== '—')
                        .join(' · ')}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onStartDownload(fmt)}
                  className="w-full min-h-[44px] px-4 inline-flex items-center justify-center gap-2 text-xs font-bold text-[#02130e] bg-[#05b97c] hover:bg-emerald-400 rounded-xl transition-colors"
                >
                  <Download className="w-4 h-4" />
                  <span>Télécharger</span>
                </button>
              </div>
            ))}
          </div>

          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-[#1c2a44] text-xs font-medium text-slate-500 dark:text-[#8b97ad] bg-slate-50/70 dark:bg-[#050a14]/70">
                  <th className="py-3 px-6">Qualité / Flux</th>
                  <th className="py-3 px-4">Format</th>
                  <th className="py-3 px-4">Détails</th>
                  <th className="py-3 px-4">Source</th>
                  <th className="py-3 px-4 text-right">Taille</th>
                  <th className="py-3 px-6 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-[#1c2a44] text-sm">
                {filteredFormats.map((fmt, idx) => (
                  <tr key={`${fmt.id}::${idx}`} className="hover:bg-slate-50 dark:hover:bg-white/[0.02] transition-colors">
                    <td className="py-3.5 px-6 font-medium text-slate-900 dark:text-white">
                      <div className="flex items-center gap-2.5">
                        {fmt.hasVideo ? (
                          <Film className="w-4 h-4 text-[#05b97c] shrink-0" />
                        ) : (
                          <Music className="w-4 h-4 text-[#05b97c] shrink-0" />
                        )}
                        <span className="truncate max-w-[260px]">{fmt.label}</span>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-700 dark:text-gray-300 uppercase whitespace-nowrap">
                      {fmt.ext}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs tabular-nums text-slate-500 dark:text-[#8b97ad] whitespace-nowrap">
                      {[fmt.resolution, fmt.vcodec?.split('.')[0], fmt.bitrateKbps ? `${fmt.bitrateKbps} kbps` : undefined]
                        .filter(Boolean)
                        .join(' · ') || 'Standard'}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-[#05b97c] whitespace-nowrap">
                      {fmt.method}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs tabular-nums text-right text-slate-700 dark:text-gray-300 whitespace-nowrap">
                      {formatBytes(fmt.filesizeBytes)}
                    </td>
                    <td className="py-3.5 px-6 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onStartDownload(fmt)}
                        className="min-h-[38px] inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-bold text-[#02130e] bg-[#05b97c] hover:bg-emerald-400 rounded-xl transition-colors whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Télécharger</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <FullscreenVideoPlayer
        open={fsOpen}
        playlist={fsPlaylist}
        currentIndex={fsIndex}
        onClose={() => setFsOpen(false)}
        onSelectIndex={(nextIdx) => setFsIndex(nextIdx)}
        onResolveSrc={async (item) => {
          const found = playableLiveJobs.find((j) => j.id === item.id);
          if (found?.hasServerFile) {
            return resolveApiUrl(`/api/jobs/${encodeURIComponent(found.id)}/file?session=${encodeURIComponent(sessionId)}&inline=1`);
          }
          const rec = await getCachedMediaRecord(item.id).catch(() => null);
          return rec ? URL.createObjectURL(rec.blob) : undefined;
        }}
        onShare={(item) => {
          const found = playableLiveJobs.find((j) => j.id === item.id);
          if (!found) return;
          void (async () => {
            const rec = cachedIds.has(found.id) ? await getCachedMediaRecord(found.id).catch(() => null) : null;
            await shareCachedFileOrLink({
              blob: rec?.blob,
              filename: found.filename,
              mimeType: rec?.item.mimeType,
              fallbackUrl: found.sourceUrl,
              title: found.title || found.filename,
            }).catch(() => {});
          })();
        }}
      />
    </div>
  );
}
