import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronRight,
  Cpu,
  Download,
  FileText,
  HardDrive,
  Loader2,
  Moon,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  formatBytes,
  type AppSettings,
  type GeminiModelOption,
  type GeminiProfileId,
  type ServerCapabilities,
} from '../types';
import { getApiBaseUrl, isAuthProxyUrl, setApiBaseUrl, testServerConnection } from '../utils/api';
import { ConfirmModal } from './ConfirmModal';
import { PrivacyPolicyModal } from './PrivacyPolicyModal';

interface SettingsViewProps {
  initialScreen?: 'root' | 'models' | 'engines';
  settings: AppSettings;
  models: GeminiModelOption[];
  capabilities: ServerCapabilities | null;
  loadingCaps: boolean;
  darkMode: boolean;
  cachedFilesCount: number;
  cachedTotalBytes: number;
  onToggleTheme: () => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onRefreshCapabilities: () => void;
  onOpenCacheTab: () => void;
  onClearAllCache: () => Promise<void>;
}

type SettingsScreen = 'root' | 'models' | 'engines';

const QUALITY_OPTIONS: Array<{ value: AppSettings['preferredQuality']; label: string }> = [
  { value: 'best', label: 'Auto' },
  { value: '1080p', label: '1080p' },
  { value: '720p', label: '720p' },
  { value: 'audio', label: 'Audio' },
];

function SwitchControl({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-200 ${
        checked
          ? 'bg-[#05b97c] border-[#05b97c]'
          : 'bg-slate-200 dark:bg-[#16223a] border-slate-300 dark:border-[#243554]'
      }`}
    >
      <span
        className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200 ${
          checked ? 'translate-x-6' : 'translate-x-1'
        }`}
      />
    </button>
  );
}

export function SettingsView({
  initialScreen = 'root',
  settings,
  models,
  capabilities,
  loadingCaps,
  darkMode,
  cachedFilesCount,
  cachedTotalBytes,
  onToggleTheme,
  onUpdateSettings,
  onRefreshCapabilities,
  onOpenCacheTab,
  onClearAllCache,
}: SettingsViewProps) {
  const [screen, setScreen] = useState<SettingsScreen>(initialScreen);
  const [policyOpen, setPolicyOpen] = useState(false);
  const [policySection, setPolicySection] = useState<'privacy' | 'terms'>('privacy');
  const [confirmPurge, setConfirmPurge] = useState(false);
  const [purging, setPurging] = useState(false);
  const [serverUrlInput, setServerUrlInput] = useState(() => getApiBaseUrl());
  const [testingServer, setTestingServer] = useState(false);
  const [serverTestResult, setServerTestResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  useEffect(() => {
    setScreen(initialScreen);
  }, [initialScreen]);

  const activeModel =
    models.find((m) => m.id === settings.selectedModel) ||
    models[0] || {
      id: settings.selectedModel,
      label: settings.selectedModel,
      paid: false,
      description: '',
    };

  const engines = [
    {
      name: 'Extracteur universel yt-dlp',
      available: capabilities?.ytDlp.available ?? false,
      meta: capabilities?.ytDlp.version ? `v${capabilities.ytDlp.version}` : 'Indisponible',
    },
    {
      name: 'FFmpeg & FFprobe',
      available: (capabilities?.ffmpeg.available && capabilities?.ffprobe.available) ?? false,
      meta: capabilities?.ffmpeg.version ? `v${capabilities.ffmpeg.version}` : 'Indisponible',
    },
    {
      name: 'Navigateur IA (Chromium Headless)',
      available: capabilities?.browserEngine?.available ?? false,
      meta: capabilities?.browserEngine?.available ? 'Actif' : 'Indisponible',
    },
    {
      name: 'Analyseur DOM, Scripts & Iframes',
      available: true,
      meta: 'Actif',
    },
    {
      name: 'Orchestrateur Gemini Multi-IA',
      available: capabilities?.geminiAi.configured ?? false,
      meta: capabilities?.geminiAi.configured ? `${models.length} modèles` : 'Non configuré',
    },
    {
      name: 'Cache local (30 jours)',
      available: typeof indexedDB !== 'undefined',
      meta: typeof indexedDB !== 'undefined' ? 'Actif' : 'Indisponible',
    },
  ];

  const handleConfirmPurge = async () => {
    setPurging(true);
    try {
      await onClearAllCache();
      setConfirmPurge(false);
    } finally {
      setPurging(false);
    }
  };

  if (screen === 'models') {
    return (
      <div className="max-w-3xl space-y-5">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setScreen('root')}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] text-slate-700 dark:text-gray-200 hover:bg-slate-100 dark:hover:bg-[#141f36] transition-colors"
            aria-label="Retour aux réglages"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Modèle d’intelligence artificielle
            </h1>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-gray-400">
              Sélectionnez le moteur utilisé lors de l’analyse des sources vidéo.
            </p>
          </div>
        </div>

        <section className="rounded-3xl bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] divide-y divide-slate-200 dark:divide-[#1c2a44] overflow-hidden">
          {models.map((model) => {
            const active = settings.selectedModel === model.id;
            return (
              <button
                key={model.id}
                type="button"
                onClick={() => onUpdateSettings({ selectedModel: model.id as GeminiProfileId })}
                className={`w-full min-h-[68px] px-5 py-4 text-left flex items-center justify-between gap-4 transition-colors ${
                  active
                    ? 'bg-[#05b97c]/10'
                    : 'hover:bg-slate-50 dark:hover:bg-white/[0.02]'
                }`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className={`text-sm sm:text-base font-semibold ${
                        active ? 'text-[#05b97c]' : 'text-slate-900 dark:text-white'
                      }`}
                    >
                      {model.label}
                    </span>
                    {model.paid && (
                      <span className="text-[11px] font-mono text-amber-500">
                        · Avancé
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 dark:text-gray-400 leading-relaxed">
                    {model.description}
                  </p>
                </div>

                <span
                  className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 border transition-colors ${
                    active
                      ? 'bg-[#05b97c] border-[#05b97c] text-[#02130e]'
                      : 'border-slate-300 dark:border-[#243554]'
                  }`}
                >
                  {active && <Check className="w-3.5 h-3.5 stroke-[2.6]" />}
                </span>
              </button>
            );
          })}
        </section>
      </div>
    );
  }

  if (screen === 'engines') {
    return (
      <div className="max-w-3xl space-y-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setScreen('root')}
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-xl bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] text-slate-700 dark:text-gray-200 hover:bg-slate-100 dark:hover:bg-[#141f36] transition-colors"
              aria-label="Retour aux réglages"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div>
              <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                Moteurs du serveur
              </h1>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-gray-400">
                État des outils de relais temporaire et d’extraction vidéo.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onRefreshCapabilities}
            disabled={loadingCaps}
            className="min-h-[42px] px-3.5 inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-gray-200 bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] hover:bg-slate-100 dark:hover:bg-[#141f36] rounded-xl transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${loadingCaps ? 'animate-spin text-[#05b97c]' : ''}`} />
            <span>Actualiser</span>
          </button>
        </div>

        <section className="rounded-3xl bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] divide-y divide-slate-200 dark:divide-[#1c2a44] overflow-hidden">
          {engines.map((engine) => (
            <div key={engine.name} className="min-h-[58px] px-5 py-3.5 flex items-center justify-between gap-4">
              <span className="text-sm font-medium text-slate-800 dark:text-gray-200">
                {engine.name}
              </span>
              <div className="flex items-center gap-2 shrink-0 text-xs font-mono tabular-nums">
                {engine.available ? (
                  <CheckCircle2 className="w-4 h-4 text-[#05b97c]" />
                ) : (
                  <XCircle className="w-4 h-4 text-amber-500" />
                )}
                <span className="text-slate-500 dark:text-gray-400">{engine.meta}</span>
              </div>
            </div>
          ))}
        </section>

        <section className="rounded-3xl bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-slate-900 dark:text-white">
              URL du serveur distant (APK)
            </span>
          </div>
          <p className="text-xs text-slate-500 dark:text-gray-400 leading-relaxed">
            L’application mobile nécessite une URL publique (ex. Render, Railway ou VPS) sans redirection Google.
          </p>
          {isAuthProxyUrl(serverUrlInput) && (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-start gap-2.5 text-xs text-amber-700 dark:text-amber-300">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
              <span>
                Cette URL <span className="font-mono">ais-pre / AI Studio</span> demande une connexion Google bloquée sur APK. Remplacez-la par votre URL publique.
              </span>
            </div>
          )}
          <div className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="url"
              value={serverUrlInput}
              onChange={(e) => {
                setServerUrlInput(e.target.value);
                setServerTestResult(null);
              }}
              placeholder="https://votre-serveur.onrender.com"
              className="flex-1 h-11 px-3.5 text-xs font-mono bg-slate-50 dark:bg-[#050a14] text-slate-900 dark:text-white border border-slate-200 dark:border-[#1c2a44] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#05b97c]"
            />
            <button
              type="button"
              disabled={testingServer}
              onClick={async () => {
                setApiBaseUrl(serverUrlInput);
                setTestingServer(true);
                const result = await testServerConnection(serverUrlInput);
                setServerTestResult({ ok: result.ok, message: result.message });
                setTestingServer(false);
                if (result.ok) onRefreshCapabilities();
              }}
              className="min-h-[44px] px-4 inline-flex items-center justify-center gap-2 text-xs font-bold text-[#02130e] bg-[#05b97c] hover:bg-emerald-400 disabled:opacity-60 rounded-xl transition-colors whitespace-nowrap"
            >
              {testingServer && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>{testingServer ? 'Test...' : 'Tester & Appliquer'}</span>
            </button>
          </div>
          {serverTestResult && (
            <p
              className={`text-xs font-medium flex items-center gap-2 ${
                serverTestResult.ok
                  ? 'text-[#049b68] dark:text-[#05b97c]'
                  : 'text-amber-600 dark:text-amber-400'
              }`}
            >
              {serverTestResult.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              ) : (
                <XCircle className="w-4 h-4 shrink-0" />
              )}
              <span>{serverTestResult.message}</span>
            </p>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          Réglages
        </h1>
      </div>

      <section className="rounded-3xl bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0">
          <div className="w-12 h-12 rounded-2xl bg-[#05b97c]/15 border border-[#05b97c]/30 text-[#05b97c] flex items-center justify-center shrink-0">
            <HardDrive className="w-6 h-6" />
          </div>
          <div className="min-w-0">
            <p className="text-base font-bold text-slate-900 dark:text-white truncate">
              Cache local
            </p>
            <p className="text-xs font-mono text-slate-500 dark:text-gray-400 truncate tabular-nums">
              {cachedFilesCount} média{cachedFilesCount > 1 ? 's' : ''} · {formatBytes(cachedTotalBytes)} · 30 j max
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenCacheTab}
          className="min-h-[42px] px-4 py-2 text-xs font-bold text-[#02130e] bg-[#05b97c] hover:bg-emerald-400 rounded-xl transition-colors whitespace-nowrap shrink-0"
        >
          Ouvrir le cache
        </button>
      </section>

      <div className="space-y-2">
        <h2 className="px-2 text-xs font-semibold uppercase tracking-[0.1em] text-slate-500 dark:text-gray-400">
          Téléchargement &amp; Stockage
        </h2>
        <section className="rounded-3xl bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] divide-y divide-slate-200 dark:divide-[#1c2a44] overflow-hidden">
          <div className="min-h-[64px] px-5 py-3.5 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-[#05b97c]/12 text-[#05b97c] flex items-center justify-center shrink-0">
                <Download className="w-[18px] h-[18px]" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  Enregistrement automatique
                </p>
                <p className="text-xs text-slate-500 dark:text-gray-400 truncate">
                  Télécharge le fichier dès qu’il est prêt
                </p>
              </div>
            </div>
            <SwitchControl
              checked={Boolean(settings.autoSaveToDevice)}
              onChange={(next) => onUpdateSettings({ autoSaveToDevice: next })}
              label="Enregistrement automatique"
            />
          </div>

          <div className="min-h-[64px] px-5 py-3.5 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-[#05b97c]/12 text-[#05b97c] flex items-center justify-center shrink-0">
                <HardDrive className="w-[18px] h-[18px]" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  Cache local (30 jours)
                </p>
                <p className="text-xs text-slate-500 dark:text-gray-400 truncate">
                  Conservation locale et purge à 30 j
                </p>
              </div>
            </div>
            <SwitchControl
              checked={settings.autoCacheToPhone}
              onChange={(next) => onUpdateSettings({ autoCacheToPhone: next })}
              label="Cache local (30 jours)"
            />
          </div>

          <div className="min-h-[64px] px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                Qualité par défaut
              </p>
              <p className="text-xs text-slate-500 dark:text-gray-400">
                Appliquée lors du téléchargement rapide en arrière-plan
              </p>
            </div>
            <div className="grid grid-cols-4 p-1 rounded-xl bg-slate-100 dark:bg-[#070f1d] border border-slate-200 dark:border-[#1c2a44] shrink-0">
              {QUALITY_OPTIONS.map((opt) => {
                const selected = settings.preferredQuality === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onUpdateSettings({ preferredQuality: opt.value })}
                    className={`min-h-[34px] px-3 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                      selected
                        ? 'bg-white dark:bg-[#142038] text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-500 dark:text-gray-400 hover:text-slate-800 dark:hover:text-gray-200'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="min-h-[64px] px-5 py-3.5 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                Apparence
              </p>
              <p className="text-xs text-slate-500 dark:text-gray-400">
                Thème de l’interface
              </p>
            </div>
            <div className="grid grid-cols-2 p-1 rounded-xl bg-slate-100 dark:bg-[#070f1d] border border-slate-200 dark:border-[#1c2a44] shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (!darkMode) onToggleTheme();
                }}
                className={`min-h-[34px] inline-flex items-center justify-center gap-1.5 px-3 text-xs font-semibold rounded-lg transition-colors ${
                  darkMode
                    ? 'bg-white dark:bg-[#142038] text-white shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                <Moon className="w-3.5 h-3.5 text-[#05b97c]" />
                <span>Sombre</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (darkMode) onToggleTheme();
                }}
                className={`min-h-[34px] inline-flex items-center justify-center gap-1.5 px-3 text-xs font-semibold rounded-lg transition-colors ${
                  !darkMode
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-gray-400 hover:text-gray-200'
                }`}
              >
                <Sun className="w-3.5 h-3.5 text-amber-500" />
                <span>Clair</span>
              </button>
            </div>
          </div>

          <div className="min-h-[64px] px-5 py-3.5 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-red-500/10 text-red-500 flex items-center justify-center shrink-0">
                <Trash2 className="w-[18px] h-[18px]" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  Purger toutes les données locales
                </p>
                <p className="text-xs text-slate-500 dark:text-gray-400 truncate">
                  Supprime immédiatement vidéos en cache, historique et préférences
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setConfirmPurge(true)}
              className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold text-red-600 dark:text-red-400 bg-red-500/10 hover:bg-red-500/15 rounded-xl transition-colors whitespace-nowrap shrink-0"
            >
              Tout effacer
            </button>
          </div>
        </section>
      </div>

      {/* Group 2: Intelligence artificielle */}
      <div className="space-y-2">
        <h2 className="px-2 text-xs font-semibold uppercase tracking-[0.1em] text-slate-500 dark:text-gray-400">
          Intelligence artificielle
        </h2>
        <section className="rounded-3xl bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] divide-y divide-slate-200 dark:divide-[#1c2a44] overflow-hidden">
          <button
            type="button"
            onClick={() => setScreen('models')}
            className="w-full min-h-[64px] px-5 py-3.5 flex items-center justify-between gap-4 text-left hover:bg-slate-50 dark:hover:bg-white/[0.02] transition-colors"
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-[#05b97c]/12 text-[#05b97c] flex items-center justify-center shrink-0">
                <Cpu className="w-[18px] h-[18px]" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  Modèle d’extraction
                </p>
                <p className="text-xs text-slate-500 dark:text-gray-400 truncate">
                  {activeModel.label}
                </p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
          </button>

          <div className="min-h-[64px] px-5 py-3.5 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-[#05b97c]/12 text-[#05b97c] flex items-center justify-center shrink-0">
                <Sparkles className="w-[18px] h-[18px]" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  Débat multi-IA parallèle
                </p>
                <p className="text-xs text-slate-500 dark:text-gray-400 truncate">
                  Plusieurs agents analysent les sources simultanément
                </p>
              </div>
            </div>
            <SwitchControl
              checked={settings.parallelAiDebate}
              onChange={(next) => onUpdateSettings({ parallelAiDebate: next })}
              label="Activer le débat multi-IA parallèle"
            />
          </div>
        </section>
      </div>

      {/* Group 3: Système & Confidentialité */}
      <div className="space-y-2">
        <h2 className="px-2 text-xs font-semibold uppercase tracking-[0.1em] text-slate-500 dark:text-gray-400">
          Système &amp; Confidentialité
        </h2>
        <section className="rounded-3xl bg-white dark:bg-[#0c1424] border border-slate-200 dark:border-[#1c2a44] divide-y divide-slate-200 dark:divide-[#1c2a44] overflow-hidden">
          <button
            type="button"
            onClick={() => setScreen('engines')}
            className="w-full min-h-[60px] px-5 py-3.5 flex items-center justify-between gap-4 text-left hover:bg-slate-50 dark:hover:bg-white/[0.02] transition-colors"
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-[#141f36] text-slate-700 dark:text-gray-200 flex items-center justify-center shrink-0">
                <Server className="w-[18px] h-[18px]" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  Moteurs du serveur
                </p>
                <p className="text-xs text-slate-500 dark:text-gray-400 truncate">
                  yt-dlp · FFmpeg · Chromium · Cache local 30 j
                </p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => {
              setPolicySection('privacy');
              setPolicyOpen(true);
            }}
            className="w-full min-h-[60px] px-5 py-3.5 flex items-center justify-between gap-4 text-left hover:bg-slate-50 dark:hover:bg-white/[0.02] transition-colors"
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-[#05b97c]/12 text-[#05b97c] flex items-center justify-center shrink-0">
                <ShieldCheck className="w-[18px] h-[18px]" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  Politique de confidentialité
                </p>
                <p className="text-xs text-slate-500 dark:text-gray-400 truncate">
                  Zéro compte · Relais éphémère · Expiration 30 jours
                </p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
          </button>

          <button
            type="button"
            onClick={() => {
              setPolicySection('terms');
              setPolicyOpen(true);
            }}
            className="w-full min-h-[60px] px-5 py-3.5 flex items-center justify-between gap-4 text-left hover:bg-slate-50 dark:hover:bg-white/[0.02] transition-colors"
          >
            <div className="flex items-center gap-3.5 min-w-0">
              <span className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-[#141f36] text-slate-700 dark:text-gray-200 flex items-center justify-center shrink-0">
                <FileText className="w-[18px] h-[18px]" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  Conditions d’utilisation
                </p>
                <p className="text-xs text-slate-500 dark:text-gray-400 truncate">
                  Usage local et règles de rétention temporaire
                </p>
              </div>
            </div>
            <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
          </button>
        </section>
      </div>

      <PrivacyPolicyModal
        open={policyOpen}
        initialSection={policySection}
        onClose={() => setPolicyOpen(false)}
      />

      <ConfirmModal
        open={confirmPurge}
        title="Purger toutes les données locales ?"
        description="Toutes les vidéos en cache, l’historique des tâches et vos préférences sur cet appareil seront immédiatement supprimés."
        confirmLabel="Tout effacer"
        cancelLabel="Annuler"
        destructive
        loading={purging}
        onConfirm={() => void handleConfirmPurge()}
        onCancel={() => !purging && setConfirmPurge(false)}
      />
    </div>
  );
}
