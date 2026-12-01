import { randomToken, sha256Hex } from './crypto.js';
import { runAtomicUserMutation } from '../storage/concurrency.js';
import { evaluateUserTrialStatus } from '../workspaceTemplate.js';
import {
  WorkspaceConflictError,
  type PlatformRepository,
  type RouteReply,
  type RouteRequest,
  type UserAccountRow
} from '../types.js';

export const SESSION_COOKIE_NAME = '_bm_session';
const SESSION_TTL_SECONDS = 30 * 24 * 3600; // 30 days

export function getRequestOrigin(req: RouteRequest): string {
  if (req.origin) return req.origin.replace(/\/+$/, '');
  const envUrl = req.env?.PUBLIC_APP_URL;
  if (envUrl) return envUrl.replace(/\/+$/, '');
  const host = req.headers?.['x-forwarded-host'] || req.headers?.host;
  const proto = req.headers?.['x-forwarded-proto'] || (host?.includes('127.0.0.1') || host?.includes('localhost') ? 'http' : 'https');
  if (host) return `${proto}://${host}`;
  return 'https://beeloftmetric.biz.id';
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

export async function resolveAuthenticatedUser(
  req: RouteRequest,
  repo: PlatformRepository
): Promise<UserAccountRow | null> {
  // 1. Check session cookie
  const rawCookie = getCookieValue(req, SESSION_COOKIE_NAME);
  if (rawCookie) {
    const tokenHash = await sha256Hex(rawCookie);
    const session = await repo.getSession(tokenHash);
    if (session) {
      const user = await repo.getUserById(session.userId);
      if (user && user.status === 'ACTIVE') {
        return enforceUserEntitlements(repo, user);
      }
    }
  }

  // 2. Check X-Mc-Auth or Bearer API token
  const mcAuth = req.headers?.['x-mc-auth'];
  const authHeader = req.headers?.authorization;
  const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
  const apiToken = mcAuth || bearer;
  if (apiToken) {
    const user = await repo.getUserByApiToken(apiToken);
    if (user && user.status === 'ACTIVE') {
      return enforceUserEntitlements(repo, user);
    }
  }

  return null;
}

export async function requireUser(
  req: RouteRequest,
  reply: RouteReply,
  repo: PlatformRepository
): Promise<UserAccountRow | null> {
  const user = await resolveAuthenticatedUser(req, repo);
  if (!user) {
    reply.code(401);
    return null;
  }
  return user;
}
