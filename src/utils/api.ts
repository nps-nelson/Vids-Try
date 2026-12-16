const LOCAL_SESSION_KEY = 'vidtry_local_session_v1';
const LOCAL_SERVER_URL_KEY = 'vidtry_server_url_v1';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function isNativeWebViewOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as {
    Capacitor?: { isNativePlatform?: () => boolean };
    VidTryAndroid?: unknown;
  };
  if (win.VidTryAndroid || win.Capacitor?.isNativePlatform?.()) return true;
  const proto = window.location.protocol;
  return proto === 'capacitor:' || proto === 'file:';
}

export function getApiBaseUrl(): string {
  try {
    const saved = localStorage.getItem(LOCAL_SERVER_URL_KEY)?.trim();
    if (saved) return saved.replace(/\/+$/, '');
  } catch {
    // ignore storage read error
  }

  const envUrl = (import.meta.env.VITE_API_BASE_URL || '').trim();
  if (envUrl && isNativeWebViewOrigin()) {
    return envUrl.replace(/\/+$/, '');
  }
  if (isNativeWebViewOrigin()) {
    return 'https://vid-try-server.onrender.com';
  }
  if (
    envUrl &&
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') &&
    window.location.port !== '3000'
  ) {
    return envUrl.replace(/\/+$/, '');
  }
  return '';
}

export function setApiBaseUrl(url: string): void {
  try {
    const clean = url.trim().replace(/\/+$/, '');
    if (!clean) localStorage.removeItem(LOCAL_SERVER_URL_KEY);
    else localStorage.setItem(LOCAL_SERVER_URL_KEY, clean);
  } catch {
    // ignore storage write error
  }
}

export function resolveApiUrl(pathOrUrl: string): string {
  if (!pathOrUrl.startsWith('/')) return pathOrUrl;
  const base = getApiBaseUrl();
  return base ? `${base}${pathOrUrl}` : pathOrUrl;
}

function generateRandomSessionToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `vt_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `vt_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

/**
 * Anonymous, random local browser session ID used strictly to isolate
 * temporary server relays per device without any login or user account.
 * Rotates / expires automatically after 30 days.
 */
export function getLocalSessionId(): string {
  try {
    const raw = localStorage.getItem(LOCAL_SESSION_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { id?: string; expiresAt?: number };
      if (
        parsed?.id &&
        /^[a-zA-Z0-9_-]{12,80}$/.test(parsed.id) &&
        typeof parsed.expiresAt === 'number' &&
        parsed.expiresAt > Date.now()
      ) {
        return parsed.id;
      }
    }
  } catch {
    // ignore storage read error
  }

  const fresh = generateRandomSessionToken();
  try {
    localStorage.setItem(
      LOCAL_SESSION_KEY,
      JSON.stringify({ id: fresh, expiresAt: Date.now() + SESSION_TTL_MS })
    );
  } catch {
    // ignore storage write error
  }
  return fresh;
}

export function getSessionHeaders(): Record<string, string> {
  return {
    'X-VidTry-Session': getLocalSessionId(),
  };
}

export function isNativeApkRuntime(): boolean {
  return isNativeWebViewOrigin();
}

export function isAuthProxyUrl(url: string): boolean {
  const lower = (url || '').toLowerCase();
  return (
    lower.includes('ais-pre-') ||
    lower.includes('ais-dev-') ||
    lower.includes('__cookie_check') ||
    lower.includes('accounts.google.com')
  );
}

export class ServerConfigError extends Error {
  code: 'auth_proxy' | 'unreachable' | 'http_error';

  constructor(message: string, code: 'auth_proxy' | 'unreachable' | 'http_error') {
    super(message);
    this.name = 'ServerConfigError';
    this.code = code;
  }
}

export async function parseApiJson<T>(res: Response): Promise<T> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const redirectedToAuth =
    res.url.includes('__cookie_check') ||
    res.url.includes('accounts.google.com') ||
    contentType.includes('text/html');

  if (redirectedToAuth) {
    throw new ServerConfigError(
      'Serveur bloqué par authentification AI Studio. Déployez le serveur publiquement (Render/Railway) puis entrez son URL dans Réglages → Moteurs du serveur.',
      'auth_proxy'
    );
  }

  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    if (!res.ok) {
      throw new ServerConfigError(`Erreur serveur (HTTP ${res.status}).`, 'http_error');
    }
    throw new ServerConfigError('Réponse serveur invalide.', 'http_error');
  }

  if (!res.ok) {
    const msg =
      typeof data === 'object' &&
      data !== null &&
      'error' in data &&
      typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Erreur serveur (HTTP ${res.status}).`;
    throw new ServerConfigError(msg, 'http_error');
  }

  return data as T;
}

export async function testServerConnection(baseUrl?: string): Promise<{
  ok: boolean;
  code?: 'auth_proxy' | 'unreachable' | 'http_error';
  message: string;
}> {
  const cleanBase = (baseUrl !== undefined ? baseUrl : getApiBaseUrl()).trim().replace(/\/+$/, '');
  const target = cleanBase ? `${cleanBase}/api/capabilities` : '/api/capabilities';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(target, {
      credentials: 'same-origin',
      signal: controller.signal,
    });
    clearTimeout(timer);
    await parseApiJson(res);
    return { ok: true, message: 'Serveur connecté et opérationnel.' };
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof ServerConfigError) {
      return { ok: false, code: err.code, message: err.message };
    }
    if (isAuthProxyUrl(cleanBase)) {
      return {
        ok: false,
        code: 'auth_proxy',
        message: 'Cette URL AI Studio est privée et bloquée depuis un APK. Utilisez une URL publique.',
      };
    }
    return {
      ok: false,
      code: 'unreachable',
      message: 'Serveur inaccessible. Vérifiez l’URL publique et la connexion internet.',
    };
  }
}

export async function resilientFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
  retries = 2,
  timeoutMs = 45000
): Promise<Response> {
  const resolvedInput = typeof input === 'string' ? resolveApiUrl(input) : input;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(resolvedInput, {
        ...init,
        credentials: init.credentials ?? 'same-origin',
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.status >= 500 && attempt < retries) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
        continue;
      }
      return res;
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
      }
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error('Serveur inaccessible. Vérifiez votre connexion ou l’URL du serveur.');
}
