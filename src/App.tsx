import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExtractorView } from './components/ExtractorView';
import { JobsView } from './components/JobsView';
import { LocalCacheView } from './components/LocalCacheView';
import { MobileBottomNav } from './components/MobileBottomNav';
import { SettingsView } from './components/SettingsView';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import {
  type AppSettings,
  type CachedMediaItem,
  type DownloadJob,
  type ExtractedFormat,
  type ExtractionResult,
  type GeminiModelOption,
  type ServerCapabilities,
  type WorkspaceTab,
} from './types';
import {
  getApiBaseUrl,
  getLocalSessionId,
  getSessionHeaders,
  isAuthProxyUrl,
  isNativeApkRuntime,
  parseApiJson,
  resilientFetch,
  resolveApiUrl,
  ServerConfigError,
} from './utils/api';
import { saveBlobToDevice } from './utils/deviceSave';
import {
  clearAllCachedMedia,
  deleteCachedMedia,
  fetchAndCacheJobLocally,
  listCachedMedia,
  LOCAL_CACHE_TTL_MS,
  purgeExpiredLocalCache,
} from './utils/localCache';

const LOCAL_JOBS_KEY = 'vidtry_local_jobs_v1';
const LOCAL_SETTINGS_KEY = 'vidtry_local_settings_v2';

const DEFAULT_SETTINGS: AppSettings = {
  selectedModel: 'gemini-4-hydrogen',
  parallelAiDebate: true,
  autoCacheToPhone: true,
  autoSaveToDevice: true,
  preferredQuality: 'best',
};

const DEFAULT_MODELS: GeminiModelOption[] = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen (par défaut)',
    sdkModel: 'gemini-4-hydrogen',
    paid: false,
    isDefault: true,
    description: 'Modèle principal rapide et équilibré pour l’extraction multi-outils.',
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    sdkModel: 'gemini-4-neon',
    paid: true,
    description: 'Raisonnement avancé pour sources obfusquées et lecteurs imbriqués.',
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    sdkModel: 'gemini-4-carbon',
    paid: true,
    description: 'Analyse approfondie multi-étapes des pages protégées et flux complexes.',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    sdkModel: 'gemini-3.5-flash-lite',
    paid: false,
    description: 'Exécution ultra-rapide à faible latence pour liens directs et HTML.',
  },
  {
    id: 'gemini-flash-latest',
    label: 'Gemini Flash Latest',
    sdkModel: 'gemini-4-hydrogen',
    paid: false,
    description: 'Dernière génération Flash pour l’orchestration parallèle.',
  },
  {
    id: 'gemini-flash-lite-latest',
    label: 'Gemini Flash-Lite Latest',
    sdkModel: 'gemini-3.5-flash-lite',
    paid: false,
    description: 'Dernière génération Flash-Lite optimisée pour la rapidité.',
  },
];

function dedupeJobs(list: DownloadJob[]): DownloadJob[] {
  const map = new Map<string, DownloadJob>();
  for (const job of list) {
    if (!job?.id) continue;
    if (job.totalBytes && job.totalBytes < 4096 && job.status !== 'error') continue;
    const prev = map.get(job.id);
    if (!prev || new Date(job.updatedAt).getTime() >= new Date(prev.updatedAt).getTime()) {
      map.set(job.id, job);
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

function loadLocalSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(LOCAL_SETTINGS_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AppSettings> & { expiresAt?: number };
    if (parsed.expiresAt && parsed.expiresAt <= Date.now()) {
      localStorage.removeItem(LOCAL_SETTINGS_KEY);
      return DEFAULT_SETTINGS;
    }
    return {
      selectedModel: parsed.selectedModel || DEFAULT_SETTINGS.selectedModel,
      parallelAiDebate:
        typeof parsed.parallelAiDebate === 'boolean'
          ? parsed.parallelAiDebate
          : DEFAULT_SETTINGS.parallelAiDebate,
      autoCacheToPhone:
        typeof parsed.autoCacheToPhone === 'boolean'
          ? parsed.autoCacheToPhone
          : DEFAULT_SETTINGS.autoCacheToPhone,
      autoSaveToDevice:
        typeof parsed.autoSaveToDevice === 'boolean'
          ? parsed.autoSaveToDevice
          : DEFAULT_SETTINGS.autoSaveToDevice,
      preferredQuality: parsed.preferredQuality || DEFAULT_SETTINGS.preferredQuality,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function loadLocalJobs(): DownloadJob[] {
  try {
    const raw = localStorage.getItem(LOCAL_JOBS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    const valid = (parsed as DownloadJob[]).filter((j) => {
      if (!j?.id) return false;
      const exp = j.expiresAt
        ? new Date(j.expiresAt).getTime()
        : new Date(j.createdAt).getTime() + LOCAL_CACHE_TTL_MS;
      return Number.isFinite(exp) && exp > now;
    });
    return dedupeJobs(valid).map((j) => ({ ...j, hasServerFile: false }));
  } catch {
    return [];
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('extractor');
  const [darkMode, setDarkMode] = useState(true);

  const [capabilities, setCapabilities] = useState<ServerCapabilities | null>(null);
  const [loadingCaps, setLoadingCaps] = useState(false);

  const [settings, setSettings] = useState<AppSettings>(() => loadLocalSettings());
  const [models, setModels] = useState<GeminiModelOption[]>(DEFAULT_MODELS);

  const [extraction, setExtraction] = useState<ExtractionResult | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [submittingBg, setSubmittingBg] = useState(false);
  const [noticeText, setNoticeText] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [serverAuthBlocked, setServerAuthBlocked] = useState(false);
  const [settingsInitialScreen, setSettingsInitialScreen] = useState<'root' | 'models' | 'engines'>('root');
  const [cacheNotice, setCacheNotice] = useState<string | null>(null);

  const [jobs, setJobs] = useState<DownloadJob[]>(() => loadLocalJobs());
  const [cachedItems, setCachedItems] = useState<CachedMediaItem[]>([]);
  const [loadingCache, setLoadingCache] = useState(false);
  const [cachingJobIds, setCachingJobIds] = useState<Set<string>>(new Set());
  const [transferProgress, setTransferProgress] = useState<Record<string, number | null>>({});
  const [deviceSavedIds, setDeviceSavedIds] = useState<Set<string>>(() => new Set());
  const [sessionJobIds, setSessionJobIds] = useState<string[]>([]);

  const sseRefs = useRef<Map<string, EventSource>>(new Map());
  const autoCacheTriedRef = useRef<Set<string>>(new Set());
  const autoDeviceSavedRef = useRef<Set<string>>(new Set());
  const sessionActiveJobIdsRef = useRef<Set<string>>(new Set());
  const urlInputRef = useRef<HTMLInputElement | null>(null);

  const cachedIds = useMemo(() => new Set(cachedItems.map((c) => c.id)), [cachedItems]);
  const cachedTotalBytes = useMemo(
    () => cachedItems.reduce((sum, item) => sum + (item.size || 0), 0),
    [cachedItems]
  );

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [darkMode]);

  // Persist local job metadata (max 30 days) solely in browser localStorage
  useEffect(() => {
    try {
      const now = Date.now();
      const nonExpired = jobs
        .filter((j) => {
          const exp = j.expiresAt
            ? new Date(j.expiresAt).getTime()
            : new Date(j.createdAt).getTime() + LOCAL_CACHE_TTL_MS;
          return exp > now;
        })
        .slice(0, 60);
      localStorage.setItem(LOCAL_JOBS_KEY, JSON.stringify(nonExpired));
    } catch {
      // ignore quota error
    }
  }, [jobs]);

  const refreshLocalCache = useCallback(async () => {
    setLoadingCache(true);
    try {
      await purgeExpiredLocalCache();
      const items = await listCachedMedia();
      setCachedItems(items);
    } catch {
      // ignore IndexedDB error
    } finally {
      setLoadingCache(false);
    }
  }, []);

  const fetchCapabilities = useCallback(async () => {
    setLoadingCaps(true);
    try {
      const res = await resilientFetch('/api/capabilities', {}, 1, 12000);
      const data = await parseApiJson<ServerCapabilities>(res);
      setCapabilities(data);
      if (data.geminiAi?.models?.length) setModels(data.geminiAi.models);
      setServerAuthBlocked(false);
      setErrorText((prev) =>
        prev && prev.includes('AI Studio') ? null : prev
      );
    } catch (err) {
      if (err instanceof ServerConfigError && err.code === 'auth_proxy') {
        setServerAuthBlocked(true);
        setErrorText(err.message);
      } else if (isNativeApkRuntime() && !getApiBaseUrl()) {
        setServerAuthBlocked(true);
        setErrorText(
          'Aucune URL serveur configurée pour l’APK. Ouvrez Réglages → Moteurs du serveur pour renseigner votre URL publique.'
        );
      } else if (isNativeApkRuntime() && isAuthProxyUrl(getApiBaseUrl())) {
        setServerAuthBlocked(true);
        setErrorText(
          'L’URL configurée (ais-pre / AI Studio) bloque les requêtes de l’APK. Déployez le serveur publiquement et saisissez son URL dans Réglages.'
        );
      }
    } finally {
      setLoadingCaps(false);
    }
  }, []);

  const subscribeToJob = useCallback((jobId: string) => {
    if (sseRefs.current.has(jobId)) return;
    const session = getLocalSessionId();
    const es = new EventSource(
      resolveApiUrl(`/api/jobs/${encodeURIComponent(jobId)}/events?session=${encodeURIComponent(session)}`)
    );
    sseRefs.current.set(jobId, es);

    es.onmessage = (evt) => {
      try {
        const updated = JSON.parse(evt.data) as DownloadJob;
        setJobs((prev) => {
          const exists = prev.some((j) => j.id === updated.id);
          const next = exists
            ? prev.map((j) => (j.id === updated.id ? updated : j))
            : [updated, ...prev];
          return dedupeJobs(next);
        });
        if (
          updated.status === 'ready' ||
          updated.status === 'cached' ||
          updated.status === 'error'
        ) {
          es.close();
          sseRefs.current.delete(jobId);
        }
      } catch {
        // ignore parse error
      }
    };

    es.onerror = () => {
      es.close();
      sseRefs.current.delete(jobId);
    };
  }, []);

  const fetchJobs = useCallback(async () => {
    try {
      const res = await resilientFetch(
        '/api/jobs',
        { headers: getSessionHeaders() },
        2,
        10000
      );
      if (res.ok) {
        const data = await res.json();
        const serverJobs = (data.jobs || []) as DownloadJob[];
        const serverMap = new Map(serverJobs.map((j) => [j.id, j]));
        const now = Date.now();
        setJobs((prev) => {
          const validLocal = prev
            .filter((j) => {
              const exp = j.expiresAt
                ? new Date(j.expiresAt).getTime()
                : new Date(j.createdAt).getTime() + LOCAL_CACHE_TTL_MS;
              return exp > now;
            })
            .map((j) => {
              if (serverMap.has(j.id)) return j;
              const isBusyLocal =
                j.status === 'analyzing' ||
                j.status === 'queued' ||
                j.status === 'downloading' ||
                j.status === 'processing';
              const ageMs = now - new Date(j.createdAt).getTime();
              if (isBusyLocal && ageMs > 5000) {
                return {
                  ...j,
                  status: 'error' as const,
                  hasServerFile: false,
                  activeStage: 'Session expirée',
                  error: 'Fichier temporaire expiré sur le serveur.',
                };
              }
              if (j.hasServerFile) {
                return { ...j, hasServerFile: false };
              }
              return j;
            });
          return dedupeJobs([...serverJobs, ...validLocal]);
        });

        for (const j of serverJobs) {
          if (
            j.status === 'analyzing' ||
            j.status === 'queued' ||
            j.status === 'downloading' ||
            j.status === 'processing'
          ) {
            sessionActiveJobIdsRef.current.add(j.id);
            setSessionJobIds((prev) => (prev.includes(j.id) ? prev : [j.id, ...prev]));
            subscribeToJob(j.id);
          }
        }
      }
    } catch {
      // keep local jobs
    }
  }, [subscribeToJob]);

  const handleCacheJob = useCallback(
    async (job: DownloadJob) => {
      if (cachingJobIds.has(job.id)) return;
      setCachingJobIds((prev) => {
        const next = new Set(prev);
        next.add(job.id);
        return next;
      });
      setTransferProgress((prev) => ({ ...prev, [job.id]: 0 }));
      try {
        const { item: saved, blob, storedInCache } = await fetchAndCacheJobLocally(job, (pct) => {
          setTransferProgress((prev) => ({ ...prev, [job.id]: pct }));
        });

        let savedToPhone = autoDeviceSavedRef.current.has(job.id);
        if (
          settings.autoSaveToDevice &&
          sessionActiveJobIdsRef.current.has(job.id) &&
          !autoDeviceSavedRef.current.has(job.id)
        ) {
          autoDeviceSavedRef.current.add(job.id);
          setDeviceSavedIds((prev) => {
            const next = new Set(prev);
            next.add(job.id);
            return next;
          });
          saveBlobToDevice(blob, saved.filename);
          savedToPhone = true;
        }

        if (storedInCache) {
          setCachedItems((prev) => {
            const filtered = prev.filter((i) => i.id !== saved.id);
            return [saved, ...filtered];
          });
        }
        setJobs((prev) =>
          prev.map((j) =>
            j.id === job.id
              ? {
                  ...j,
                  status: storedInCache ? 'cached' : 'ready',
                  cachedLocally: storedInCache,
                  hasServerFile: j.hasServerFile,
                  progress: 100,
                  activeStage: storedInCache ? 'Terminé · Cache 30 j' : 'Téléchargé',
                }
              : j
          )
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Erreur de téléchargement';
        const isNotFound = (err as Error & { status?: number })?.status === 404;
        setJobs((prev) =>
          prev.map((j) =>
            j.id === job.id
              ? {
                  ...j,
                  status: isNotFound ? 'error' : j.status,
                  hasServerFile: isNotFound ? false : j.hasServerFile,
                  activeStage: isNotFound ? 'Fichier expiré' : j.activeStage,
                  error: isNotFound ? msg : undefined,
                }
              : j
          )
        );
        if (isNotFound) setCacheNotice(msg);
      } finally {
        setCachingJobIds((prev) => {
          const next = new Set(prev);
          next.delete(job.id);
          return next;
        });
        setTransferProgress((prev) => {
          const next = { ...prev };
          delete next[job.id];
          return next;
        });
      }
    },
    [cachingJobIds, settings.autoSaveToDevice]
  );

  // Initial load & 30-day purge timer
  useEffect(() => {
    void refreshLocalCache();
    void fetchCapabilities();
    void fetchJobs();

    const purgeInterval = window.setInterval(() => {
      void refreshLocalCache();
      setJobs((prev) => {
        const now = Date.now();
        return prev.filter((j) => {
          const exp = j.expiresAt
            ? new Date(j.expiresAt).getTime()
            : new Date(j.createdAt).getTime() + LOCAL_CACHE_TTL_MS;
          return exp > now;
        });
      });
    }, 10 * 60 * 1000);

    return () => {
      window.clearInterval(purgeInterval);
    };
  }, [refreshLocalCache, fetchCapabilities, fetchJobs]);

  // Poll active jobs
  useEffect(() => {
    const hasBusy = jobs.some(
      (j) =>
        j.status === 'analyzing' ||
        j.status === 'queued' ||
        j.status === 'downloading' ||
        j.status === 'processing'
    );
    if (!hasBusy) return;
    const timer = window.setInterval(() => {
      void fetchJobs();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [jobs, fetchJobs]);

  // Cleanup SSE connections on unmount
  useEffect(() => {
    const map = sseRefs.current;
    return () => {
      for (const es of map.values()) es.close();
      map.clear();
    };
  }, []);

  // Automatically stream finished MP4 Blob to phone local cache + device Downloads (via local Blob URL)
  useEffect(() => {
    for (const job of jobs) {
      if (job.status !== 'ready' || !job.hasServerFile) continue;
      if (
        (settings.autoCacheToPhone || settings.autoSaveToDevice) &&
        !cachedIds.has(job.id) &&
        !autoCacheTriedRef.current.has(job.id)
      ) {
        autoCacheTriedRef.current.add(job.id);
        void handleCacheJob(job);
      }
    }
  }, [settings.autoCacheToPhone, settings.autoSaveToDevice, jobs, cachedIds, handleCacheJob]);

  const handleUpdateSettings = (patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(
          LOCAL_SETTINGS_KEY,
          JSON.stringify({ ...next, expiresAt: Date.now() + LOCAL_CACHE_TTL_MS })
        );
      } catch {
        // ignore storage error
      }
      return next;
    });
  };

  const formatClientError = (err: unknown): { msg: string; isAuth: boolean } => {
    if (err instanceof ServerConfigError) {
      return { msg: err.message, isAuth: err.code === 'auth_proxy' };
    }
    const base = getApiBaseUrl();
    if (isNativeApkRuntime() && isAuthProxyUrl(base)) {
      return {
        msg: 'Serveur bloqué par authentification AI Studio. Déployez le serveur publiquement (Render/Railway) puis saisissez son URL dans Réglages → Moteurs du serveur.',
        isAuth: true,
      };
    }
    const raw = err instanceof Error ? err.message : '';
    if (!raw || raw === 'Failed to fetch' || raw.includes('NetworkError') || raw.includes('Load failed')) {
      return {
        msg: 'Impossible de joindre le serveur de téléchargement. Vérifiez votre connexion ou l’URL du serveur dans Réglages.',
        isAuth: isNativeApkRuntime(),
      };
    }
    return { msg: raw, isAuth: false };
  };

  const handleSubmitBackground = async (url: string) => {
    setSubmittingBg(true);
    setNoticeText(null);
    setErrorText(null);
    try {
      const res = await resilientFetch(
        '/api/jobs/submit',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...getSessionHeaders(),
          },
          body: JSON.stringify({
            url,
            selectedModel: settings.selectedModel,
            parallelAiDebate: settings.parallelAiDebate,
            preferredQuality: settings.preferredQuality,
          }),
        },
        2,
        15000
      );
      const data = await parseApiJson<{ job: DownloadJob }>(res);
      const createdJob = data.job;
      sessionActiveJobIdsRef.current.add(createdJob.id);
      setSessionJobIds((prev) => (prev.includes(createdJob.id) ? prev : [createdJob.id, ...prev]));
      setJobs((prev) => dedupeJobs([createdJob, ...prev]));
      subscribeToJob(createdJob.id);
      setServerAuthBlocked(false);
    } catch (err) {
      const { msg, isAuth } = formatClientError(err);
      if (isAuth) setServerAuthBlocked(true);
      setErrorText(msg);
    } finally {
      setSubmittingBg(false);
    }
  };

  const handleExtract = async (url: string) => {
    setNoticeText(null);
    setErrorText(null);
    setExtracting(true);
    try {
      const res = await resilientFetch(
        '/api/extract',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url,
            selectedModel: settings.selectedModel,
            parallelAiDebate: settings.parallelAiDebate,
          }),
        },
        1,
        60000
      );
      const data = await parseApiJson<ExtractionResult>(res);
      setExtraction(data);
      setServerAuthBlocked(false);
    } catch (err) {
      if (err instanceof ServerConfigError && err.code === 'auth_proxy') {
        setServerAuthBlocked(true);
        setErrorText(err.message);
      } else if (err instanceof ServerConfigError && err.code === 'http_error') {
        await handleSubmitBackground(url);
      } else {
        const { msg, isAuth } = formatClientError(err);
        if (isAuth) {
          setServerAuthBlocked(true);
          setErrorText(msg);
        } else {
          await handleSubmitBackground(url);
        }
      }
    } finally {
      setExtracting(false);
    }
  };

  const handleStartDownload = async (format: ExtractedFormat) => {
    if (!extraction) return;
    setErrorText(null);
    try {
      const res = await resilientFetch('/api/download', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...getSessionHeaders(),
        },
        body: JSON.stringify({
          sourceUrl: extraction.canonicalUrl || extraction.sourceUrl,
          downloadUrl: format.downloadUrl,
          title: extraction.title,
          ext: format.ext,
          method: format.method,
          formatId: format.formatId,
          isManifest: format.isManifest,
          durationSeconds: extraction.durationSeconds,
          thumbnailUrl: extraction.thumbnailUrl,
          platform: extraction.platform,
          headers: format.headers,
        }),
      });
      const data = await parseApiJson<{ job: DownloadJob }>(res);
      const createdJob = data.job;
      sessionActiveJobIdsRef.current.add(createdJob.id);
      setSessionJobIds((prev) => (prev.includes(createdJob.id) ? prev : [createdJob.id, ...prev]));
      setJobs((prev) => dedupeJobs([createdJob, ...prev]));
      subscribeToJob(createdJob.id);
    } catch (err) {
      const { msg, isAuth } = formatClientError(err);
      if (isAuth) setServerAuthBlocked(true);
      setErrorText(msg);
    }
  };

  const handleDeleteJob = async (jobId: string) => {
    await resilientFetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
      headers: getSessionHeaders(),
    }).catch(() => {});
    await deleteCachedMedia(jobId).catch(() => {});
    setCachedItems((prev) => prev.filter((item) => item.id !== jobId));
    setJobs((prev) => prev.filter((j) => j.id !== jobId));
  };

  const handleDeleteCachedItem = async (id: string) => {
    await deleteCachedMedia(id);
    setCachedItems((prev) => prev.filter((item) => item.id !== id));
    setJobs((prev) =>
      prev.map((j) =>
        j.id === id ? { ...j, cachedLocally: false } : j
      )
    );
  };

  const handleClearAllCache = async () => {
    await clearAllCachedMedia();
    setCachedItems([]);
    setJobs([]);
    try {
      localStorage.removeItem(LOCAL_JOBS_KEY);
      localStorage.removeItem(LOCAL_SETTINGS_KEY);
    } catch {
      // ignore
    }
    setCacheNotice('Cache local vidé.');
  };

  const activeJobsCount = jobs.filter(
    (j) =>
      j.status === 'analyzing' ||
      j.status === 'queued' ||
      j.status === 'downloading' ||
      j.status === 'processing'
  ).length;

  const focusExtractor = () => {
    setActiveTab('extractor');
    setTimeout(() => {
      urlInputRef.current?.focus();
    }, 40);
  };

  const handleSelectTab = (tab: WorkspaceTab) => {
    setSettingsInitialScreen('root');
    setActiveTab(tab);
  };

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-[#050a14] text-slate-900 dark:text-gray-100 pb-20 md:pb-0">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        activeJobsCount={activeJobsCount}
        cachedFilesCount={cachedItems.length}
        darkMode={darkMode}
        onToggleTheme={() => setDarkMode((d) => !d)}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <TopBar
          activeTab={activeTab}
          onSelectTab={handleSelectTab}
          onFocusExtractor={focusExtractor}
        />

        <main className="flex-1 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-8">
          {cacheNotice && (
            <div className="mb-5 flex items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-[#05b97c]/12 border border-[#05b97c]/35 text-xs sm:text-sm text-[#049b68] dark:text-emerald-300">
              <span>{cacheNotice}</span>
              <button
                type="button"
                onClick={() => setCacheNotice(null)}
                className="text-xs font-semibold hover:underline shrink-0"
              >
                Fermer
              </button>
            </div>
          )}

          {activeTab === 'extractor' && (
            <ExtractorView
              urlInputRef={urlInputRef}
              extraction={extraction}
              extracting={extracting}
              submittingBg={submittingBg}
              noticeText={noticeText}
              errorText={errorText}
              showServerSettingsShortcut={serverAuthBlocked || isNativeApkRuntime()}
              settings={settings}
              liveJobs={jobs
                .filter(
                  (j) =>
                    sessionJobIds.includes(j.id) ||
                    j.status === 'analyzing' ||
                    j.status === 'queued' ||
                    j.status === 'downloading' ||
                    j.status === 'processing'
                )
                .slice(0, 3)}
              cachedIds={cachedIds}
              cachingJobIds={cachingJobIds}
              transferProgress={transferProgress}
              deviceSavedIds={deviceSavedIds}
              onExtract={handleExtract}
              onSubmitBackground={handleSubmitBackground}
              onStartDownload={handleStartDownload}
              onOpenCacheTab={() => setActiveTab('cache')}
              onDismissError={() => setErrorText(null)}
              onOpenServerSettings={() => {
                setSettingsInitialScreen('engines');
                setActiveTab('settings');
              }}
            />
          )}

          {activeTab === 'jobs' && (
            <JobsView
              jobs={jobs}
              cachedIds={cachedIds}
              cachingJobIds={cachingJobIds}
              transferProgress={transferProgress}
              deviceSavedIds={deviceSavedIds}
              onRefreshJobs={() => void fetchJobs()}
              onCacheJob={handleCacheJob}
              onDeleteJob={handleDeleteJob}
              onOpenCacheTab={() => setActiveTab('cache')}
              onSwitchToExtractor={focusExtractor}
            />
          )}

          {activeTab === 'cache' && (
            <LocalCacheView
              items={cachedItems}
              loading={loadingCache}
              onRefresh={refreshLocalCache}
              onDeleteItem={handleDeleteCachedItem}
              onClearAll={handleClearAllCache}
              onSwitchToExtractor={focusExtractor}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsView
              initialScreen={settingsInitialScreen}
              settings={settings}
              models={models}
              capabilities={capabilities}
              loadingCaps={loadingCaps}
              darkMode={darkMode}
              cachedFilesCount={cachedItems.length}
              cachedTotalBytes={cachedTotalBytes}
              onToggleTheme={() => setDarkMode((d) => !d)}
              onUpdateSettings={handleUpdateSettings}
              onRefreshCapabilities={() => void fetchCapabilities()}
              onOpenCacheTab={() => setActiveTab('cache')}
              onClearAllCache={handleClearAllCache}
            />
          )}
        </main>
      </div>

      <MobileBottomNav
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        activeJobsCount={activeJobsCount}
        cachedFilesCount={cachedItems.length}
      />
    </div>
  );
}
