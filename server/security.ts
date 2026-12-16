import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';

export const JOB_TEMP_DIR = '/tmp/vidtry_jobs';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.goog',
  '169.254.169.254',
]);

function isPrivateOrReservedIPv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateOrReservedIPv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('::ffff:')) {
    const mappedV4 = normalized.slice(7);
    if (net.isIPv4(mappedV4)) return isPrivateOrReservedIPv4(mappedV4);
  }
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // Unique local fc00::/7
  if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
    return true; // Link-local fe80::/10
  }
  return false;
}

export function isBlockedIpAddress(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return isPrivateOrReservedIPv4(ip);
  if (family === 6) return isPrivateOrReservedIPv6(ip);
  return true;
}

export function extractCleanUrlInput(rawInput: string): string {
  const trimmed = rawInput.trim();
  const attrMatch = trimmed.match(/(?:src|href)\s*=\s*["'](https?:\/\/[^"'\s<>]+)["']/i);
  if (attrMatch?.[1]) {
    return attrMatch[1];
  }
  const urlMatch = trimmed.match(/https?:\/\/[^\s"'<>`\\]+/i);
  if (urlMatch?.[0]) {
    return urlMatch[0].replace(/[),.;]+$/, '');
  }
  return trimmed;
}

export async function validateExternalUrl(rawUrl: string): Promise<URL> {
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new Error('URL manquante ou invalide.');
  }
  const cleaned = extractCleanUrlInput(rawUrl);
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error('Format URL invalide. Utilisez un lien http:// ou https://.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Protocole non autorisé : seuls http et https sont acceptés.');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname || BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error('Hôte réseau privé ou réservé interdit.');
  }

  if (net.isIP(hostname)) {
    if (isBlockedIpAddress(hostname)) {
      throw new Error('Adresse IP privée ou locale interdite.');
    }
    return parsed;
  }

  try {
    const records = await dns.lookup(hostname, { all: true, verbatim: true });
    if (!records || records.length === 0) {
      throw new Error(`Impossible de résoudre le nom de domaine : ${hostname}`);
    }
    for (const record of records) {
      if (isBlockedIpAddress(record.address)) {
        throw new Error('La résolution DNS pointe vers une adresse réseau privée ou interdite.');
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('interdite')) {
      throw err;
    }
    throw new Error(`Échec de résolution DNS pour ${hostname}`);
  }

  return parsed;
}

export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  maxRedirects = 5,
  timeoutMs = 20000
): Promise<{ response: Response; finalUrl: string; redirectChain: string[] }> {
  let currentUrl = rawUrl;
  const redirectChain: string[] = [];

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validated = await validateExternalUrl(currentUrl);
    redirectChain.push(validated.toString());

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response: Response;
    try {
      response = await fetch(validated.toString(), {
        ...init,
        redirect: 'manual',
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        return { response, finalUrl: validated.toString(), redirectChain };
      }
      currentUrl = new URL(location, validated).toString();
      continue;
    }

    return { response, finalUrl: validated.toString(), redirectChain };
  }

  throw new Error('Trop de redirections HTTP consécutives.');
}

export function sanitizeFilename(name: string, fallback = 'video'): string {
  const cleaned = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 96);
  return cleaned || fallback;
}

export function resolveConfinedPath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Chemin de fichier hors du répertoire autorisé.');
  }
  return resolvedTarget;
}

export function isValidGitHubRepoSlug(slug: string): boolean {
  return /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(slug.trim());
}
