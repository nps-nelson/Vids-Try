import fs from 'node:fs/promises';
import { chromium, type Browser, type BrowserContext, type Frame, type Page } from 'playwright';
import type { ExtractedFormat } from '../types.ts';
import { validateExternalUrl } from '../security.ts';
import { parseDashManifest, parseHlsManifest, probeWithFfprobe } from './manifestEngine.ts';

const CHROME_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

const BAD_TITLE_RE =
  /^(?:404|403|non trouvé|not found|access denied|just a moment|attention required|error|untitled|about:blank|connexion|login|log in|sign in|instagram|threads|connexion • instagram)$/i;

const STATIC_TRAP_RE =
  /(?:\/rsrc\.php\/|static\.cdninstagram\.com\/rsrc|static\.xx\.fbcdn\.net\/rsrc|\/captcha\/|audio[-_]?challenge|challenge[-_]?audio)/i;

interface CapturedCandidate {
  url: string;
  contentType: string;
  contentLength?: number;
  status: number;
  referer?: string;
  origin?: string;
  sourceKind: 'network' | 'dom' | 'resource-timing';
  isManifest: boolean;
  ext: string;
  score: number;
}

export interface BrowserNavigationResult {
  finalUrl: string;
  title?: string;
  thumbnailUrl?: string;
  formats: ExtractedFormat[];
  iframeUrls: string[];
  sniffedUrls: string[];
  networkClues: string[];
  aiContextSummary: string;
}

export async function getBrowserEngineStatus(): Promise<{ available: boolean; engine?: string }> {
  try {
    const exe = chromium.executablePath();
    if (!exe) return { available: false };
    await fs.access(exe);
    return { available: true, engine: 'Chromium Headless (Playwright)' };
  } catch {
    return { available: false };
  }
}

function guessMediaExt(urlStr: string, contentType: string): string {
  const pathPart = urlStr.split('?')[0].split('#')[0].toLowerCase();
  const ct = contentType.toLowerCase();
  if (pathPart.endsWith('.m3u8') || ct.includes('mpegurl')) return 'm3u8';
  if (pathPart.endsWith('.mpd') || ct.includes('dash+xml')) return 'mpd';
  if (pathPart.endsWith('.webm') || ct.includes('video/webm') || ct.includes('audio/webm')) return 'webm';
  if (pathPart.endsWith('.mov') || ct.includes('video/quicktime')) return 'mov';
  if (pathPart.endsWith('.mkv') || ct.includes('matroska')) return 'mkv';
  if (pathPart.endsWith('.mp3') || ct.includes('audio/mpeg')) return 'mp3';
  if (pathPart.endsWith('.m4a') || ct.includes('audio/mp4') || ct.includes('audio/aac')) return 'm4a';
  if (pathPart.endsWith('.mp4') || pathPart.endsWith('.m4v') || ct.includes('video/mp4')) return 'mp4';
  if (ct.startsWith('audio/')) return 'mp3';
  return 'mp4';
}

function isMediaResponseCandidate(urlStr: string, contentType: string, contentLength?: number): boolean {
  const ct = contentType.toLowerCase();
  const lowerUrl = urlStr.toLowerCase();

  // Never treat HTML, CSS, JS, JSON, SVG, or standard images as media files
  if (
    ct.startsWith('text/html') ||
    ct.startsWith('text/css') ||
    ct.startsWith('text/plain') ||
    ct.startsWith('image/') ||
    ct.includes('javascript') ||
    ct.includes('application/json') ||
    ct.includes('font/') ||
    ct.includes('svg')
  ) {
    return false;
  }

  // Skip individual tiny HLS/DASH transport segments when sniffing; the master/media playlist captures them all cleanly
  if (/\.(ts|m4s|aac|vtt|srt|key)(?:[?#]|$)/i.test(lowerUrl) && !ct.includes('mpegurl')) {
    return false;
  }

  if (
    ct.startsWith('video/') ||
    ct.startsWith('audio/') ||
    ct.includes('mpegurl') ||
    ct.includes('dash+xml')
  ) {
    // Reject obvious tracking pixels or 1-second empty beacons if size is explicitly tiny and not a manifest
    if (
      !ct.includes('mpegurl') &&
      !ct.includes('dash+xml') &&
      contentLength !== undefined &&
      contentLength > 0 &&
      contentLength < 4096
    ) {
      return false;
    }
    return true;
  }

  if (/\.(m3u8|mpd|mp4|m4v|webm|mov|mkv|mp3|m4a)(?:[/?#]|$)/i.test(lowerUrl)) {
    if (contentLength !== undefined && contentLength > 0 && contentLength < 4096) {
      return false;
    }
    return true;
  }

  // Some obfuscated CDNs serve MP4/WebM streams as application/octet-stream or binary without extension
  if (
    (ct.includes('application/octet-stream') || ct === '') &&
    ((contentLength !== undefined && contentLength >= 100_000) ||
      /[?&](?:mime=video|video=|stream=|media=)/i.test(lowerUrl))
  ) {
    return true;
  }

  return false;
}

function scoreCandidate(c: Omit<CapturedCandidate, 'score'>): number {
  let score = 0;
  if (c.isManifest) score += 80;
  if (c.contentType.startsWith('video/')) score += 60;
  if (c.contentType.includes('mpegurl') || c.contentType.includes('dash+xml')) score += 75;
  if (c.sourceKind === 'network') score += 30;
  if (c.sourceKind === 'dom') score += 20;
  if (c.contentLength && c.contentLength > 500_000) score += 35;
  else if (c.contentLength && c.contentLength > 50_000) score += 15;
  if (/[?&](?:token|sig|hash|exp|expires|key|policy)=/i.test(c.url)) score += 15;
  if (c.contentType.startsWith('audio/') || c.ext === 'mp3' || c.ext === 'm4a') score -= 10;
  return score;
}

async function collectFrameMedia(frame: Frame): Promise<{
  mediaUrls: Array<{ url: string; kind: 'dom' | 'resource-timing' }>;
  iframeUrls: string[];
  poster?: string;
}> {
  try {
    return await frame.evaluate(() => {
      const found: Array<{ url: string; kind: 'dom' | 'resource-timing' }> = [];
      const seen = new Set<string>();
      const pushUrl = (u: string | null | undefined, kind: 'dom' | 'resource-timing') => {
        if (!u || typeof u !== 'string') return;
        const clean = u.trim();
        if (!clean || clean.startsWith('blob:') || clean.startsWith('data:') || clean.startsWith('about:')) {
          return;
        }
        try {
          const abs = new URL(clean, window.location.href).toString();
          if ((abs.startsWith('http://') || abs.startsWith('https://')) && !seen.has(abs)) {
            seen.add(abs);
            found.push({ url: abs, kind });
          }
        } catch {
          // ignore
        }
      };

      let poster: string | undefined;
      document.querySelectorAll('video, audio').forEach((el) => {
        const mediaEl = el as HTMLMediaElement;
        pushUrl(mediaEl.currentSrc, 'dom');
        pushUrl(mediaEl.getAttribute('src'), 'dom');
        pushUrl(mediaEl.getAttribute('data-src'), 'dom');
        if (!poster && el.tagName === 'VIDEO') {
          const p = (el as HTMLVideoElement).poster;
          if (p && p.startsWith('http')) poster = p;
        }
      });

      document.querySelectorAll('source').forEach((el) => {
        pushUrl(el.getAttribute('src'), 'dom');
        pushUrl(el.getAttribute('data-src'), 'dom');
      });

      const iframeUrls: string[] = [];
      document.querySelectorAll('iframe').forEach((el) => {
        const src = el.getAttribute('src') || el.getAttribute('data-src');
        if (!src) return;
        try {
          const abs = new URL(src, window.location.href).toString();
          if (abs.startsWith('http://') || abs.startsWith('https://')) {
            iframeUrls.push(abs);
          }
        } catch {
          // ignore
        }
      });

      try {
        const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
        for (const entry of entries) {
          if (
            /\.(m3u8|mpd|mp4|m4v|webm|mov|mp3|m4a)(?:[/?#]|$)/i.test(entry.name) ||
            entry.initiatorType === 'video' ||
            entry.initiatorType === 'audio'
          ) {
            pushUrl(entry.name, 'resource-timing');
          }
        }
      } catch {
        // ignore performance timing limits
      }

      return { mediaUrls: found, iframeUrls, poster };
    });
  } catch {
    return { mediaUrls: [], iframeUrls: [] };
  }
}

async function stimulatePlayControls(page: Page): Promise<void> {
  const selectors = [
    'video',
    'button[aria-label*="play" i]',
    'button[aria-label*="lire" i]',
    '[class*="play-button" i]',
    '[class*="btn-play" i]',
    '[class*="vjs-big-play-button" i]',
    '[class*="jw-display-icon-container" i]',
    '[class*="plyr__control--overlaid" i]',
    '[data-testid*="play" i]',
  ];

  const tryFrameClick = async (frame: Frame) => {
    for (const sel of selectors) {
      try {
        const loc = frame.locator(sel).first();
        if ((await loc.count()) > 0 && (await loc.isVisible())) {
          await loc.click({ timeout: 1200, force: true }).catch(() => {});
          return true;
        }
      } catch {
        // ignore detached/cross-origin click failure
      }
    }
    return false;
  };

  let clicked = await tryFrameClick(page.mainFrame());
  if (!clicked) {
    for (const f of page.frames()) {
      if (f === page.mainFrame()) continue;
      if (await tryFrameClick(f)) {
        clicked = true;
        break;
      }
    }
  }

  // Fallback: trigger HTML5 media play() & click viewport center to wake custom ad/canvas overlays
  if (!clicked) {
    try {
      await page.mouse.click(640, 360);
    } catch {
      // ignore
    }
  }

  for (const f of page.frames()) {
    try {
      await f.evaluate(() => {
        document.querySelectorAll('video, audio').forEach((m) => {
          try {
            const media = m as HTMLMediaElement;
            media.muted = true;
            void media.play().catch(() => {});
          } catch {
            // ignore
          }
        });
      });
    } catch {
      // ignore
    }
  }
}

export async function navigateAndSniffMedia(
  rawUrl: string,
  options?: {
    referer?: string;
    onStepLog?: (line: string) => void;
    timeoutMs?: number;
  }
): Promise<BrowserNavigationResult> {
  const validated = await validateExternalUrl(rawUrl);
  const targetUrl = validated.toString();
  const totalBudgetMs = options?.timeoutMs ?? 28000;

  options?.onStepLog?.(
    `Navigation Chromium headless sur ${validated.hostname} (exécution JS & interception réseau)...`
  );

  let browser: Browser | null = null;
  let context: BrowserContext | null = null;

  const hostAllowCache = new Map<string, boolean>();
  const captured = new Map<string, CapturedCandidate>();
  const interestingClues = new Set<string>();
  const discoveredIframes = new Set<string>();

  const recordCandidate = (raw: {
    url: string;
    contentType: string;
    contentLength?: number;
    status: number;
    referer?: string;
    origin?: string;
    sourceKind: 'network' | 'dom' | 'resource-timing';
  }) => {
    if (!raw.url.startsWith('http://') && !raw.url.startsWith('https://')) return;
    if (STATIC_TRAP_RE.test(raw.url)) return;
    if (!isMediaResponseCandidate(raw.url, raw.contentType, raw.contentLength)) return;
    const ext = guessMediaExt(raw.url, raw.contentType);
    const isManifest = ext === 'm3u8' || ext === 'mpd';
    const nextScore = scoreCandidate({ ...raw, isManifest, ext });
    const prev = captured.get(raw.url);
    if (!prev || nextScore > prev.score) {
      captured.set(raw.url, {
        ...raw,
        isManifest,
        ext,
        score: nextScore,
      });
    }
  };

  try {
    browser = await chromium.launch({
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-blink-features=AutomationControlled',
        '--mute-audio',
      ],
    });

    context = await browser.newContext({
      userAgent: CHROME_USER_AGENT,
      viewport: { width: 1280, height: 720 },
      locale: 'fr-FR',
      ignoreHTTPSErrors: false,
      extraHTTPHeaders: {
        'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7',
        ...(options?.referer ? { Referer: options.referer } : {}),
      },
    });

    await context.addInitScript(() => {
      try {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      } catch {
        // ignore
      }
    });

    // Strict SSRF route guard on every subresource / redirect inside the headless browser
    await context.route('**/*', async (route) => {
      const reqUrl = route.request().url();
      if (
        reqUrl.startsWith('about:') ||
        reqUrl.startsWith('data:') ||
        reqUrl.startsWith('blob:')
      ) {
        await route.continue();
        return;
      }

      try {
        const parsed = new URL(reqUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          await route.abort('accessdenied');
          return;
        }
        const hostKey = parsed.hostname.toLowerCase();
        const cachedAllowed = hostAllowCache.get(hostKey);
        if (cachedAllowed === false) {
          await route.abort('accessdenied');
          return;
        }
        if (cachedAllowed !== true) {
          await validateExternalUrl(reqUrl);
          hostAllowCache.set(hostKey, true);
        }
        await route.continue();
      } catch {
        try {
          const parsed = new URL(reqUrl);
          hostAllowCache.set(parsed.hostname.toLowerCase(), false);
        } catch {
          // ignore
        }
        await route.abort('accessdenied');
      }
    });

    const page = await context.newPage();
    page.setDefaultTimeout(Math.min(18000, totalBudgetMs));

    const attachPageListeners = (targetPage: Page) => {
      targetPage.on('response', async (response) => {
        try {
          const resUrl = response.url();
          const status = response.status();
          if (status >= 400 && status !== 416) return;

          const headers = response.headers();
          const contentType = (headers['content-type'] || '').toLowerCase();
          const lenStr = headers['content-length'];
          const contentLength = lenStr ? Number.parseInt(lenStr, 10) : undefined;
          const reqHeaders = response.request().headers();

          recordCandidate({
            url: resUrl,
            contentType,
            contentLength: Number.isFinite(contentLength) ? contentLength : undefined,
            status,
            referer: reqHeaders.referer || targetPage.url(),
            origin: reqHeaders.origin,
            sourceKind: 'network',
          });

          // Inspect small API JSON responses for hidden stream/manifest URLs
          if (
            contentType.includes('application/json') &&
            (contentLength === undefined || contentLength < 150_000) &&
            !resUrl.includes('google-analytics') &&
            interestingClues.size < 12
          ) {
            const txt = await response.text().catch(() => '');
            if (
              txt &&
              (txt.includes('.m3u8') ||
                txt.includes('.mp4') ||
                txt.includes('.mpd') ||
                txt.includes('video_url') ||
                txt.includes('stream'))
            ) {
              interestingClues.add(`JSON API ${resUrl.slice(0, 140)} -> ${txt.slice(0, 320)}`);
              const embeddedUrls = txt.match(/https?:\/\/[^\s"'\\<>]+?\.(?:m3u8|mpd|mp4|webm|mp3|m4a)(?:[/?#][^\s"'\\<>]*)?/gi);
              if (embeddedUrls) {
                for (const u of embeddedUrls.slice(0, 6)) {
                  recordCandidate({
                    url: u.replace(/\\\//g, '/'),
                    contentType: '',
                    status: 200,
                    referer: targetPage.url(),
                    sourceKind: 'network',
                  });
                }
              }
            }
          }
        } catch {
          // ignore response read errors on aborted frames
        }
      });
    };

    attachPageListeners(page);

    // Close ad popups gracefully while keeping listeners attached momentarily in case a redirect opens a player tab
    context.on('page', (popup) => {
      attachPageListeners(popup);
      setTimeout(() => {
        popup.close().catch(() => {});
      }, 2500);
    });

    await page
      .goto(targetUrl, {
        waitUntil: 'domcontentloaded',
        timeout: Math.min(20000, totalBudgetMs),
      })
      .catch(() => {});

    // Capture initial page title/image before any delayed JS login-wall redirect occurs
    const initialPageInfo = await page
      .evaluate(() => {
        const ogTitle =
          document.querySelector('meta[property="og:title"]')?.getAttribute('content') ||
          document.querySelector('meta[name="twitter:title"]')?.getAttribute('content') ||
          document.title ||
          '';
        const ogDesc =
          document.querySelector('meta[property="og:description"]')?.getAttribute('content') || '';
        const ogImg =
          document.querySelector('meta[property="og:image"]')?.getAttribute('content') ||
          document.querySelector('meta[name="twitter:image"]')?.getAttribute('content') ||
          undefined;
        return { ogTitle: ogTitle.trim(), ogDesc: ogDesc.trim(), ogImg };
      })
      .catch(() => ({ ogTitle: '', ogDesc: '', ogImg: undefined }));

    // Wait for dynamic JS redirects / player bootstrapping
    await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
    await page.waitForTimeout(1800);

    // Inspect initial frames
    for (const frame of page.frames()) {
      const fData = await collectFrameMedia(frame);
      for (const iframeUrl of fData.iframeUrls) discoveredIframes.add(iframeUrl);
      for (const item of fData.mediaUrls) {
        recordCandidate({
          url: item.url,
          contentType: '',
          status: 200,
          referer: page.url(),
          sourceKind: item.kind,
        });
      }
    }

    // Stimulate play button / media elements to trigger lazy XHR/MSE streams
    await stimulatePlayControls(page);
    await page.waitForLoadState('networkidle', { timeout: 4500 }).catch(() => {});
    await page.waitForTimeout(2200);

    // Second frame pass after interaction
    let posterThumb: string | undefined;
    for (const frame of page.frames()) {
      const fData = await collectFrameMedia(frame);
      if (!posterThumb && fData.poster) posterThumb = fData.poster;
      for (const iframeUrl of fData.iframeUrls) discoveredIframes.add(iframeUrl);
      for (const item of fData.mediaUrls) {
        recordCandidate({
          url: item.url,
          contentType: '',
          status: 200,
          referer: page.url(),
          sourceKind: item.kind,
        });
      }
    }

    const finalUrl = page.url().startsWith('http') ? page.url() : targetUrl;
    const rawPageInfo = await page
      .evaluate(() => {
        const ogTitle =
          document.querySelector('meta[property="og:title"]')?.getAttribute('content') ||
          document.querySelector('meta[name="twitter:title"]')?.getAttribute('content') ||
          document.title ||
          '';
        const ogImg =
          document.querySelector('meta[property="og:image"]')?.getAttribute('content') ||
          document.querySelector('meta[name="twitter:image"]')?.getAttribute('content') ||
          undefined;
        return { ogTitle: ogTitle.trim(), ogImg };
      })
      .catch(() => ({ ogTitle: '', ogImg: undefined }));

    const isGoodTitle = (t?: string): t is string =>
      Boolean(
        t &&
          !BAD_TITLE_RE.test(t.trim()) &&
          !/^40[34]\b/i.test(t.trim()) &&
          !/^(?:connexion|log\s*in|sign\s*in)\s*[•·|-]/i.test(t.trim())
      );

    const cleanTitle = isGoodTitle(rawPageInfo.ogTitle)
      ? rawPageInfo.ogTitle
      : isGoodTitle(initialPageInfo.ogTitle)
        ? initialPageInfo.ogTitle
        : initialPageInfo.ogDesc
          ? initialPageInfo.ogDesc.slice(0, 72)
          : undefined;

    const finalOrigin = new URL(finalUrl).origin;
    const cookies = await context.cookies(finalUrl).catch(() => []);
    const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');

    // Sort candidates by priority score and validate external URLs
    const sortedCandidates = Array.from(captured.values()).sort((a, b) => b.score - a.score);
    const formats: ExtractedFormat[] = [];

    for (const cand of sortedCandidates.slice(0, 12)) {
      try {
        await validateExternalUrl(cand.url);
      } catch {
        continue;
      }

      const headers: Record<string, string> = {
        'User-Agent': CHROME_USER_AGENT,
        Referer: cand.referer || finalUrl,
        Origin: cand.origin || finalOrigin,
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      };

      if (cand.ext === 'm3u8' || cand.ext === 'mpd') {
        try {
          const variants =
            cand.ext === 'mpd'
              ? await parseDashManifest(cand.url, headers)
              : await parseHlsManifest(cand.url, headers);
          for (const v of variants) {
            formats.push({
              ...v,
              label: `${v.label} (Navigateur)`,
              headers,
            });
          }
        } catch {
          formats.push({
            id: `browser-mf-${formats.length}`,
            label: `Flux ${cand.ext.toUpperCase()} intercepté (Navigateur IA)`,
            ext: 'mp4',
            resolution: 'Adaptatif',
            hasVideo: true,
            hasAudio: true,
            isManifest: true,
            protocol: cand.ext === 'm3u8' ? 'hls' : 'dash',
            downloadUrl: cand.url,
            method: cand.ext === 'm3u8' ? 'hls-m3u8' : 'dash-mpd',
            headers,
          });
        }
      } else {
        let probed: Awaited<ReturnType<typeof probeWithFfprobe>> | undefined;
        if (formats.length < 3) {
          probed = await probeWithFfprobe(cand.url, headers).catch(() => undefined);
        }
        const hasVideo = probed ? Boolean(probed.vcodec) : !(cand.ext === 'mp3' || cand.ext === 'm4a' || cand.contentType.startsWith('audio/'));
        const hasAudio = probed ? Boolean(probed.acodec) : true;

        // Skip tiny audio-only assets masquerading as .mp4 if FFprobe proves no video stream
        if (probed && !probed.vcodec && cand.ext === 'mp4' && (probed.filesizeBytes ?? cand.contentLength ?? 0) < 250_000) {
          continue;
        }

        const effectiveExt = probed && !probed.vcodec && probed.acodec && cand.ext === 'mp4'
          ? 'mp3'
          : cand.ext;
        const sizeBytes = probed?.filesizeBytes ?? cand.contentLength;
        const sizeMb =
          sizeBytes && sizeBytes > 0
            ? ` · ${(sizeBytes / (1024 * 1024)).toFixed(1)} Mo`
            : '';
        const resLabel = probed?.height ? `${probed.height}p` : hasVideo ? 'Source dynamique' : 'Audio';
        formats.push({
          id: `browser-${formats.length}`,
          label: `Flux Chromium · ${resLabel} · ${effectiveExt.toUpperCase()}${sizeMb}`,
          ext: effectiveExt,
          resolution: resLabel,
          width: probed?.width,
          height: probed?.height,
          vcodec: probed?.vcodec,
          acodec: probed?.acodec,
          bitrateKbps: probed?.bitrateKbps,
          filesizeBytes: sizeBytes,
          hasVideo,
          hasAudio,
          isManifest: false,
          protocol: 'https',
          downloadUrl: cand.url,
          method: 'browser-nav',
          headers,
        });
      }
    }

    const sniffedUrls = sortedCandidates.map((c) => c.url);
    const iframeList = Array.from(discoveredIframes).slice(0, 8);
    const networkClues = Array.from(interestingClues);

    options?.onStepLog?.(
      `Navigateur Chromium : ${formats.length} flux intercepté(s), ${iframeList.length} iframe(s) inspectée(s).`
    );

    const aiContextSummary = [
      `URL finale navigateur: ${finalUrl}`,
      cleanTitle ? `Titre page: ${cleanTitle}` : '',
      iframeList.length > 0 ? `Iframes: ${iframeList.join(', ')}` : '',
      sniffedUrls.length > 0
        ? `Flux médias interceptés: ${sniffedUrls.slice(0, 6).join(' | ')}`
        : 'Aucun flux direct évident intercepté par écoute réseau.',
      networkClues.length > 0 ? `Indices JSON/API:\n${networkClues.join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    return {
      finalUrl,
      title: cleanTitle,
      thumbnailUrl: rawPageInfo.ogImg || initialPageInfo.ogImg || posterThumb,
      formats,
      iframeUrls: iframeList,
      sniffedUrls,
      networkClues,
      aiContextSummary,
    };
  } finally {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
  }
}
