import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { isStoredTokenHash } from '../security/crypto.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import type { EdgeEnv, PlatformRepository, SaveUserOptions, UserAccountRow } from '../types.js';

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function defaultTestOrigin(env?: EdgeEnv): string {
  const configured = env?.PUBLIC_APP_URL?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin;
      }
    } catch {
      // fall through
    }
  }
  return 'http://127.0.0.1:4000';
}

/**
 * Test-only helper mimicking a same-origin browser attaching an `Origin` header to cookie-bearing
 * unsafe HTTP requests when the caller did not specify `Origin` or `Referer`. Tests covering CSRF
 * (`SEC-14`) call `buildApp(...)` directly without this wrapper.
 */
export function withSameOriginBrowser<T extends FastifyInstance>(
  app: T,
  env?: EdgeEnv
): T {
  const origInject = app.inject.bind(app);
  const fallbackOrigin = defaultTestOrigin(env);

  (app as unknown as { inject: FastifyInstance['inject'] }).inject = ((
    opts: Parameters<FastifyInstance['inject']>[0],
    cb?: unknown
  ) => {
    if (opts && typeof opts === 'object') {
      const method = String((opts as { method?: string }).method || 'GET').toUpperCase();
      const rawHeaders = ((opts as { headers?: Record<string, unknown> }).headers ?? {}) as Record<
        string,
        unknown
      >;
      const lowerKeys = new Set(Object.keys(rawHeaders).map((k) => k.toLowerCase()));
      if (
        UNSAFE_METHODS.has(method) &&
        lowerKeys.has('cookie') &&
        !lowerKeys.has('origin') &&
        !lowerKeys.has('referer')
      ) {
        const nextOpts = {
          ...(opts as Record<string, unknown>),
          headers: {
            ...rawHeaders,
            origin: fallbackOrigin
          }
        };
        return cb
          ? (origInject as (o: unknown, c: unknown) => unknown)(nextOpts, cb)
          : origInject(nextOpts as never);
      }
    }
    return cb
      ? (origInject as (o: unknown, c: unknown) => unknown)(opts, cb)
      : origInject(opts as never);
  }) as FastifyInstance['inject'];

  return app;
}

export async function buildBrowserTestApp(
  repo: PlatformRepository,
  envOverride?: EdgeEnv,
  options?: { serveSpaDistDir?: string }
): Promise<FastifyInstance> {
  const app = await buildApp(repo, envOverride, options);
  return withSameOriginBrowser(app, envOverride);
}

// Captures raw verification tokens at the storage boundary before SEC-16 hashes them at rest.
const capturedVerificationTokens = new Map<string, string>();
let verificationCaptureInstalled = false;

export function installVerificationTokenCapture(): void {
  if (verificationCaptureInstalled) return;
  verificationCaptureInstalled = true;
  for (const proto of [D1PlatformRepository.prototype, MemoryPlatformRepository.prototype]) {
    const origSave = proto.saveUser;
    proto.saveUser = function (this: unknown, user: UserAccountRow, options?: SaveUserOptions) {
      if (user?.verificationToken && !isStoredTokenHash(user.verificationToken)) {
        capturedVerificationTokens.set(user.email.trim().toLowerCase(), user.verificationToken);
      }
      return origSave.call(this as never, user, options);
    };
  }
}

export function lastVerificationToken(email: string): string {
  const tok = capturedVerificationTokens.get(email.trim().toLowerCase());
  if (!tok) {
    throw new Error(`No raw verification token captured for ${email}.`);
  }
  return tok;
}

/**
 * Verifies a newly registered test user's email (via the captured raw verification token) and
 * issues a single-reveal static API token via the SEC-11/SEC-16 step-up rotation endpoint.
 */
export async function verifyAndIssueTestApiToken(params: {
  app: FastifyInstance;
  cookie: string;
  email: string;
  password: string;
  origin?: string;
}): Promise<string> {
  const rawVerify = lastVerificationToken(params.email);
  const ver = await params.app.inject({
    method: 'POST',
    url: '/api/v2/auth/verify-email',
    payload: { token: rawVerify }
  });
  if (ver.statusCode !== 200) {
    throw new Error(`verify-email failed (${ver.statusCode}): ${ver.body}`);
  }
  const regen = await params.app.inject({
    method: 'POST',
    url: '/api/v2/settings/users/tokens/regenerate',
    headers: {
      cookie: params.cookie,
      ...(params.origin ? { origin: params.origin } : {})
    },
    payload: {
      confirmWord: 'REGENERATE',
      currentPassword: params.password
    }
  });
  if (regen.statusCode !== 200) {
    throw new Error(`tokens/regenerate failed (${regen.statusCode}): ${regen.body}`);
  }
  return regen.json().data.token as string;
}
