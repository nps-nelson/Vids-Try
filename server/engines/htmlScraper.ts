import * as cheerio from 'cheerio';
import type { ExtractedFormat } from '../types.ts';
import { safeFetch, validateExternalUrl } from '../security.ts';

const DEFAULT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7',
};

export interface HtmlScrapeResult {
  finalUrl: string;
  title: string;
  thumbnailUrl?: string;
  description?: string;
  formats: ExtractedFormat[];
  iframeUrls: string[];
  rawSnippetForAi: string;
}

function unescapeMediaUrl(raw: string): string {
  return raw
    .replace(/\\u002F/gi, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u003D/gi, '=')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .trim();
}

function guessExtension(urlStr: string, mime?: string): string {
  const lower = urlStr.split('?')[0].toLowerCase();
  if (lower.endsWith('.m3u8') || mime?.includes('mpegurl')) return 'm3u8';
  if (lower.endsWith('.mpd') || mime?.includes('dash+xml')) return 'mpd';
  if (lower.endsWith('.webm') || mime?.includes('webm')) return 'webm';
  if (lower.endsWith('.mov') || mime?.includes('quicktime')) return 'mov';
  if (lower.endsWith('.mp3') || mime?.includes('mpeg')) return 'mp3';
  if (lower.endsWith('.m4a') || mime?.includes('mp4a')) return 'm4a';
  return 'mp4';
}

export async function scrapeWebpageMedia(
  rawUrl: string,
  options?: { referer?: string; depth?: number }
): Promise<HtmlScrapeResult> {
  const depth = options?.depth ?? 0;
  const headers: Record<string, string> = { ...DEFAULT_HEADERS };
  if (options?.referer) {
    headers.Referer = options.referer;
  }

  const { response, finalUrl } = await safeFetch(rawUrl, { headers }, 5, 18000);
  const contentType = (response.headers.get('content-type') || '').toLowerCase();

  // Capture session cookies from Set-Cookie headers so CDN/HLS requests pass cookie checks
  const setCookies = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [];
  const cookiePairStr = setCookies
    .map((c) => c.split(';')[0]?.trim())
    .filter(Boolean)
    .join('; ');

  const pageOrigin = new URL(finalUrl).origin;
  const mediaHeaders: Record<string, string> = {
    Referer: finalUrl,
    Origin: pageOrigin,
    'User-Agent': DEFAULT_HEADERS['User-Agent'],
    ...(cookiePairStr ? { Cookie: cookiePairStr } : {}),
  };

  // If the URL directly serves a video/audio/manifest, return it immediately
  if (
    contentType.startsWith('video/') ||
    contentType.startsWith('audio/') ||
    contentType.includes('mpegurl') ||
    contentType.includes('dash+xml')
  ) {
    const ext = guessExtension(finalUrl, contentType);
    const isManifest = ext === 'm3u8' || ext === 'mpd';
    return {
      finalUrl,
      title: decodeURIComponent(finalUrl.split('/').pop()?.split('?')[0] || 'Flux média direct'),
      formats: [
        {
          id: `direct-head-0`,
          label: `Flux direct ${ext.toUpperCase()}`,
          ext: isManifest ? 'mp4' : ext,
          hasVideo: !contentType.startsWith('audio/'),
          hasAudio: true,
          isManifest,
          protocol: isManifest ? ext : 'https',
          downloadUrl: finalUrl,
          method: isManifest ? (ext === 'm3u8' ? 'hls-m3u8' : 'dash-mpd') : 'html-dom',
        },
      ],
      iframeUrls: [],
      rawSnippetForAi: `Direct media content-type: ${contentType} at ${finalUrl}`,
    };
  }

  const html = await response.text();
  const $ = cheerio.load(html);

  const rawTitle =
    $('meta[property="og:title"]').attr('content') ||
    $('meta[name="twitter:title"]').attr('content') ||
    $('title').first().text().trim() ||
    '';

  const BAD_TITLE_RE = /^(?:404|403|non trouvé|not found|access denied|just a moment|attention required|error|untitled)$/i;
  const title =
    rawTitle && !BAD_TITLE_RE.test(rawTitle.trim()) && !/^40[34]\b/i.test(rawTitle.trim())
      ? rawTitle.trim()
      : new URL(finalUrl).hostname;

  const thumbnailUrl =
    $('meta[property="og:image"]').attr('content') ||
    $('meta[name="twitter:image"]').attr('content') ||
    $('video').first().attr('poster') ||
    undefined;

  const description =
    $('meta[property="og:description"]').attr('content') ||
    $('meta[name="description"]').attr('content') ||
    undefined;

  const candidateUrls = new Map<string, { label: string; mime?: string; quality?: string }>();

  const STATIC_ASSET_TRAP_RE =
    /(?:\/rsrc\.php\/|static\.cdninstagram\.com\/rsrc|static\.xx\.fbcdn\.net\/rsrc|\/captcha\/|recaptcha|hcaptcha|turnstile|audio[-_]?challenge|challenge[-_]?audio|\/(?:beep|ding|chime|notification|alert|silence|blank)\.(?:mp3|mp4|wav|ogg)(?:[?#]|$))/i;

  const addCandidate = (rawCandidate: string | undefined, label: string, mime?: string, quality?: string) => {
    if (!rawCandidate) return;
    const unescaped = unescapeMediaUrl(rawCandidate);
    if (!unescaped || unescaped.startsWith('blob:') || unescaped.startsWith('data:')) return;
    try {
      const resolved = new URL(unescaped, finalUrl).toString();
      if (!resolved.startsWith('http://') && !resolved.startsWith('https://')) return;
      if (STATIC_ASSET_TRAP_RE.test(resolved)) return;
      if (!candidateUrls.has(resolved)) {
        candidateUrls.set(resolved, { label, mime, quality });
      }
    } catch {
      // ignore invalid URL fragments
    }
  };

  // 1. HTML5 <video>, <audio>, <source>
  $('video, audio').each((_, el) => {
    addCandidate($(el).attr('src'), 'Balise HTML5 média');
    addCandidate($(el).attr('data-src'), 'Balise média data-src');
  });
  $('video source, audio source, source').each((_, el) => {
    addCandidate(
      $(el).attr('src') || $(el).attr('data-src'),
      `Balise <source>${$(el).attr('label') ? ` (${$(el).attr('label')})` : ''}`,
      $(el).attr('type'),
      $(el).attr('res') || $(el).attr('size') || $(el).attr('label')
    );
  });

  // 2. OpenGraph & Twitter Card video/audio meta tags
  const ogMetaSelectors = [
    'meta[property="og:video"]',
    'meta[property="og:video:url"]',
    'meta[property="og:video:secure_url"]',
    'meta[property="og:audio"]',
    'meta[property="og:audio:url"]',
    'meta[property="og:audio:secure_url"]',
    'meta[name="twitter:player:stream"]',
  ];
  for (const sel of ogMetaSelectors) {
    $(sel).each((_, el) => {
      addCandidate($(el).attr('content'), 'Métadonnée OpenGraph / Twitter');
    });
  }

  // 3. Schema.org JSON-LD VideoObject / AudioObject
  $('script[type="application/ld+json"]').each((_, el) => {
    const rawJson = $(el).text();
    if (!rawJson) return;
    try {
      const parsed = JSON.parse(rawJson);
      const nodes = Array.isArray(parsed) ? parsed : [parsed];
      for (const node of nodes) {
        if (node?.contentUrl) addCandidate(String(node.contentUrl), 'JSON-LD contentUrl');
        if (node?.embedUrl) addCandidate(String(node.embedUrl), 'JSON-LD embedUrl');
        if (node?.audio?.contentUrl) addCandidate(String(node.audio.contentUrl), 'JSON-LD audio');
      }
    } catch {
      // ignore malformed ld+json
    }
  });

  // Unescape JSON/RSC strings across HTML so embedded URLs inside Next.js/player scripts are readable
  const unescapedHtml = html
    .replace(/\\u002F/gi, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u003A/gi, ':')
    .replace(/\\u003D/gi, '=')
    .replace(/\\\//g, '/');

  // 4. Scan common player/hydration config keys FIRST (preserves full signed paths + query tokens)
  const keyRegex =
    /["'](?:hd_src|sd_src|video_url|videoUrl|audio_url|audioUrl|media_url|mediaUrl|mp3_url|mp4_url|hls_url|playAddr|downloadAddr|contentUrl|streamUrl|stream_url|hlsUrl|mp4Url|dashUrl|play_url|download_url|cdn_url|file)["']\s*:\s*["'](https?:[^"']+)["']/gi;
  let keyMatch: RegExpExecArray | null;
  while ((keyMatch = keyRegex.exec(unescapedHtml)) !== null) {
    addCandidate(keyMatch[1], 'Configuration lecteur JS');
  }

  // 5. Deep regex scanning across scripts and inline attributes (capturing full /index.m3u8?token=... tails)
  const mediaRegex =
    /(?:https?:\/\/|\/\/)[^\s"'<>\\`]+?\.(?:mp4|webm|mov|m4v|m3u8|mpd|mp3|m4a)(?:\/[^\s"'<>\\`]*|\?[^\s"'<>\\`]*)?/gi;
  const matches = unescapedHtml.match(mediaRegex) ?? [];
  for (const m of matches.slice(0, 60)) {
    const normalized = m.startsWith('//') ? `https:${m}` : m;
    addCandidate(normalized, 'Extraction script/DOM');
  }

  // 6. Base64-encoded URLs inside atob(...) or data-video64
  const atobRegex = /atob\(\s*["']([A-Za-z0-9+/=]{16,400})["']\s*\)/g;
  let b64Match: RegExpExecArray | null;
  while ((b64Match = atobRegex.exec(html)) !== null) {
    try {
      const decoded = Buffer.from(b64Match[1], 'base64').toString('utf8');
      if (decoded.startsWith('http://') || decoded.startsWith('https://')) {
        addCandidate(decoded, 'Décodage Base64 (atob)');
      }
    } catch {
      // ignore invalid base64
    }
  }

  // Prune broken truncated URLs when a fuller signed/manifest URL starts with the same prefix
  const allUrls = Array.from(candidateUrls.keys());
  for (const u of allUrls) {
    if (allUrls.some((other) => other !== u && (other.startsWith(`${u}/`) || other.startsWith(`${u}?`)))) {
      candidateUrls.delete(u);
    }
  }

  // 7. Collect embedded iframes (and probe up to 2 safe iframes at depth 0)
  const iframeUrls: string[] = [];
  $('iframe').each((_, el) => {
    const src = $(el).attr('src') || $(el).attr('data-src');
    if (!src) return;
    try {
      const abs = new URL(src, finalUrl).toString();
      if (abs.startsWith('http://') || abs.startsWith('https://')) {
        iframeUrls.push(abs);
      }
    } catch {
      // ignore
    }
  });

  const formats: ExtractedFormat[] = [];
  let idx = 0;
  for (const [urlStr, meta] of candidateUrls.entries()) {
    try {
      await validateExternalUrl(urlStr);
    } catch {
      continue;
    }
    const ext = guessExtension(urlStr, meta.mime);
    const isManifest = ext === 'm3u8' || ext === 'mpd';
    const hasSignedQuery = /[?&](?:hash|token|sig|validfrom|validto|exp|expires|key|policy)=/i.test(urlStr);
    const inferredHeightMatch = urlStr.match(/(?:^|[/_-])(2160|1440|1080|720|480|360|240)p?(?:[/_.-]|$)/i);
    const inferredHeight = inferredHeightMatch ? Number.parseInt(inferredHeightMatch[1], 10) : undefined;

    formats.push({
      id: `html-${depth}-${idx++}`,
      label: `${meta.quality || (inferredHeight ? `${inferredHeight}p` : '') ? `${meta.quality || `${inferredHeight}p`} · ` : ''}${ext.toUpperCase()} — ${meta.label}`,
      ext: isManifest ? 'mp4' : ext,
      resolution: meta.quality || (inferredHeight ? `${inferredHeight}p` : isManifest ? 'Adaptatif' : 'Source web'),
      height: inferredHeight,
      hasVideo: ext !== 'mp3' && ext !== 'm4a',
      hasAudio: true,
      isManifest,
      protocol: isManifest ? ext : 'https',
      downloadUrl: urlStr,
      method: ext === 'm3u8' ? 'hls-m3u8' : ext === 'mpd' ? 'dash-mpd' : 'html-dom',
      headers: { ...mediaHeaders },
      ...(hasSignedQuery ? { bitrateKbps: inferredHeight ? inferredHeight * 4 : 2500 } : {}),
    });
  }

  // Prefer signed/manifest URLs and higher resolutions first
  formats.sort((a, b) => {
    const aManifest = a.isManifest ? 1 : 0;
    const bManifest = b.isManifest ? 1 : 0;
    if (aManifest !== bManifest) return bManifest - aManifest;
    return (b.height ?? 0) - (a.height ?? 0);
  });

  // Follow safe embedded iframes (depth 0 -> 1)
  if (depth === 0 && iframeUrls.length > 0) {
    for (const iframeUrl of iframeUrls.slice(0, 2)) {
      try {
        const sub = await scrapeWebpageMedia(iframeUrl, { referer: finalUrl, depth: 1 });
        for (const f of sub.formats) {
          if (!formats.some((existing) => existing.downloadUrl === f.downloadUrl)) {
            formats.push({
              ...f,
              label: `${f.label} (Iframe)`,
            });
          }
        }
      } catch {
        // skip blocked or unreachable iframe
      }
    }
  }

  // Build concise script/meta snippet for AI deep inspection if needed
  const scriptSnippets: string[] = [];
  $('script').each((_, el) => {
    const txt = $(el).text().trim();
    if (
      txt &&
      (txt.includes('m3u8') ||
        txt.includes('.mp4') ||
        txt.includes('.mpd') ||
        txt.includes('video') ||
        txt.includes('player'))
    ) {
      scriptSnippets.push(txt.slice(0, 1200));
    }
  });

  const rawSnippetForAi = [
    `URL: ${finalUrl}`,
    `Title: ${title}`,
    `Iframes: ${iframeUrls.slice(0, 5).join(', ')}`,
    `Scripts excerpts:\n${scriptSnippets.slice(0, 4).join('\n---\n').slice(0, 4500)}`,
  ].join('\n');

  return {
    finalUrl,
    title,
    thumbnailUrl: thumbnailUrl ? new URL(thumbnailUrl, finalUrl).toString() : undefined,
    description,
    formats,
    iframeUrls: iframeUrls.slice(0, 8),
    rawSnippetForAi,
  };
}
