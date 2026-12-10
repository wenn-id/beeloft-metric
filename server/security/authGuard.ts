import { randomToken, sha256Hex } from './crypto.js';
import { OAUTH_ACCESS_PREFIX, verifyOAuthAccessToken } from '../services/mcpOAuth.js';
import { runAtomicUserMutation } from '../storage/concurrency.js';
import { evaluateUserTrialStatus } from '../workspaceTemplate.js';
import {
  WorkspaceConflictError,
  type EdgeEnv,
  type PlatformRepository,
  type RouteReply,
  type RouteRequest,
  type UserAccountRow,
  type UserHydrationOptions,
  type UserProfile
} from '../types.js';

export const SESSION_COOKIE_NAME = '_bm_session';
const SESSION_TTL_SECONDS = 30 * 24 * 3600; // 30 days

export const DEFAULT_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "form-action 'self'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https://media.voution.com https:",
  "font-src 'self' data: https://fonts.gstatic.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "script-src 'self' https://challenges.cloudflare.com",
  "frame-src 'self' https://challenges.cloudflare.com",
  "child-src 'self' https://challenges.cloudflare.com",
  "connect-src 'self' https://media.voution.com https://challenges.cloudflare.com"
].join('; ');

export function readStringField(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function sanitizeDisplayName(
  raw: unknown,
  opts: { minLen?: number; maxLen?: number; label?: string } = {}
): { ok: true; value: string } | { ok: false; error: string } {
  const minLen = opts.minLen ?? 2;
  const maxLen = opts.maxLen ?? 80;
  const label = opts.label ?? 'Name';
  if (typeof raw !== 'string') {
    return { ok: false, error: `${label} must be a plain text string.` };
  }
  if (/[\x00-\x1f\x7f]/.test(raw)) {
    return { ok: false, error: `${label} cannot contain line breaks or control characters.` };
  }
  if (/[<>]/.test(raw)) {
    return { ok: false, error: `${label} cannot contain HTML angle brackets (< or >).` };
  }
  const trimmed = raw.trim();
  if (trimmed.length < minLen) {
    return {
      ok: false,
      error:
        minLen <= 1
          ? `${label} is required.`
          : `${label} must contain at least ${minLen} characters.`
    };
  }
  if (trimmed.length > maxLen) {
    return { ok: false, error: `${label} must be ${maxLen} characters or fewer.` };
  }
  return { ok: true, value: trimmed };
}

export function presentSafeUserProfile(
  profile: UserProfile
): Omit<UserProfile, 'passwordHash' | 'apiToken'> {
  const { passwordHash: _ignoredHash, apiToken: _ignoredToken, ...safeUser } = profile;
  return safeUser;
}

export function assertTrustedBrowserOrigin(req: RouteRequest, reply: RouteReply): boolean {
  const originHeader = req.headers?.origin?.trim();
  if (originHeader) {
    if (!isTrustedOrigin(originHeader, req.env)) {
      reply.code(403);
      return false;
    }
    return true;
  }
  const refererHeader = req.headers?.referer?.trim();
  if (refererHeader) {
    try {
      const refOrigin = new URL(refererHeader).origin;
      if (!isTrustedOrigin(refOrigin, req.env)) {
        reply.code(403);
        return false;
      }
    } catch {
      reply.code(403);
      return false;
    }
  }
  return true;
}

function parseConfiguredOrigin(rawUrl?: string | null): string | null {
  const clean = rawUrl?.trim();
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.origin.toLowerCase();
    }
    return null;
  } catch {
    return null;
  }
}

export function isTrustedOrigin(originHeader: string | null | undefined, env?: EdgeEnv): boolean {
  if (!originHeader) return false;
  const clean = originHeader.replace(/\/+$/, '').toLowerCase();
  const configured = parseConfiguredOrigin(env?.PUBLIC_APP_URL);
  if (configured && clean === configured) return true;
  if (
    clean === 'https://voution.com' ||
    clean === 'https://www.voution.com' ||
    clean === 'https://beeloftmetric.biz.id' ||
    clean === 'https://www.beeloftmetric.biz.id' ||
    /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(clean)
  ) {
    return true;
  }
  return false;
}

export function resolveTrustedHostOrigin(
  headers?: Record<string, string | undefined>,
  env?: EdgeEnv
): string {
  const configured = parseConfiguredOrigin(env?.PUBLIC_APP_URL);
  if (configured) return configured;

  const rawHost = headers?.host?.trim().toLowerCase() || '';
  if (rawHost) {
    const isLocal = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(rawHost);
    const isProdDomain =
      rawHost === 'voution.com' ||
      rawHost === 'www.voution.com' ||
      rawHost === 'beeloftmetric.biz.id' ||
      rawHost === 'www.beeloftmetric.biz.id';
    if (isLocal) {
      return `http://${rawHost}`;
    }
    if (isProdDomain) {
      return `https://${rawHost}`;
    }
  }

  return 'http://127.0.0.1:4000';
}

export function getRequestOrigin(req: RouteRequest): string {
  const configured = parseConfiguredOrigin(req.env?.PUBLIC_APP_URL);
  if (configured) return configured;
  if (req.origin && isTrustedOrigin(req.origin, req.env)) {
    return req.origin.replace(/\/+$/, '');
  }
  const resolved = resolveTrustedHostOrigin(req.headers, req.env);
  if (resolved) return resolved;
  return 'https://voution.com';
}

export function isHttpsRequest(req: RouteRequest): boolean {
  const origin = getRequestOrigin(req);
  return origin.startsWith('https://');
}

export function getClientIp(req: RouteRequest): string {
  const cfIp = req.headers?.['cf-connecting-ip']?.trim();
  if (cfIp) return cfIp;
  const xff = req.headers?.['x-forwarded-for']?.split(',')[0]?.trim();
  if (xff) return xff;
  return req.ip || 'unknown';
}

export async function enforceRateLimit(params: {
  repo: PlatformRepository;
  reply: RouteReply;
  bucketKey: string;
  maxHits: number;
  windowSeconds: number;
  message?: string;
  /** Called on a rejected request with its position past the limit (1 = first rejected hit). */
  onRejected?: (overBy: number) => Promise<void>;
}): Promise<{ error: string } | null> {
  const res = await params.repo.checkRateLimit(
    params.bucketKey,
    params.maxHits,
    params.windowSeconds
  );
  params.reply.header('X-RateLimit-Remaining', String(res.remaining));
  params.reply.header('X-RateLimit-Reset', String(Math.ceil(res.resetAtMs / 1000)));
  if (!res.allowed) {
    const retrySec = Math.max(1, Math.ceil((res.resetAtMs - Date.now()) / 1000));
    params.reply.header('Retry-After', String(retrySec));
    params.reply.code(429);
    if (params.onRejected) await params.onRejected(res.count - params.maxHits);
    return {
      error: params.message || `Too many requests. Please retry after ${retrySec} seconds.`
    };
  }
  return null;
}

export function sanitizeExternalUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if (proto === 'https:' || proto === 'http:' || proto === 'mailto:' || proto === 'tel:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

const REBINDING_DNS_SUFFIXES = [
  '.nip.io',
  '.sslip.io',
  '.xip.io',
  '.localtest.me',
  '.lvh.me',
  '.vcap.me',
  '.traefik.me'
];

const SELF_ORIGIN_HOSTS = ['voution.com', 'beeloftmetric.biz.id'];

export function isRebindingOrInternalHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/\.+$/, '').replace(/^\[|\]$/g, '');
  if (!host || !host.includes('.')) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  if (host.includes(':')) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa') ||
    host === 'metadata.google.internal'
  ) {
    return true;
  }
  if (REBINDING_DNS_SUFFIXES.some((suffix) => host === suffix.slice(1) || host.endsWith(suffix))) {
    return true;
  }
  return false;
}

function isPrivateIpv4Octets(a: number, b: number, c: number, d: number): boolean {
  if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud IMDS
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (!ip) return true;

  // Standard dotted IPv4
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    const parts = ip.split('.').map((p) => Number(p));
    return isPrivateIpv4Octets(parts[0], parts[1], parts[2], parts[3]);
  }

  // IPv6 checks (including IPv4-mapped ::ffff:a.b.c.d / ::ffff:xxxx:xxxx and NAT64 64:ff9b::)
  if (ip.includes(':')) {
    if (ip === '::' || ip === '::1') return true;
    const mappedDot = ip.match(/^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (mappedDot) {
      return isPrivateIpv4Octets(
        Number(mappedDot[1]),
        Number(mappedDot[2]),
        Number(mappedDot[3]),
        Number(mappedDot[4])
      );
    }
    const mappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      return isPrivateIpv4Octets((hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff);
    }
    const nat64Dot = ip.match(/^64:ff9b::(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (nat64Dot) {
      return isPrivateIpv4Octets(
        Number(nat64Dot[1]),
        Number(nat64Dot[2]),
        Number(nat64Dot[3]),
        Number(nat64Dot[4])
      );
    }
    const firstHextet = ip.split(':')[0] || '0';
    const firstVal = parseInt(firstHextet, 16);
    if (!Number.isFinite(firstVal)) return true;
    if ((firstVal & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((firstVal & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((firstVal & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
    if ((firstVal & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (ip.startsWith('2001:db8:')) return true; // documentation
    if (ip.startsWith('100::')) return true; // discard-only
    return false;
  }

  return true;
}

export function sanitizePublicHttpsUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol.toLowerCase() !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.port && parsed.port !== '443' && parsed.port !== '8443') return null;

    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '').replace(/^\[|\]$/g, '');
    if (isRebindingOrInternalHost(host)) return null;
    if (SELF_ORIGIN_HOSTS.some((selfHost) => host === selfHost || host.endsWith(`.${selfHost}`))) {
      return null;
    }

    return parsed.toString();
  } catch {
    return null;
  }
}

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string }>>;

export async function verifyPublicHttpsUrlDns(
  raw: string,
  lookupFn?: DnsLookupFn
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const safe = sanitizePublicHttpsUrl(raw);
  if (!safe) {
    return {
      ok: false,
      error:
        'webhookUrl must be a valid public https:// URL (localhost, private IPs, DNS rebinding domains, and self-origin URLs are blocked).'
    };
  }

  const parsed = new URL(safe);
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  let resolver = lookupFn;
  if (!resolver) {
    try {
      const dnsSpec = 'node:dns/promises';
      const dnsMod = (await import(/* @vite-ignore */ dnsSpec)) as {
        lookup: (
          hostname: string,
          opts: { all: true; verbatim: true }
        ) => Promise<Array<{ address: string }>>;
      };
      resolver = (h: string) => dnsMod.lookup(h, { all: true, verbatim: true });
    } catch {
      // Edge runtimes without node:dns fall back to syntactic checks already enforced above.
      return { ok: true, url: safe };
    }
  }

  try {
    const records = await resolver(host);
    if (!records || records.length === 0) {
      return {
        ok: false,
        error: 'webhookUrl hostname could not be resolved to a public IP address.'
      };
    }
    for (const rec of records) {
      if (isPrivateOrReservedIp(rec.address)) {
        return {
          ok: false,
          error: 'webhookUrl resolves to a private, loopback, or reserved IP address and is blocked.'
        };
      }
    }
    return { ok: true, url: safe };
  } catch {
    return {
      ok: false,
      error: 'webhookUrl hostname failed DNS verification.'
    };
  }
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 10000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function resolveTurnstileAllowedHostnames(env?: EdgeEnv): Set<string> {
  const out = new Set<string>();
  const configured = env?.TURNSTILE_HOSTNAMES?.trim();
  if (configured) {
    for (const part of configured.split(',')) {
      const h = part.trim().toLowerCase();
      if (h) out.add(h);
    }
    return out;
  }
  const appUrl = parseConfiguredOrigin(env?.PUBLIC_APP_URL);
  if (appUrl) {
    try {
      const host = new URL(appUrl).hostname.toLowerCase();
      if (host && host !== 'localhost' && host !== '127.0.0.1') {
        out.add(host);
        if (!host.startsWith('www.')) out.add(`www.${host}`);
      }
    } catch {
      // ignore invalid URL
    }
  }
  if (out.size === 0) {
    out.add('voution.com');
    out.add('www.voution.com');
  }
  return out;
}

export function getTurnstileConfig(env?: EdgeEnv) {
  const siteKey = env?.TURNSTILE_SITE_KEY?.trim() || null;
  const secretKey = env?.TURNSTILE_SECRET_KEY?.trim() || null;
  return { siteKey, secretKey, misconfigured: Boolean(siteKey) !== Boolean(secretKey) };
}

export async function verifyTurnstileToken(params: {
  env?: EdgeEnv;
  token: unknown;
  expectedAction: string;
  clientIp?: string;
}): Promise<{ ok: true; skipped?: boolean } | { ok: false; status: number; error: string }> {
  const { secretKey, misconfigured } = getTurnstileConfig(params.env);
  if (misconfigured) {
    return { ok: false, status: 503, error: 'Human verification is temporarily unavailable.' };
  }
  if (!secretKey) {
    return { ok: true, skipped: true };
  }

  const token = typeof params.token === 'string' ? params.token.trim() : '';
  const allowedHostnames = resolveTurnstileAllowedHostnames(params.env);
  if (!token || token.length > 2048 || allowedHostnames.size === 0) {
    return {
      ok: false,
      status: 403,
      error: 'Please complete the human verification challenge before continuing.'
    };
  }

  let result: {
    success?: boolean;
    action?: string;
    hostname?: string;
    'error-codes'?: string[];
  };
  try {
    const form = new URLSearchParams({
      secret: secretKey,
      response: token
    });
    const ip = params.clientIp?.trim();
    if (ip && ip !== 'unknown') {
      form.set('remoteip', ip);
    }
    const res = await fetchWithTimeout(
      'https://challenges.cloudflare.com/turnstile/v0/siteverify',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString()
      },
      10_000
    );
    if (!res.ok) {
      return {
        ok: false,
        status: 403,
        error: 'Human verification failed. Please refresh the challenge and try again.'
      };
    }
    result = (await res.json()) as typeof result;
  } catch {
    return {
      ok: false,
      status: 403,
      error: 'Human verification failed. Please refresh the challenge and try again.'
    };
  }

  const returnedHost = typeof result.hostname === 'string' ? result.hostname.trim().toLowerCase() : '';
  const returnedAction = typeof result.action === 'string' ? result.action.trim() : '';

  if (
    result.success !== true ||
    returnedAction !== params.expectedAction ||
    !allowedHostnames.has(returnedHost)
  ) {
    return {
      ok: false,
      status: 403,
      error: 'Human verification failed or expired. Please try again.'
    };
  }

  return { ok: true };
}

export function parseCookieHeader(cookieHeader?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export function getCookieValue(req: RouteRequest, name: string): string | undefined {
  if (req.cookies && req.cookies[name]) return req.cookies[name];
  const parsed = parseCookieHeader(req.headers?.cookie);
  return parsed[name];
}

export async function issueUserSession(params: {
  repo: PlatformRepository;
  req: RouteRequest;
  reply: RouteReply;
  userId: number;
}): Promise<string> {
  const rawToken = randomToken('bms', 28);
  const tokenHash = await sha256Hex(rawToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_SECONDS * 1000).toISOString();

  await params.repo.createSession({
    tokenHash,
    userId: params.userId,
    expiresAt,
    ip: params.req.ip || params.req.headers?.['cf-connecting-ip'] || null,
    userAgent: params.req.headers?.['user-agent'] || null,
    createdAt: now.toISOString()
  });

  params.reply.setCookie(SESSION_COOKIE_NAME, rawToken, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttpsRequest(params.req),
    maxAge: SESSION_TTL_SECONDS
  });

  return rawToken;
}

export async function destroyUserSession(params: {
  repo: PlatformRepository;
  req: RouteRequest;
  reply: RouteReply;
}): Promise<void> {
  const rawToken = getCookieValue(params.req, SESSION_COOKIE_NAME);
  if (rawToken) {
    const tokenHash = await sha256Hex(rawToken);
    await params.repo.deleteSession(tokenHash);
  }
  params.reply.clearCookie(SESSION_COOKIE_NAME, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttpsRequest(params.req)
  });
}

async function enforceUserEntitlements(
  repo: PlatformRepository,
  user: UserAccountRow
): Promise<UserAccountRow> {
  if (!evaluateUserTrialStatus(user)) {
    return user;
  }
  try {
    await repo.saveUser(user);
    return user;
  } catch (err) {
    if (!(err instanceof WorkspaceConflictError)) throw err;
    const updated = await runAtomicUserMutation(repo, user.userId, (fresh) => ({
      save: evaluateUserTrialStatus(fresh),
      value: true
    }));
    return updated?.user ?? user;
  }
}

export type AuthMethod = 'session' | 'api_token';

export interface AuthContext {
  user: UserAccountRow;
  authMethod: AuthMethod;
  /** Narrowed MCP scopes granted to an OAuth 2.1 access token (intersected with account scopes). */
  grantedMcpScopes?: string[];
  /** Optional brand blogId restriction selected by the human user on the OAuth 2.1 consent screen. */
  allowedBrandIds?: number[] | null;
  oauthClientName?: string;
  oauthGrantId?: string;
}

export async function resolveAuthContext(
  req: RouteRequest,
  repo: PlatformRepository,
  options?: UserHydrationOptions
): Promise<AuthContext | null> {
  // 1. Check session cookie
  const rawCookie = getCookieValue(req, SESSION_COOKIE_NAME);
  if (rawCookie) {
    const tokenHash = await sha256Hex(rawCookie);
    const session = await repo.getSession(tokenHash);
    if (session) {
      const user = await repo.getUserById(session.userId, options);
      if (user && user.status === 'ACTIVE') {
        return { user: await enforceUserEntitlements(repo, user), authMethod: 'session' };
      }
    }
  }

  // 2. Check OAuth 2.1 MCP access token (bmo_at_*) - strictly authMethod: 'api_token' (zero self-approval)
  const mcAuth = req.headers?.['x-mc-auth'];
  const authHeader = req.headers?.authorization;
  const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
  if (bearer && bearer.startsWith(OAUTH_ACCESS_PREFIX)) {
    const oauthHit = await verifyOAuthAccessToken(repo, bearer, options);
    if (oauthHit) {
      return {
        user: await enforceUserEntitlements(repo, oauthHit.user),
        authMethod: 'api_token',
        grantedMcpScopes: [...oauthHit.grant.scopes],
        allowedBrandIds: oauthHit.grant.allowedBrandIds ? [...oauthHit.grant.allowedBrandIds] : null,
        oauthClientName: oauthHit.grant.clientName,
        oauthGrantId: oauthHit.grant.id
      };
    }
    return null;
  }

  // 3. Check X-Mc-Auth or static Bearer API token (bm_live_*)
  const apiToken = mcAuth || bearer;
  if (apiToken) {
    const user = await repo.getUserByApiToken(apiToken, options);
    if (user && user.status === 'ACTIVE') {
      return { user: await enforceUserEntitlements(repo, user), authMethod: 'api_token' };
    }
  }

  return null;
}

export async function resolveAuthenticatedUser(
  req: RouteRequest,
  repo: PlatformRepository,
  options?: UserHydrationOptions
): Promise<UserAccountRow | null> {
  const ctx = await resolveAuthContext(req, repo, options);
  return ctx ? ctx.user : null;
}

export async function requireAuthContext(
  req: RouteRequest,
  reply: RouteReply,
  repo: PlatformRepository,
  options?: UserHydrationOptions
): Promise<AuthContext | null> {
  const ctx = await resolveAuthContext(req, repo, options);
  if (!ctx) {
    reply.code(401);
    return null;
  }
  return ctx;
}

export async function requireUser(
  req: RouteRequest,
  reply: RouteReply,
  repo: PlatformRepository,
  options?: UserHydrationOptions
): Promise<UserAccountRow | null> {
  const ctx = await requireAuthContext(req, reply, repo, options);
  return ctx ? ctx.user : null;
}
