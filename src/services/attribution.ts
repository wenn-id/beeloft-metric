import { apiRequest } from './api';

const VISITOR_STORAGE_KEY = 'bm_visitor_id';
const SESSION_STORAGE_KEY = 'bm_session_id';
const COOKIE_PREVIEW_KEY = 'bm_cookie_preview';

function getStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function setStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage unavailability
  }
}

/**
 * The browser's one visitor id. Created here when missing so that every producer on the page
 * (session bootstrap, public SmartLink view and click) reports the same id whichever runs first.
 */
export function getOrCreateVisitorId(): string {
  const existing = getStored(VISITOR_STORAGE_KEY);
  if (existing) return existing;
  const bytes = new Uint8Array(8);
  try {
    window.crypto.getRandomValues(bytes);
  } catch {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  const created = `vis-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
  setStored(VISITOR_STORAGE_KEY, created);
  return created;
}

const SENSITIVE_ROUTE_PREFIXES = [
  '/new-password',
  '/activate-user',
  '/activate-collaborator',
  '/oauth'
];

function sanitizeClientPath(raw: string): string {
  const withoutHash = raw.split('#')[0] || '/';
  const pathname = withoutHash.split('?')[0] || '/';
  const normalized = pathname.startsWith('/') ? pathname : `/${pathname}`;
  if (SENSITIVE_ROUTE_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return '/auth/redacted';
  }
  return normalized.slice(0, 240);
}

function sanitizeClientReferrer(raw: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (SENSITIVE_ROUTE_PREFIXES.some((prefix) => parsed.pathname.startsWith(prefix))) {
      return parsed.origin;
    }
    return `${parsed.origin}${parsed.pathname}`.slice(0, 240);
  } catch {
    return null;
  }
}

export async function initAttributionSession(path: string): Promise<{
  visitorId: string;
  sessionId: string;
  cookie: string;
}> {
  const params = new URLSearchParams(window.location.search);
  const existingVisitor = getOrCreateVisitorId();
  const res = await apiRequest<{
    visitorId: string;
    sessionId: string;
    cookie: string;
  }>('/s/session', {
    method: 'POST',
    body: JSON.stringify({
      visitorId: existingVisitor,
      path: sanitizeClientPath(path),
      utmSource: params.get('utm_source'),
      utmMedium: params.get('utm_medium'),
      referral: sanitizeClientReferrer(document.referrer || '')
    })
  });

  setStored(VISITOR_STORAGE_KEY, res.visitorId);
  setStored(SESSION_STORAGE_KEY, res.sessionId);
  setStored(COOKIE_PREVIEW_KEY, res.cookie);
  return res;
}

export async function trackAttributionEvent(
  eventName: string,
  path: string
): Promise<void> {
  const safePath = sanitizeClientPath(path);
  if (safePath === '/auth/redacted') return;
  const visitorId = getStored(VISITOR_STORAGE_KEY) || 'vis-anon';
  const sessionId = getStored(SESSION_STORAGE_KEY) || 'ses-anon';
  const params = new URLSearchParams(window.location.search);

  await apiRequest('/s', {
    method: 'POST',
    body: JSON.stringify({
      visitorId,
      sessionId,
      path: safePath,
      eventName,
      utmSource: params.get('utm_source'),
      utmMedium: params.get('utm_medium'),
      referral: sanitizeClientReferrer(document.referrer || '')
    })
  }).catch(() => undefined);
}

export async function trackTelemetry(eventName: string, path: string): Promise<void> {
  const safePath = sanitizeClientPath(path);
  if (safePath === '/auth/redacted') return;
  const visitorId = getStored(VISITOR_STORAGE_KEY) || 'vis-anon';
  const sessionId = getStored(SESSION_STORAGE_KEY) || 'ses-anon';
  await apiRequest('/p', {
    method: 'POST',
    body: JSON.stringify({ visitorId, sessionId, path: safePath, eventName })
  }).catch(() => undefined);
}

export function getAttributionSnapshot(): {
  visitorId: string | null;
  sessionId: string | null;
  cookie: string | null;
} {
  return {
    visitorId: getStored(VISITOR_STORAGE_KEY),
    sessionId: getStored(SESSION_STORAGE_KEY),
    cookie: getStored(COOKIE_PREVIEW_KEY)
  };
}
