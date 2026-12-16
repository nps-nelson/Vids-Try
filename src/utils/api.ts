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
    : new Error('Connexion temporairement interrompue. Nouvelle tentative automatique en cours.');
}
