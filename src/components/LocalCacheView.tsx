import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Download,
  Film,
  HardDrive,
  Maximize2,
  Music,
  RefreshCw,
  Search,
  Share2,
  Trash2,
} from 'lucide-react';
import { formatBytes, formatDuration, type CachedMediaItem } from '../types';
import { saveBlobToDevice } from '../utils/deviceSave';
import {
  getCachedMediaRecord,
  getRemainingCacheDays,
  LOCAL_CACHE_TTL_DAYS,
} from '../utils/localCache';
import { shareCachedFileOrLink } from '../utils/shareMedia';
import { ConfirmModal } from './ConfirmModal';
import { FullscreenVideoPlayer, type PlayableVideoItem } from './FullscreenVideoPlayer';

interface LocalCacheViewProps {
  items: CachedMediaItem[];
  loading: boolean;
  onRefresh: () => Promise<void>;
  onDeleteItem: (id: string) => Promise<void>;
  onClearAll: () => Promise<void>;
  onSwitchToExtractor: () => void;
}

function isAudioExt(ext?: string): boolean {
  const clean = (ext || '').replace('.', '').toLowerCase();
  return clean === 'mp3' || clean === 'm4a' || clean === 'aac' || clean === 'ogg' || clean === 'wav';
}

export function LocalCacheView({
  items,
  loading,
  onRefresh,
  onDeleteItem,
  onClearAll,
  onSwitchToExtractor,
}: LocalCacheViewProps) {
  const [search, setSearch] = useState('');
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [mediaObjectUrls, setMediaObjectUrls] = useState<Record<string, string>>({});
  const [thumbObjectUrls, setThumbObjectUrls] = useState<Record<string, string>>({});
  const [inlineProgress, setInlineProgress] = useState<Record<string, { cur: number; dur: number }>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [confirmDeleteItem, setConfirmDeleteItem] = useState<CachedMediaItem | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [fsOpen, setFsOpen] = useState(false);
  const [fsIndex, setFsIndex] = useState(0);

  const createdUrlsRef = useRef<string[]>([]);
  const videoRefs = useRef<Record<string, HTMLVideoElement | null>>({});

  useEffect(() => {
    return () => {
      for (const u of createdUrlsRef.current) {
        URL.revokeObjectURL(u);
      }
      createdUrlsRef.current = [];
    };
  }, []);

  // Load local thumbnail Object URLs from IndexedDB when items change
  useEffect(() => {
    let cancelled = false;
    const loadThumbs = async () => {
      for (const item of items) {
        if (!item.hasThumbnail || thumbObjectUrls[item.id]) continue;
        try {
          const rec = await getCachedMediaRecord(item.id);
          if (!cancelled && rec?.thumbBlob) {
            const url = URL.createObjectURL(rec.thumbBlob);
            createdUrlsRef.current.push(url);
            setThumbObjectUrls((prev) => ({ ...prev, [item.id]: url }));
          }
        } catch {
          // ignore
        }
      }
    };
    void loadThumbs();
    return () => {
      cancelled = true;
    };
  }, [items, thumbObjectUrls]);

  const totalSize = useMemo(
    () => items.reduce((sum, item) => sum + (item.size || 0), 0),
    [items]
  );

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.filename.toLowerCase().includes(q) ||
        (item.platform || '').toLowerCase().includes(q) ||
        item.sourceUrl.toLowerCase().includes(q)
    );
  }, [items, search]);

  const ensureMediaObjectUrl = async (id: string): Promise<string> => {
    if (mediaObjectUrls[id]) return mediaObjectUrls[id];
    const rec = await getCachedMediaRecord(id);
    if (!rec) {
      throw new Error('Fichier introuvable ou expiré dans le cache local.');
    }
    const url = URL.createObjectURL(rec.blob);
    createdUrlsRef.current.push(url);
    setMediaObjectUrls((prev) => ({ ...prev, [id]: url }));
    return url;
  };

  const fsPlaylist: PlayableVideoItem[] = useMemo(
    () =>
      filteredItems.map((item) => ({
        id: item.id,
        title: item.title || item.filename,
        src: mediaObjectUrls[item.id],
        poster: thumbObjectUrls[item.id],
        shareUrl: item.sourceUrl,
        isAudio: isAudioExt(item.ext),
        durationSeconds: item.durationSeconds,
      })),
    [filteredItems, mediaObjectUrls, thumbObjectUrls]
  );

  const handleTogglePlay = async (item: CachedMediaItem) => {
    if (playingId === item.id) {
      videoRefs.current[item.id]?.pause();
      setPlayingId(null);
      return;
    }
    setActionError(null);
    try {
      await ensureMediaObjectUrl(item.id);
      setPlayingId(item.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Lecture locale impossible.');
    }
  };

  const handleOpenFullscreen = async (item: CachedMediaItem) => {
    const idx = filteredItems.findIndex((i) => i.id === item.id);
    if (idx < 0) return;
    if (playingId === item.id) {
      videoRefs.current[item.id]?.pause();
      setPlayingId(null);
    }
    setFsIndex(idx);
    setFsOpen(true);
  };

  const handleSaveToDownloads = async (item: CachedMediaItem) => {
    setActionError(null);
    try {
      const rec = await getCachedMediaRecord(item.id);
      if (!rec) {
        throw new Error('Ce média a expiré du cache local.');
      }
      saveBlobToDevice(rec.blob, item.filename);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Enregistrement impossible.');
    }
  };

  const handleShare = async (item: CachedMediaItem) => {
    setActionError(null);
    try {
      const rec = await getCachedMediaRecord(item.id);
      await shareCachedFileOrLink({
        blob: rec?.blob,
        filename: item.filename,
        mimeType: item.mimeType,
        fallbackUrl: item.sourceUrl,
        title: item.title || item.filename,
      });
      setCopiedId(item.id);
      setTimeout(() => setCopiedId((prev) => (prev === item.id ? null : prev)), 2500);
    } catch {
      // ignore clipboard/share cancellation
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteItem) return;
    setDeleting(true);
    try {
      if (playingId === confirmDeleteItem.id) setPlayingId(null);
      await onDeleteItem(confirmDeleteItem.id);
      setConfirmDeleteItem(null);
    } finally {
      setDeleting(false);
    }
  };

  const handleConfirmClearAll = async () => {
    setDeleting(true);
    try {
      setPlayingId(null);
      await onClearAll();
      setConfirmClearAll(false);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-0.5">
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-900 dark:text-white">
            Cache local
          </h1>
          <p className="text-xs font-mono text-slate-500 dark:text-[#8b97ad]">
            Rétention automatique : {LOCAL_CACHE_TTL_DAYS} jours
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void onRefresh()}
            disabled={loading}
            className="min-h-[42px] px-3.5 inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-gray-200 bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] hover:bg-slate-100 dark:hover:bg-[#141f36] rounded-xl transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-[#05b97c]' : ''}`} />
            <span>Actualiser</span>
          </button>

          {items.length > 0 && (
            <button
              type="button"
              onClick={() => setConfirmClearAll(true)}
              className="min-h-[42px] px-3.5 inline-flex items-center gap-2 text-xs font-semibold text-red-600 dark:text-red-400 bg-red-500/10 hover:bg-red-500/15 border border-red-500/25 rounded-xl transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-4 h-4" />
              <span>Vider le cache</span>
            </button>
          )}
        </div>
      </div>

      {/* Summary metrics strip */}
      <section className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-[#1c2a44] bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] rounded-2xl overflow-hidden">
        <div className="px-5 py-4 flex items-center justify-between gap-3">
          <span className="text-xs font-medium text-slate-500 dark:text-[#8b97ad]">Médias en cache</span>
          <span className="font-mono text-base font-bold text-slate-900 dark:text-white tabular-nums">
            {items.length}
          </span>
        </div>
        <div className="px-5 py-4 flex items-center justify-between gap-3">
          <span className="text-xs font-medium text-slate-500 dark:text-[#8b97ad]">Espace occupé</span>
          <span className="font-mono text-base font-bold text-[#05b97c] tabular-nums">
            {formatBytes(totalSize)}
          </span>
        </div>
        <div className="px-5 py-4 flex items-center justify-between gap-3">
          <span className="text-xs font-medium text-slate-500 dark:text-[#8b97ad]">Durée de vie</span>
          <span className="font-mono text-sm font-semibold text-slate-700 dark:text-gray-200 tabular-nums">
            {LOCAL_CACHE_TTL_DAYS} jours max
          </span>
        </div>
      </section>

      {items.length > 0 && (
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Rechercher dans le cache local..."
            className="w-full h-11 pl-10 pr-4 text-sm bg-white dark:bg-[#0c1424] text-slate-900 dark:text-white placeholder:text-slate-400 border border-slate-200 dark:border-[#1c2a44] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#05b97c]"
          />
        </div>
      )}

      {actionError && (
        <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-700 dark:text-amber-300 flex items-center justify-between gap-3">
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="font-semibold hover:underline shrink-0"
          >
            Fermer
          </button>
        </div>
      )}

      {filteredItems.length === 0 ? (
        <div className="bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] rounded-[28px] p-10 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-[#05b97c]/12 text-[#05b97c] mx-auto flex items-center justify-center">
            <HardDrive className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <p className="font-display text-lg font-bold text-slate-900 dark:text-white">
              {items.length === 0 ? 'Cache local vide' : 'Aucun résultat'}
            </p>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-[#8b97ad] max-w-md mx-auto">
              {items.length === 0
                ? `Les médias téléchargés sont conservés localement pendant ${LOCAL_CACHE_TTL_DAYS} jours.`
                : 'Aucun média trouvé.'}
            </p>
          </div>
          {items.length === 0 && (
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
          {filteredItems.map((item) => {
            const isPlaying = playingId === item.id;
            const isAudio = isAudioExt(item.ext);
            const mediaSrc = mediaObjectUrls[item.id];
            const thumbSrc = thumbObjectUrls[item.id];
            const prog = inlineProgress[item.id];
            const expiry = getRemainingCacheDays(item.expiresAt);
            const playbackPct =
              isPlaying && prog && prog.dur > 0 ? Math.min(100, (prog.cur / prog.dur) * 100) : 100;
            const durationBadge =
              isPlaying && prog && prog.dur > 0
                ? `${formatDuration(prog.cur)} / ${formatDuration(prog.dur)}`
                : item.durationSeconds
                  ? formatDuration(item.durationSeconds)
                  : item.ext.toUpperCase();

            return (
              <article
                key={item.id}
                className="bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] rounded-3xl p-4 flex flex-col"
              >
                <div
                  onClick={() => {
                    if (!isAudio) void handleTogglePlay(item);
                  }}
                  className="relative w-full aspect-video rounded-2xl overflow-hidden bg-[#02060d] ring-1 ring-slate-200 dark:ring-[#1c2a44] cursor-pointer"
                >
                  {isPlaying && mediaSrc ? (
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
                          src={mediaSrc}
                          onEnded={() => setPlayingId(null)}
                          className="w-full max-w-sm"
                        />
                      </div>
                    ) : (
                      <video
                        ref={(el) => {
                          videoRefs.current[item.id] = el;
                        }}
                        src={mediaSrc}
                        poster={thumbSrc}
                        playsInline
                        autoPlay
                        preload="auto"
                        onTimeUpdate={(e) => {
                          const cur = e.currentTarget.currentTime;
                          const dur = e.currentTarget.duration;
                          if (Number.isFinite(dur) && dur > 0) {
                            setInlineProgress((prev) => ({
                              ...prev,
                              [item.id]: { cur, dur },
                            }));
                          }
                        }}
                        onEnded={() => setPlayingId(null)}
                        className="w-full h-full object-cover bg-black"
                      />
                    )
                  ) : thumbSrc ? (
                    <img
                      src={thumbSrc}
                      alt={item.title || item.filename}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center gap-2 text-slate-400">
                      {isAudio ? <Music className="w-8 h-8" /> : <Film className="w-8 h-8" />}
                      <span className="text-xs font-mono uppercase">{item.ext || 'MP4'}</span>
                    </div>
                  )}

                  {!isPlaying && (
                    <div className="absolute inset-0 bg-gradient-to-b from-[#02060d]/20 to-[#02060d]/60 pointer-events-none" />
                  )}

                  {!isPlaying && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleTogglePlay(item);
                      }}
                      aria-label="Lire depuis le cache local"
                      className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[58px] h-[58px] rounded-full bg-[#05b97c] text-[#02130e] flex items-center justify-center shadow-[0_0_0_8px_rgba(5,185,124,0.18),0_8px_24px_rgba(5,185,124,0.35)] hover:scale-105 transition-transform"
                    >
                      <svg viewBox="0 0 24 24" fill="currentColor" className="w-[24px] h-[24px] ml-0.5">
                        <path d="M7 4.5v15l12-7.5z" />
                      </svg>
                    </button>
                  )}

                  <span className="absolute left-2.5 bottom-3.5 bg-[#02060d]/80 text-white px-2.5 py-1 rounded-lg font-mono text-xs font-medium pointer-events-none tabular-nums">
                    {durationBadge}
                  </span>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleOpenFullscreen(item);
                    }}
                    aria-label="Plein écran"
                    className="absolute right-2.5 bottom-2.5 w-9 h-9 rounded-[10px] bg-[#02060d]/80 hover:bg-[#02060d] text-white flex items-center justify-center transition-colors"
                  >
                    <Maximize2 className="w-4 h-4" />
                  </button>

                  <div className="absolute left-0 right-0 bottom-0 h-1 bg-white/15 pointer-events-none">
                    <div
                      className="h-full bg-[#05b97c] transition-all duration-200"
                      style={{ width: `${playbackPct}%` }}
                    />
                  </div>
                </div>

                {/* 3-Column Action Grid */}
                <div className="grid grid-cols-3 gap-2.5 mt-3.5">
                  <button
                    type="button"
                    onClick={() => void handleShare(item)}
                    aria-label="Partager"
                    title="Partager la vidéo ou le lien"
                    className="h-[48px] rounded-2xl border border-slate-200 dark:border-[#1c2a44] bg-slate-100 dark:bg-[#141f36] hover:bg-slate-200 dark:hover:bg-[#1b2946] active:scale-95 transition-all flex items-center justify-center gap-2 text-xs font-semibold text-slate-800 dark:text-gray-200"
                  >
                    {copiedId === item.id ? (
                      <Check className="w-4 h-4 text-[#05b97c]" />
                    ) : (
                      <Share2 className="w-4 h-4 text-[#05b97c]" />
                    )}
                    <span>{copiedId === item.id ? 'Partagé' : 'Partager'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setConfirmDeleteItem(item)}
                    aria-label="Supprimer du cache"
                    title="Supprimer du cache local"
                    className="h-[48px] rounded-2xl border border-slate-200 dark:border-[#1c2a44] bg-slate-100 dark:bg-[#141f36] hover:bg-red-500/15 hover:border-red-500/30 active:scale-95 transition-all flex items-center justify-center gap-2 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-red-400"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Supprimer</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleSaveToDownloads(item)}
                    aria-label="Enregistrer le fichier"
                    title="Enregistrer le fichier"
                    className="h-[48px] rounded-2xl bg-[#05b97c] hover:bg-emerald-400 active:scale-95 transition-all flex items-center justify-center gap-2 text-xs font-bold text-[#02130e]"
                  >
                    <Download className="w-4 h-4 stroke-[2.3]" />
                    <span>Enregistrer</span>
                  </button>
                </div>

                {/* Title & Clean Unboxed Metadata */}
                <div className="mt-4 space-y-1.5">
                  <h2 className="font-display text-[17px] sm:text-[18px] font-bold tracking-tight text-slate-900 dark:text-[#f4f7fb] leading-snug line-clamp-2 break-words">
                    {item.title || item.filename}
                  </h2>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-mono text-slate-500 dark:text-[#8b97ad] tabular-nums">
                    <span className="truncate max-w-[160px]">{item.platform || 'Local'}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatBytes(item.size)}</span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={`inline-flex items-center gap-1 font-sans font-semibold ${
                        expiry.expiringSoon
                          ? 'text-amber-500'
                          : 'text-[#049b68] dark:text-[#05b97c]'
                      }`}
                    >
                      <Clock className="w-3.5 h-3.5" />
                      <span>{expiry.label}</span>
                    </span>
                  </div>
                </div>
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
        onResolveSrc={async (item) => ensureMediaObjectUrl(item.id)}
        onShare={(item) => {
          const found = filteredItems.find((i) => i.id === item.id);
          if (found) void handleShare(found);
        }}
      />

      <ConfirmModal
        open={Boolean(confirmDeleteItem)}
        title="Supprimer du cache local ?"
        description={
          confirmDeleteItem
            ? `« ${confirmDeleteItem.title || confirmDeleteItem.filename} » sera supprimé du cache local.`
            : ''
        }
        confirmLabel="Supprimer"
        cancelLabel="Annuler"
        destructive
        loading={deleting}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => !deleting && setConfirmDeleteItem(null)}
      />

      <ConfirmModal
        open={confirmClearAll}
        title="Vider tout le cache local ?"
        description="Toutes les vidéos conservées dans le cache de cet appareil seront définitivement supprimées."
        confirmLabel="Tout effacer"
        cancelLabel="Annuler"
        destructive
        loading={deleting}
        onConfirm={() => void handleConfirmClearAll()}
        onCancel={() => !deleting && setConfirmClearAll(false)}
      />
    </div>
  );
}
