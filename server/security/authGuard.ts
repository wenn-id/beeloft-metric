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
  type UserHydrationOptions
} from '../types.js';

export const SESSION_COOKIE_NAME = '_bm_session';
const SESSION_TTL_SECONDS = 30 * 24 * 3600; // 30 days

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

export function sanitizePublicHttpsUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol.toLowerCase() !== 'https:') return null;
    if (parsed.username || parsed.password) return null;

    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || !host.includes('.')) return null;

    // Reject IPv4 literals, IPv6 literals, loopback, link-local, and private host suffixes
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
    if (host.includes(':')) return null;
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.home.arpa') ||
      host === 'metadata.google.internal'
    ) {
      return null;
    }

    return parsed.toString();
  } catch {
    return null;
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
