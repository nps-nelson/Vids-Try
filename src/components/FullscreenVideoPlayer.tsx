import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Star } from 'lucide-react';
import { formatDuration } from '../types';

export interface PlayableVideoItem {
  id: string;
  title: string;
  src?: string;
  poster?: string;
  shareUrl?: string;
  isAudio?: boolean;
  durationSeconds?: number;
}

interface FullscreenVideoPlayerProps {
  open: boolean;
  playlist: PlayableVideoItem[];
  currentIndex: number;
  onClose: () => void;
  onSelectIndex: (nextIndex: number) => void;
  onResolveSrc?: (item: PlayableVideoItem) => Promise<string | undefined>;
  onShare?: (item: PlayableVideoItem) => void;
}

export function FullscreenVideoPlayer({
  open,
  playlist,
  currentIndex,
  onClose,
  onSelectIndex,
  onResolveSrc,
  onShare,
}: FullscreenVideoPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hideTimerRef = useRef<number | null>(null);

  const [resolvedSrc, setResolvedSrc] = useState<string>('');
  const [loadingSrc, setLoadingSrc] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [controlsHidden, setControlsHidden] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [seeking, setSeeking] = useState(false);
  const [seekPct, setSeekPct] = useState(0);
  const [favorites, setFavorites] = useState<Record<string, boolean>>({});

  const currentItem = playlist[currentIndex] || null;

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const pokeControls = useCallback(
    (isCurrentlyPlaying?: boolean) => {
      setControlsHidden(false);
      clearHideTimer();
      const shouldAutoHide =
        typeof isCurrentlyPlaying === 'boolean' ? isCurrentlyPlaying : playing;
      if (shouldAutoHide) {
        hideTimerRef.current = window.setTimeout(() => {
          setControlsHidden(true);
        }, 3000);
      }
    },
    [clearHideTimer, playing]
  );

  useEffect(() => {
    if (!open || !currentItem) {
      clearHideTimer();
      return;
    }

    let cancelled = false;
    setCurrentTime(0);
    setDuration(currentItem.durationSeconds || 0);
    setSeekPct(0);
    setControlsHidden(false);

    const loadItem = async () => {
      let src = currentItem.src || '';
      if (!src && onResolveSrc) {
        setLoadingSrc(true);
        try {
          src = (await onResolveSrc(currentItem)) || '';
        } finally {
          if (!cancelled) setLoadingSrc(false);
        }
      }
      if (!cancelled) {
        setResolvedSrc(src);
      }
    };

    void loadItem();

    return () => {
      cancelled = true;
    };
  }, [open, currentItem, onResolveSrc, clearHideTimer]);

  useEffect(() => {
    if (!open || !resolvedSrc || !videoRef.current) return;
    const v = videoRef.current;
    v.load();
    v.play().catch(() => {});
  }, [open, resolvedSrc]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open || !currentItem) return null;

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => {});
      pokeControls(true);
    } else {
      v.pause();
      pokeControls(false);
    }
  };

  const handleStep = (deltaSec: number) => {
    const v = videoRef.current;
    if (!v) return;
    const maxD = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : duration;
    const next = Math.max(0, Math.min(maxD || v.currentTime + deltaSec, v.currentTime + deltaSec));
    v.currentTime = next;
    setCurrentTime(next);
    if (maxD > 0) setSeekPct((next / maxD) * 100);
    pokeControls();
  };

  const handlePrev = () => {
    const v = videoRef.current;
    if (v && v.currentTime > 3) {
      v.currentTime = 0;
      setCurrentTime(0);
      setSeekPct(0);
      pokeControls();
      return;
    }
    if (playlist.length > 0) {
      const prevIdx = (currentIndex - 1 + playlist.length) % playlist.length;
      onSelectIndex(prevIdx);
    }
  };

  const handleNext = () => {
    if (playlist.length > 0) {
      const nextIdx = (currentIndex + 1) % playlist.length;
      onSelectIndex(nextIdx);
    }
  };

  const isFav = Boolean(favorites[currentItem.id]);
  const pct = seeking ? seekPct : duration > 0 ? (currentTime / duration) * 100 : 0;

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 z-50 bg-black select-none"
      role="dialog"
      aria-modal="true"
      aria-label={`Lecteur plein écran : ${currentItem.title}`}
      onClick={() => {
        if (controlsHidden) {
          pokeControls();
        }
      }}
    >
      {currentItem.isAudio ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center p-6 bg-gradient-to-b from-[#0b1a2e] to-[#050a14]">
          <div className="w-24 h-24 rounded-full bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center mb-4">
            <span className="text-emerald-400 font-mono font-bold text-lg">AUDIO</span>
          </div>
          <p className="text-white font-semibold text-center max-w-md line-clamp-2">
            {currentItem.title}
          </p>
          <audio
            ref={videoRef as unknown as React.RefObject<HTMLAudioElement>}
            src={resolvedSrc || undefined}
            preload="auto"
            onPlay={() => {
              setPlaying(true);
              pokeControls(true);
            }}
            onPause={() => {
              setPlaying(false);
              pokeControls(false);
            }}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) setDuration(d);
            }}
            onTimeUpdate={(e) => {
              if (seeking) return;
              const t = e.currentTarget.currentTime;
              const d = e.currentTarget.duration;
              setCurrentTime(t);
              if (Number.isFinite(d) && d > 0) setDuration(d);
            }}
            onEnded={() => {
              setPlaying(false);
              if (playlist.length > 1) handleNext();
              else pokeControls(false);
            }}
          />
        </div>
      ) : (
        <video
          ref={videoRef}
          src={resolvedSrc || undefined}
          poster={currentItem.poster}
          playsInline
          preload="auto"
          className="absolute inset-0 w-full h-full object-contain bg-black"
          onPlay={() => {
            setPlaying(true);
            pokeControls(true);
          }}
          onPause={() => {
            setPlaying(false);
            pokeControls(false);
          }}
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setDuration(d);
          }}
          onTimeUpdate={(e) => {
            if (seeking) return;
            const t = e.currentTarget.currentTime;
            const d = e.currentTarget.duration;
            setCurrentTime(t);
            if (Number.isFinite(d) && d > 0) setDuration(d);
          }}
          onEnded={() => {
            setPlaying(false);
            if (playlist.length > 1) handleNext();
            else pokeControls(false);
          }}
        />
      )}

      {loadingSrc && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/50 pointer-events-none">
          <Loader2 className="w-10 h-10 text-emerald-400 animate-spin" />
        </div>
      )}

      <div
        onClick={(e) => {
          const target = e.target as HTMLElement;
          if (target.closest('button') || target.closest('input')) return;
          setControlsHidden((prev) => {
            if (prev) {
              pokeControls();
              return false;
            }
            return true;
          });
        }}
        className={`absolute inset-0 flex flex-col justify-between bg-gradient-to-b from-black/60 via-transparent to-black/75 transition-opacity duration-200 ${
          controlsHidden ? 'opacity-0 pointer-events-none' : 'opacity-100'
        }`}
      >
        <div className="flex items-center gap-2 px-3.5 pt-4 sm:px-6 sm:pt-5">
          <button
            type="button"
            onClick={onClose}
            aria-label="Retour"
            className="w-11 h-11 rounded-full flex items-center justify-center text-white active:bg-white/15 hover:bg-white/10 transition-colors"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-6 h-6">
              <path d="M19 12H5m6-6-6 6 6 6" />
            </svg>
          </button>

          <span className="flex-1 text-[15px] font-semibold text-white truncate px-1">
            {currentItem.title}
          </span>

          {onShare && (
            <button
              type="button"
              onClick={() => onShare(currentItem)}
              aria-label="Partager"
              className="w-11 h-11 rounded-full flex items-center justify-center text-white active:bg-white/15 hover:bg-white/10 transition-colors"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-6 h-6">
                <circle cx="18" cy="5" r="3" />
                <circle cx="6" cy="12" r="3" />
                <circle cx="18" cy="19" r="3" />
                <path d="m8.6 10.5 6.8-4m-6.8 7 6.8 4" />
              </svg>
            </button>
          )}

          <button
            type="button"
            onClick={() =>
              setFavorites((prev) => ({ ...prev, [currentItem.id]: !prev[currentItem.id] }))
            }
            aria-label="Favori"
            className="w-11 h-11 rounded-full flex items-center justify-center active:bg-white/15 hover:bg-white/10 transition-colors"
          >
            <Star
              className={`w-6 h-6 ${isFav ? 'fill-[#ffc83d] text-[#ffc83d]' : 'text-white'}`}
            />
          </button>
        </div>

        <div className="px-4 sm:px-8 pb-7 sm:pb-8">
          <div className="flex items-center gap-3 text-sm font-mono tabular-nums text-white">
            <span className="w-12 text-left">
              {formatDuration(currentTime) === '—' ? '00:00' : formatDuration(currentTime)}
            </span>
            <input
              type="range"
              min={0}
              max={1000}
              value={Math.round(pct * 10)}
              onChange={(e) => {
                setSeeking(true);
                const val = Number(e.target.value) / 10;
                setSeekPct(val);
                if (duration > 0) {
                  setCurrentTime((duration * val) / 100);
                }
                pokeControls();
              }}
              onMouseUp={(e) => {
                const val = Number((e.target as HTMLInputElement).value) / 1000;
                if (videoRef.current && duration > 0) {
                  videoRef.current.currentTime = duration * val;
                }
                setSeeking(false);
              }}
              onTouchEnd={(e) => {
                const val = Number((e.target as HTMLInputElement).value) / 1000;
                if (videoRef.current && duration > 0) {
                  videoRef.current.currentTime = duration * val;
                }
                setSeeking(false);
              }}
              className="flex-1 h-7 accent-[#05b97c] cursor-pointer"
              aria-label="Position de lecture"
            />
            <span className="w-12 text-right">
              {formatDuration(duration) === '—' ? '00:00' : formatDuration(duration)}
            </span>
          </div>

          <div className="flex items-center justify-between max-w-lg mx-auto mt-3.5">
            <button
              type="button"
              onClick={() => handleStep(-10)}
              aria-label="Reculer de 10 secondes"
              className="w-14 h-14 rounded-full flex items-center justify-center text-white active:bg-white/15 hover:bg-white/10 transition-colors"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="w-9 h-9">
                <path d="M4 12a8 8 0 1 0 2.6-5.9M4 4v4h4" />
                <text x="12" y="15.5" textAnchor="middle" fontSize="7.5" fontWeight="700" fill="#fff" stroke="none">
                  10
                </text>
              </svg>
            </button>

            <button
              type="button"
              onClick={handlePrev}
              aria-label="Vidéo précédente"
              className="w-14 h-14 rounded-full flex items-center justify-center text-white active:bg-white/15 hover:bg-white/10 transition-colors"
            >
              <svg viewBox="0 0 24 24" fill="#fff" className="w-9 h-9">
                <path d="M6 5h2v14H6zM20 5v14L9.5 12z" />
              </svg>
            </button>

            <button
              type="button"
              onClick={togglePlay}
              aria-label="Lecture / pause"
              className="w-[74px] h-[74px] rounded-full bg-[#eceef3] active:bg-white text-[#111] flex items-center justify-center shadow-2xl transition-transform active:scale-95"
            >
              {playing ? (
                <svg viewBox="0 0 24 24" fill="#111" className="w-9 h-9">
                  <path d="M6 4h4v16H6zM14 4h4v16h-4z" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" fill="#111" className="w-9 h-9 ml-1">
                  <path d="M7 4.5v15l12-7.5z" />
                </svg>
              )}
            </button>

            <button
              type="button"
              onClick={handleNext}
              aria-label="Vidéo suivante"
              className="w-14 h-14 rounded-full flex items-center justify-center text-white active:bg-white/15 hover:bg-white/10 transition-colors"
            >
              <svg viewBox="0 0 24 24" fill="#fff" className="w-9 h-9">
                <path d="M16 5h2v14h-2zM4 5v14l10.5-7z" />
              </svg>
            </button>

            <button
              type="button"
              onClick={() => handleStep(10)}
              aria-label="Avancer de 10 secondes"
              className="w-14 h-14 rounded-full flex items-center justify-center text-white active:bg-white/15 hover:bg-white/10 transition-colors"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="w-9 h-9">
                <path d="M20 12a8 8 0 1 1-2.6-5.9M20 4v4h-4" />
                <text x="12" y="15.5" textAnchor="middle" fontSize="7.5" fontWeight="700" fill="#fff" stroke="none">
                  10
                </text>
              </svg>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
