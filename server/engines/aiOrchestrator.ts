import { GoogleGenAI, Type, type Content, type FunctionDeclaration } from '@google/genai';
import type {
  ExtractedFormat,
  ExtractionResult,
  ExtractionTraceStep,
  GeminiModelOption,
  GeminiProfileId,
} from '../types.ts';
import { safeFetch, validateExternalUrl } from '../security.ts';
import { probeWithYtDlp } from './ytdlp.ts';
import { scrapeWebpageMedia } from './htmlScraper.ts';
import { parseDashManifest, parseHlsManifest, probeWithFfprobe } from './manifestEngine.ts';
import { navigateAndSniffMedia } from './browserNavigator.ts';

export const GEMINI_MODELS: GeminiModelOption[] = [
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

export function resolveSdkModel(profileId?: GeminiProfileId): GeminiModelOption {
  return GEMINI_MODELS.find((m) => m.id === profileId) ?? GEMINI_MODELS[0];
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function isGeminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

const extractionTools: FunctionDeclaration[] = [
  {
    name: 'probe_ytdlp',
    description:
      'Extrait métadonnées et formats vidéo/audio via yt-dlp (1000+ plateformes, flux directs, réseaux sociaux).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: { type: Type.STRING, description: 'URL http/https complète à analyser.' },
        referer: { type: Type.STRING, description: 'Referer optionnel.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'scrape_webpage_media',
    description:
      'Analyse le DOM HTML, <video>/<source>, OpenGraph, JSON-LD, iframes et scripts JS (atob, JSON embarqués, .mp4/.m3u8/.mpd).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: { type: Type.STRING, description: 'URL de la page ou iframe.' },
        referer: { type: Type.STRING, description: 'Referer optionnel.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'inspect_hls_dash_manifest',
    description:
      'Analyse un manifeste HLS (.m3u8) ou DASH (.mpd) pour lister toutes les variantes vidéo/audio.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        manifest_url: { type: Type.STRING, description: 'URL du manifeste .m3u8 ou .mpd.' },
        referer: { type: Type.STRING, description: 'Referer optionnel.' },
      },
      required: ['manifest_url'],
    },
  },
  {
    name: 'probe_direct_media_ffprobe',
    description:
      'Inspecte un flux média direct via FFprobe pour confirmer résolution, durée et codecs.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        media_url: { type: Type.STRING, description: 'URL directe du média.' },
        referer: { type: Type.STRING, description: 'Referer optionnel.' },
      },
      required: ['media_url'],
    },
  },
  {
    name: 'resolve_http_redirects',
    description: 'Suit les redirections HTTP d’un lien pour obtenir sa destination finale.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: { type: Type.STRING, description: 'URL initiale.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'navigate_browser_and_sniff',
    description:
      'Ouvre l’URL dans un vrai navigateur Chromium headless, exécute le JavaScript, clique sur le lecteur vidéo, suit les redirections/iframes et intercepte les requêtes réseau (.m3u8, .mpd, .mp4, audio/vidéo) avec cookies et headers.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: { type: Type.STRING, description: 'URL de la page ou iframe à explorer dans Chromium.' },
        referer: { type: Type.STRING, description: 'Referer optionnel.' },
      },
      required: ['url'],
    },
  },
];

interface MetaAccumulator {
  title?: string;
  thumbnailUrl?: string;
  uploader?: string;
  platform?: string;
  durationSeconds?: number;
  canonicalUrl?: string;
  description?: string;
}

async function executeExtractionTool(
  name: string,
  args: Record<string, unknown>,
  collectedFormats: ExtractedFormat[],
  metaAccumulator: MetaAccumulator,
  trace: ExtractionTraceStep[]
): Promise<Record<string, unknown>> {
  const started = Date.now();
  try {
    if (name === 'probe_ytdlp') {
      const url = String(args.url || '');
      const referer = args.referer ? String(args.referer) : undefined;
      const res = await probeWithYtDlp(url, { referer });
      metaAccumulator.title ||= res.title;
      metaAccumulator.thumbnailUrl ||= res.thumbnailUrl;
      metaAccumulator.uploader ||= res.uploader;
      metaAccumulator.platform ||= res.platform;
      metaAccumulator.durationSeconds ||= res.durationSeconds;
      metaAccumulator.canonicalUrl ||= res.canonicalUrl;
      collectedFormats.push(...res.formats);
      trace.push({
        engine: 'yt-dlp',
        status: res.formats.length > 0 ? 'ok' : 'empty',
        detail: `${res.formats.length} format(s) trouvés via yt-dlp (${res.platform || 'source'}).`,
        durationMs: Date.now() - started,
      });
      return {
        ok: true,
        title: res.title,
        formatCount: res.formats.length,
        topFormats: res.formats.slice(0, 6).map((f) => ({ id: f.id, label: f.label, ext: f.ext })),
      };
    }

    if (name === 'scrape_webpage_media') {
      const url = String(args.url || '');
      const referer = args.referer ? String(args.referer) : undefined;
      const res = await scrapeWebpageMedia(url, { referer });
      metaAccumulator.title ||= res.title;
      metaAccumulator.thumbnailUrl ||= res.thumbnailUrl;
      metaAccumulator.canonicalUrl ||= res.finalUrl;
      collectedFormats.push(...res.formats);
      trace.push({
        engine: 'html-dom',
        status: res.formats.length > 0 ? 'ok' : 'empty',
        detail: `${res.formats.length} flux et ${res.iframeUrls.length} iframe(s) inspectés.`,
        durationMs: Date.now() - started,
      });
      return {
        ok: true,
        finalUrl: res.finalUrl,
        iframeUrls: res.iframeUrls,
        foundMediaUrls: res.formats.map((f) => ({ url: f.downloadUrl, method: f.method, ext: f.ext })),
        snippet: res.rawSnippetForAi.slice(0, 2600),
      };
    }

    if (name === 'inspect_hls_dash_manifest') {
      const manifestUrl = String(args.manifest_url || '');
      const referer = args.referer ? String(args.referer) : undefined;
      const headers = referer ? { Referer: referer } : undefined;
      const isDash = manifestUrl.toLowerCase().includes('.mpd');
      const fmts = isDash
        ? await parseDashManifest(manifestUrl, headers)
        : await parseHlsManifest(manifestUrl, headers);
      collectedFormats.push(...fmts);
      trace.push({
        engine: isDash ? 'dash-mpd' : 'hls-m3u8',
        status: fmts.length > 0 ? 'ok' : 'empty',
        detail: `${fmts.length} variante(s) extraite(s) du manifeste.`,
        durationMs: Date.now() - started,
      });
      return {
        ok: true,
        variantsCount: fmts.length,
        variants: fmts.slice(0, 8).map((f) => ({ label: f.label, url: f.downloadUrl })),
      };
    }

    if (name === 'probe_direct_media_ffprobe') {
      const mediaUrl = String(args.media_url || '');
      const referer = args.referer ? String(args.referer) : undefined;
      const info = await probeWithFfprobe(mediaUrl, referer ? { Referer: referer } : undefined);
      if (info.durationSeconds && !metaAccumulator.durationSeconds) {
        metaAccumulator.durationSeconds = info.durationSeconds;
      }
      const ext = mediaUrl.split('?')[0].split('.').pop()?.toLowerCase() || 'mp4';
      const safeExt = ['mp4', 'webm', 'mov', 'mkv', 'mp3', 'm4a'].includes(ext) ? ext : 'mp4';
      collectedFormats.push({
        id: `ffprobe-${Date.now()}-${collectedFormats.length}`,
        label: `Flux vérifié · ${info.height ? `${info.height}p` : 'Source'} · ${safeExt.toUpperCase()}`,
        ext: safeExt,
        resolution: info.height ? `${info.height}p` : 'Direct',
        width: info.width,
        height: info.height,
        vcodec: info.vcodec,
        acodec: info.acodec,
        bitrateKbps: info.bitrateKbps,
        filesizeBytes: info.filesizeBytes,
        hasVideo: Boolean(info.vcodec),
        hasAudio: Boolean(info.acodec),
        downloadUrl: mediaUrl,
        method: 'ffprobe-direct',
        headers: referer ? { Referer: referer } : undefined,
      });
      trace.push({
        engine: 'ffprobe-direct',
        status: 'ok',
        detail: `Flux confirmé (${info.width ?? '?'}x${info.height ?? '?'}).`,
        durationMs: Date.now() - started,
      });
      return { ok: true, info };
    }

    if (name === 'resolve_http_redirects') {
      const url = String(args.url || '');
      const { finalUrl, redirectChain } = await safeFetch(url, { method: 'HEAD' }, 6, 12000);
      return { ok: true, finalUrl, redirectChain };
    }

    if (name === 'navigate_browser_and_sniff') {
      const url = String(args.url || '');
      const referer = args.referer ? String(args.referer) : undefined;
      const res = await navigateAndSniffMedia(url, { referer });
      metaAccumulator.title ||= res.title;
      metaAccumulator.thumbnailUrl ||= res.thumbnailUrl;
      metaAccumulator.canonicalUrl ||= res.finalUrl;
      collectedFormats.push(...res.formats);
      trace.push({
        engine: 'browser-nav',
        status: res.formats.length > 0 ? 'ok' : 'empty',
        detail: `${res.formats.length} flux intercepté(s) via Chromium headless (${res.iframeUrls.length} iframe).`,
        durationMs: Date.now() - started,
      });
      return {
        ok: true,
        finalUrl: res.finalUrl,
        title: res.title,
        iframeUrls: res.iframeUrls,
        foundFormatsCount: res.formats.length,
        sniffedUrls: res.sniffedUrls.slice(0, 8),
        networkClues: res.networkClues.slice(0, 6),
      };
    }

    return { ok: false, error: `Outil inconnu: ${name}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function runSingleAiAgent(params: {
  ai: GoogleGenAI;
  sdkModel: string;
  agentLabel: string;
  roleInstruction: string;
  urlStr: string;
  htmlSnippet: string;
  existingFormatsCount: number;
  collectedFormats: ExtractedFormat[];
  meta: MetaAccumulator;
  trace: ExtractionTraceStep[];
}): Promise<string | null> {
  const started = Date.now();
  try {
    const prompt = [
      `URL cible : ${params.urlStr}`,
      `Flux déjà détectés : ${params.existingFormatsCount}`,
      params.htmlSnippet ? `Extrait page :\n${params.htmlSnippet.slice(0, 2200)}` : '',
      `Mission (${params.agentLabel}) : Utilise les outils serveur disponibles pour trouver ou confirmer toutes les sources vidéo téléchargeables de cette URL, puis résume en 1 phrase la meilleure méthode trouvée.`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const tools = [
      { urlContext: {} },
      { googleSearch: {} },
      { functionDeclarations: extractionTools },
    ];
    const toolConfig = { includeServerSideToolInvocations: true };
    const history: Content[] = [{ role: 'user', parts: [{ text: prompt }] }];

    let summaryText = '';
    for (let step = 0; step < 3; step++) {
      const resp = await params.ai.models.generateContent({
        model: params.sdkModel,
        contents: history,
        config: {
          systemInstruction: params.roleInstruction,
          tools,
          toolConfig,
        },
      });

      const candidateContent = resp.candidates?.[0]?.content;
      if (candidateContent) {
        history.push(candidateContent);
      }

      const calls = resp.functionCalls;
      if (!calls || calls.length === 0) {
        summaryText = resp.text?.trim() || '';
        break;
      }

      const responseParts = await Promise.all(
        calls.map(async (call) => {
          const toolName = call.name || '';
          const toolArgs = (call.args || {}) as Record<string, unknown>;
          const result = await executeExtractionTool(
            toolName,
            toolArgs,
            params.collectedFormats,
            params.meta,
            params.trace
          );
          return {
            functionResponse: {
              id: call.id,
              name: toolName,
              response: { result },
            },
          };
        })
      );

      history.push({ role: 'user', parts: responseParts });
    }

    params.trace.push({
      engine: 'gemini-ai',
      status: 'ok',
      detail: `${params.agentLabel} (${params.sdkModel}) terminé.`,
      durationMs: Date.now() - started,
    });

    return summaryText || null;
  } catch (err) {
    params.trace.push({
      engine: 'gemini-ai',
      status: 'empty',
      detail: `${params.agentLabel} contourné (${err instanceof Error ? err.message.slice(0, 90) : 'indisponible'}).`,
      durationMs: Date.now() - started,
    });
    return null;
  }
}

function deduplicateFormats(formats: ExtractedFormat[]): ExtractedFormat[] {
  const seen = new Set<string>();
  const out: ExtractedFormat[] = [];
  for (const f of formats) {
    const key = `${f.method}:${f.formatId || ''}:${f.downloadUrl}:${f.resolution || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  return out;
}

export async function extractVideoAllMethods(
  rawUrl: string,
  options?: {
    selectedModel?: GeminiProfileId;
    parallelAiDebate?: boolean;
    onStepLog?: (line: string) => void;
  }
): Promise<ExtractionResult> {
  const validated = await validateExternalUrl(rawUrl);
  const urlStr = validated.toString();
  const emitLog = (line: string) => options?.onStepLog?.(line);

  const trace: ExtractionTraceStep[] = [];
  const collectedFormats: ExtractedFormat[] = [];
  const meta: MetaAccumulator = {};

  emitLog('Lancement parallèle : yt-dlp + analyseur DOM/Scripts + sonde FFprobe...');

  // Phase 1: Parallel execution of ALL deterministic extraction engines at once!
  const ytdlpStart = Date.now();
  const htmlStart = Date.now();
  const ffprobeStart = Date.now();

  const [ytdlpSettled, htmlSettled, ffprobeSettled] = await Promise.allSettled([
    probeWithYtDlp(urlStr).then((res) => {
      emitLog(`yt-dlp : ${res.formats.length} format(s) trouvés (${res.platform || validated.hostname}).`);
      return res;
    }),
    scrapeWebpageMedia(urlStr).then((res) => {
      emitLog(`DOM/Scripts : ${res.formats.length} flux et ${res.iframeUrls.length} iframe(s) inspectés.`);
      return res;
    }),
    probeWithFfprobe(urlStr).then((res) => {
      if (res.vcodec || res.acodec) {
        emitLog(`FFprobe : flux média direct vérifié (${res.width ?? '?'}x${res.height ?? '?'}).`);
      }
      return res;
    }),
  ]);

  if (ytdlpSettled.status === 'fulfilled') {
    const r = ytdlpSettled.value;
    meta.title ||= r.title;
    meta.thumbnailUrl ||= r.thumbnailUrl;
    meta.uploader ||= r.uploader;
    meta.platform ||= r.platform;
    meta.durationSeconds ||= r.durationSeconds;
    meta.canonicalUrl ||= r.canonicalUrl;
    meta.description ||= r.description;
    collectedFormats.push(...r.formats);
    trace.push({
      engine: 'yt-dlp',
      status: r.formats.length > 0 ? 'ok' : 'empty',
      detail: `${r.formats.length} format(s) extraits en parallèle (${r.platform || validated.hostname}).`,
      durationMs: Date.now() - ytdlpStart,
    });
  } else {
    trace.push({
      engine: 'yt-dlp',
      status: 'empty',
      detail: `Relais pris par les autres moteurs (${ytdlpSettled.reason instanceof Error ? ytdlpSettled.reason.message.slice(0, 80) : 'fallback'}).`,
      durationMs: Date.now() - ytdlpStart,
    });
  }

  let htmlSnippet = '';
  if (htmlSettled.status === 'fulfilled') {
    const h = htmlSettled.value;
    meta.title ||= h.title;
    meta.thumbnailUrl ||= h.thumbnailUrl;
    meta.canonicalUrl ||= h.finalUrl;
    meta.description ||= h.description;
    htmlSnippet = h.rawSnippetForAi;
    collectedFormats.push(...h.formats);
    trace.push({
      engine: 'html-dom',
      status: h.formats.length > 0 ? 'ok' : 'empty',
      detail: `${h.formats.length} flux et ${h.iframeUrls.length} iframe(s) analysés.`,
      durationMs: Date.now() - htmlStart,
    });

    // Expand discovered HLS/DASH manifests in parallel
    const manifests = h.formats.filter((f) => f.isManifest).slice(0, 4);
    if (manifests.length > 0) {
      await Promise.allSettled(
        manifests.map(async (mf) => {
          const mfStart = Date.now();
          const isDash = mf.method === 'dash-mpd';
          const variants = isDash
            ? await parseDashManifest(mf.downloadUrl, mf.headers)
            : await parseHlsManifest(mf.downloadUrl, mf.headers);
          collectedFormats.push(...variants);
          trace.push({
            engine: isDash ? 'dash-mpd' : 'hls-m3u8',
            status: variants.length > 0 ? 'ok' : 'empty',
            detail: `${variants.length} qualité(s) extraites du manifeste ${isDash ? 'DASH' : 'HLS'}.`,
            durationMs: Date.now() - mfStart,
          });
        })
      );
    }
  } else {
    trace.push({
      engine: 'html-dom',
      status: 'empty',
      detail: 'Page analysée par les moteurs alternatifs.',
      durationMs: Date.now() - htmlStart,
    });
  }

  if (ffprobeSettled.status === 'fulfilled') {
    const fp = ffprobeSettled.value;
    if (fp.vcodec || fp.acodec) {
      meta.durationSeconds ||= fp.durationSeconds;
      collectedFormats.push({
        id: 'ffprobe-direct-root',
        label: `Flux direct détecté · ${fp.height ? `${fp.height}p` : 'Média'} · MP4`,
        ext: 'mp4',
        resolution: fp.height ? `${fp.height}p` : 'Direct',
        width: fp.width,
        height: fp.height,
        vcodec: fp.vcodec,
        acodec: fp.acodec,
        bitrateKbps: fp.bitrateKbps,
        filesizeBytes: fp.filesizeBytes,
        hasVideo: Boolean(fp.vcodec),
        hasAudio: Boolean(fp.acodec),
        downloadUrl: urlStr,
        method: 'ffprobe-direct',
      });
      trace.push({
        engine: 'ffprobe-direct',
        status: 'ok',
        detail: `Flux direct confirmé (${fp.width ?? '?'}x${fp.height ?? '?'}).`,
        durationMs: Date.now() - ffprobeStart,
      });
    }
  }

  // Phase 1B: Verify unconfirmed html-dom matches via FFprobe and run real headless Chromium
  // navigation whenever yt-dlp / FFprobe-direct / manifests haven't yet confirmed a real video stream.
  const hasConfirmedPrimaryStream = collectedFormats.some(
    (f) =>
      f.method === 'yt-dlp' ||
      f.method === 'ffprobe-direct' ||
      f.isManifest ||
      (f.width !== undefined && f.width > 0)
  );

  if (!hasConfirmedPrimaryStream) {
    // Filter out any unverified html-dom candidates that fail FFprobe or prove to be audio-only traps
    const verifiedHtmlFormats: ExtractedFormat[] = [];
    const htmlCandidates = collectedFormats.filter((f) => f.method === 'html-dom');
    if (htmlCandidates.length > 0) {
      const checks = await Promise.all(
        htmlCandidates.slice(0, 3).map(async (fmt) => {
          const info = await probeWithFfprobe(fmt.downloadUrl, fmt.headers).catch(() => null);
          if (!info || (!info.vcodec && !info.acodec)) return null;
          if (fmt.hasVideo && !info.vcodec && (info.filesizeBytes ?? 0) < 250_000) return null;
          return {
            ...fmt,
            width: info.width,
            height: info.height,
            vcodec: info.vcodec,
            acodec: info.acodec,
            filesizeBytes: info.filesizeBytes ?? fmt.filesizeBytes,
            bitrateKbps: info.bitrateKbps ?? fmt.bitrateKbps,
            hasVideo: Boolean(info.vcodec),
            hasAudio: Boolean(info.acodec),
            ext: !info.vcodec && info.acodec ? 'mp3' : fmt.ext,
            resolution: info.height ? `${info.height}p` : info.vcodec ? fmt.resolution : 'Audio',
          } satisfies ExtractedFormat;
        })
      );
      for (const c of checks) {
        if (c) verifiedHtmlFormats.push(c);
      }
      // Replace unverified html-dom entries with verified ones
      for (let i = collectedFormats.length - 1; i >= 0; i--) {
        if (collectedFormats[i].method === 'html-dom') {
          collectedFormats.splice(i, 1);
        }
      }
      collectedFormats.push(...verifiedHtmlFormats);
    }

    const hasVerifiedVideoNow = collectedFormats.some((f) => f.hasVideo);
    if (!hasVerifiedVideoNow) {
      const browserStart = Date.now();
      try {
        const navRes = await navigateAndSniffMedia(urlStr, {
          onStepLog: emitLog,
        });
        const isGenericTitle =
          !meta.title ||
          /^(?:threads|instagram|facebook|x|twitter|untitled)$/i.test(meta.title.trim()) ||
          meta.title === validated.hostname;
        if (navRes.title && isGenericTitle) {
          meta.title = navRes.title;
        } else {
          meta.title ||= navRes.title;
        }
        meta.thumbnailUrl ||= navRes.thumbnailUrl;
        meta.canonicalUrl ||= navRes.finalUrl;
        collectedFormats.push(...navRes.formats);
        if (navRes.aiContextSummary) {
          htmlSnippet = [htmlSnippet, navRes.aiContextSummary].filter(Boolean).join('\n\n');
        }
        trace.push({
          engine: 'browser-nav',
          status: navRes.formats.length > 0 ? 'ok' : 'empty',
          detail: `${navRes.formats.length} flux intercepté(s) dans le navigateur Chromium (${navRes.iframeUrls.length} iframe).`,
          durationMs: Date.now() - browserStart,
        });
      } catch (err) {
        trace.push({
          engine: 'browser-nav',
          status: 'empty',
          detail: `Navigation Chromium contournée (${err instanceof Error ? err.message.slice(0, 80) : 'erreur'}).`,
          durationMs: Date.now() - browserStart,
        });
      }
    }
  }

  // Phase 2: Parallel AI Debate ONLY if deterministic engines + Chromium have not yet found a stream
  const hasAnyConfirmedStream =
    hasConfirmedPrimaryStream || collectedFormats.some((f) => f.hasVideo || f.isManifest);
  const ai = hasAnyConfirmedStream ? null : getGeminiClient();
  let aiConsensus: string | undefined;

  if (ai) {
    const chosenProfile = resolveSdkModel(options?.selectedModel);
    const runDebate = Boolean(options?.parallelAiDebate ?? true);
    emitLog(
      runDebate
        ? `Débat parallèle multi-IA (${chosenProfile.label} + spécialistes)...`
        : `Orchestration IA (${chosenProfile.label})...`
    );

    const agentSpecs = runDebate
      ? [
          {
            sdkModel: chosenProfile.sdkModel,
            agentLabel: `Agent Principal (${chosenProfile.label})`,
            roleInstruction:
              "Tu es l'agent d'extraction principal Vid Try. Utilise probe_ytdlp, scrape_webpage_media et navigate_browser_and_sniff pour extraire le flux vidéo principal sans blocage.",
          },
          {
            sdkModel: 'gemini-3.5-flash-lite',
            agentLabel: 'Agent Manifestes, Navigateur & Iframes',
            roleInstruction:
              'Tu es spécialisé dans les lecteurs embarqués, sources inconnues, iframes, flux HLS (.m3u8) et DASH (.mpd). Utilise navigate_browser_and_sniff sur la page ou ses iframes pour capturer les flux réseau.',
          },
          {
            sdkModel: 'gemini-4-hydrogen',
            agentLabel: 'Agent Vérification & Audio/Vidéo',
            roleInstruction:
              'Tu vérifies la qualité optimale et les flux directs via FFprobe et URL Context pour garantir un téléchargement complet.',
          },
        ]
      : [
          {
            sdkModel: chosenProfile.sdkModel,
            agentLabel: chosenProfile.label,
            roleInstruction:
              "Tu es l'agent d'extraction vidéo Vid Try. Utilise tous tes outils serveur (dont navigate_browser_and_sniff pour les sites inconnus ou protégés) pour extraire le média de cette URL.",
          },
        ];

    // If few or no formats found yet, or debate enabled, run agents in parallel
    const summaries = await Promise.all(
      agentSpecs.map((spec) =>
        runSingleAiAgent({
          ai,
          sdkModel: spec.sdkModel,
          agentLabel: spec.agentLabel,
          roleInstruction: spec.roleInstruction,
          urlStr,
          htmlSnippet,
          existingFormatsCount: collectedFormats.length,
          collectedFormats,
          meta,
          trace,
        })
      )
    );

    const validSummaries = summaries.filter((s): s is string => Boolean(s));
    if (validSummaries.length > 0) {
      aiConsensus = validSummaries[0];
    }
  }

  // Phase 3: Always provide a universal FFmpeg / yt-dlp capture fallback if nothing explicit was enumerated,
  // so the user is never blocked from attempting a direct server capture!
  if (collectedFormats.length === 0) {
    collectedFormats.push(
      {
        id: 'fallback-ytdlp-auto',
        label: 'Capture universelle serveur (yt-dlp auto · MP4)',
        ext: 'mp4',
        resolution: 'Auto',
        hasVideo: true,
        hasAudio: true,
        downloadUrl: urlStr,
        method: 'yt-dlp',
        formatId: 'bv*+ba/b',
      },
      {
        id: 'fallback-ffmpeg-stream',
        label: 'Capture flux directe (FFmpeg remux · MP4)',
        ext: 'mp4',
        resolution: 'Flux direct',
        hasVideo: true,
        hasAudio: true,
        isManifest: true,
        downloadUrl: urlStr,
        method: 'hls-m3u8',
      },
      {
        id: 'fallback-audio-mp3',
        label: 'Extraction audio universelle (MP3)',
        ext: 'mp3',
        resolution: 'Audio',
        hasVideo: false,
        hasAudio: true,
        downloadUrl: urlStr,
        method: 'yt-dlp',
        formatId: 'ba/b',
      }
    );
  }

  const deduped = deduplicateFormats(collectedFormats);

  return {
    sourceUrl: urlStr,
    canonicalUrl: meta.canonicalUrl || urlStr,
    title: meta.title || new URL(urlStr).hostname,
    uploader: meta.uploader,
    platform: meta.platform || new URL(urlStr).hostname,
    durationSeconds: meta.durationSeconds,
    thumbnailUrl: meta.thumbnailUrl,
    description: meta.description,
    aiConsensus,
    formats: deduped,
    trace,
    extractedAt: new Date().toISOString(),
  };
}

export async function recoverMediaWithAi(params: {
  rawUrl: string;
  failureReasons: string[];
  selectedModel?: GeminiProfileId;
  onStepLog?: (line: string) => void;
}): Promise<{ formats: ExtractedFormat[]; title?: string; thumbnailUrl?: string; durationSeconds?: number }> {
  const validated = await validateExternalUrl(params.rawUrl);
  const urlStr = validated.toString();
  const chosenProfile = resolveSdkModel(params.selectedModel);
  const collectedFormats: ExtractedFormat[] = [];
  const meta: MetaAccumulator = {};
  const trace: ExtractionTraceStep[] = [];

  params.onStepLog?.(
    `Relance approfondie (${chosenProfile.label} + Chromium headless) : navigation réelle et capture des flux réseau...`
  );

  let browserContextSummary = '';
  try {
    const navRes = await navigateAndSniffMedia(urlStr, {
      onStepLog: params.onStepLog,
      timeoutMs: 32000,
    });
    meta.title ||= navRes.title;
    meta.thumbnailUrl ||= navRes.thumbnailUrl;
    collectedFormats.push(...navRes.formats);
    browserContextSummary = navRes.aiContextSummary;

    // If browser discovered embedded player iframes and no formats yet, probe top 2 iframes with Chromium
    if (collectedFormats.length === 0 && navRes.iframeUrls.length > 0) {
      for (const iframeUrl of navRes.iframeUrls.slice(0, 2)) {
        try {
          const subNav = await navigateAndSniffMedia(iframeUrl, {
            referer: navRes.finalUrl,
            onStepLog: params.onStepLog,
            timeoutMs: 18000,
          });
          collectedFormats.push(...subNav.formats);
          if (subNav.aiContextSummary) {
            browserContextSummary += `\n\n[Iframe ${iframeUrl}]\n${subNav.aiContextSummary}`;
          }
        } catch {
          // ignore individual blocked iframe
        }
      }
    }
  } catch {
    // continue into Gemini tool orchestration
  }

  const ai = getGeminiClient();
  const errorSummary = params.failureReasons.slice(-4).join(' | ').slice(0, 600);

  if (ai) {
    const recoverySpecs = [
      {
        sdkModel: chosenProfile.sdkModel,
        agentLabel: `Récupération IA (${chosenProfile.label})`,
        roleInstruction:
          `Les premières tentatives sur ${urlStr} ont échoué (${errorSummary}). Utilise navigate_browser_and_sniff, resolve_http_redirects, scrape_webpage_media, probe_ytdlp et urlContext pour trouver le vrai lecteur vidéo, un flux m3u8/mp4/mp3 ou une iframe valide.`,
      },
      {
        sdkModel: 'gemini-3.5-flash-lite',
        agentLabel: 'Chasseur de flux alternatif',
        roleInstruction:
          `Trouve le flux vidéo/audio réel pour ${urlStr} malgré l'échec (${errorSummary}) en explorant les iframes, requêtes réseau capturées et manifestes HLS/DASH via navigate_browser_and_sniff et inspect_hls_dash_manifest.`,
      },
    ];

    await Promise.all(
      recoverySpecs.map((spec) =>
        runSingleAiAgent({
          ai,
          sdkModel: spec.sdkModel,
          agentLabel: spec.agentLabel,
          roleInstruction: spec.roleInstruction,
          urlStr,
          htmlSnippet: [
            `Erreurs précédentes : ${errorSummary}`,
            browserContextSummary,
          ]
            .filter(Boolean)
            .join('\n\n'),
          existingFormatsCount: collectedFormats.length,
          collectedFormats,
          meta,
          trace,
        })
      )
    );
  }

  const deduped = deduplicateFormats(collectedFormats);
  params.onStepLog?.(
    `Relance IA & Navigateur terminée : ${deduped.length} nouvelle(s) piste(s) trouvée(s).`
  );

  return {
    formats: deduped,
    title: meta.title,
    thumbnailUrl: meta.thumbnailUrl,
    durationSeconds: meta.durationSeconds,
  };
}
