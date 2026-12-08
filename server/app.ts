import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import cookie from '@fastify/cookie';
import { isTrustedOrigin, resolveTrustedHostOrigin } from './security/authGuard.js';
import { isBinaryHttpPayload } from './services/media.js';
import { isRedirectHttpPayload, registerProductionExtraRoutes } from './routes/productionExtras.js';
import { registerProductionCoreRoutes } from './routes/productionCore.js';
import { NodeFilePlatformRepository } from './storage/nodeFileRepository.js';
import {
  WorkspaceConflictError,
  type CookieOptions,
  type EdgeEnv,
  type PlatformRepository,
  type RouteHandler,
  type RouteRegistry,
  type RouteReply
} from './types.js';

function envFromNodeProcess(overrides?: EdgeEnv): EdgeEnv {
  const p = (process.env ?? {}) as Record<string, string | undefined>;
  return {
    PUBLIC_APP_URL: p.PUBLIC_APP_URL,
    MEDIA_SERVER_URL: p.MEDIA_SERVER_URL,
    MEDIA_SERVER_SECRET: p.MEDIA_SERVER_SECRET,
    ADMIN_BOOTSTRAP_TOKEN: p.ADMIN_BOOTSTRAP_TOKEN,
    APP_ENCRYPTION_KEY: p.APP_ENCRYPTION_KEY,
    META_APP_ID: p.META_APP_ID,
    META_APP_SECRET: p.META_APP_SECRET,
    META_IG_CONFIG_ID: p.META_IG_CONFIG_ID,
    META_WEBHOOK_VERIFY_TOKEN: p.META_WEBHOOK_VERIFY_TOKEN,
    TIKTOK_CLIENT_KEY: p.TIKTOK_CLIENT_KEY,
    TIKTOK_CLIENT_SECRET: p.TIKTOK_CLIENT_SECRET,
    GOOGLE_CLIENT_ID: p.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: p.GOOGLE_CLIENT_SECRET,
    X_CLIENT_ID: p.X_CLIENT_ID,
    X_CLIENT_SECRET: p.X_CLIENT_SECRET,
    LINKEDIN_CLIENT_ID: p.LINKEDIN_CLIENT_ID,
    LINKEDIN_CLIENT_SECRET: p.LINKEDIN_CLIENT_SECRET,
    INSTAGRAM_APP_ID: p.INSTAGRAM_APP_ID,
    INSTAGRAM_APP_SECRET: p.INSTAGRAM_APP_SECRET,
    THREADS_APP_ID: p.THREADS_APP_ID,
    THREADS_APP_SECRET: p.THREADS_APP_SECRET,
    PINTEREST_APP_ID: p.PINTEREST_APP_ID,
    PINTEREST_APP_SECRET: p.PINTEREST_APP_SECRET,
    TWITCH_CLIENT_ID: p.TWITCH_CLIENT_ID,
    TWITCH_CLIENT_SECRET: p.TWITCH_CLIENT_SECRET,
    GEMINI_API_KEY: p.GEMINI_API_KEY,
    OPENAI_API_KEY: p.OPENAI_API_KEY,
    RESEND_API_KEY: p.RESEND_API_KEY,
    MAILCHANNELS_API_KEY: p.MAILCHANNELS_API_KEY,
    SMTP_RELAY_URL: p.SMTP_RELAY_URL,
    EMAIL_FROM: p.EMAIL_FROM,
    MIDTRANS_SERVER_KEY: p.MIDTRANS_SERVER_KEY,
    MIDTRANS_CLIENT_KEY: p.MIDTRANS_CLIENT_KEY,
    MIDTRANS_IS_PRODUCTION: p.MIDTRANS_IS_PRODUCTION,
    STRIPE_SECRET_KEY: p.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: p.STRIPE_WEBHOOK_SECRET,
    ...overrides
  };
}

export async function buildApp(
  repo: PlatformRepository = new NodeFilePlatformRepository(),
  envOverride?: EdgeEnv
): Promise<FastifyInstance> {
  await repo.ensureReady();

  const mergedEnv = envFromNodeProcess(envOverride);

  const app = Fastify({
    logger: false,
    bodyLimit: 17 * 1024 * 1024
  });

  await app.register(cors, () => (req, cb) => {
    const pathOnly = (req.url || '').split('?')[0];
    if (
      pathOnly === '/s/collect' ||
      pathOnly === '/tracker.js' ||
      pathOnly === '/api/v2/openapi.json' ||
      pathOnly.startsWith('/.well-known/oauth-') ||
      pathOnly === '/.well-known/openid-configuration' ||
      pathOnly === '/oauth/register' ||
      pathOnly === '/oauth/token' ||
      pathOnly === '/oauth/revoke'
    ) {
      // Public tracker and OAuth 2.1 discovery/token endpoints never rely on browser cookies.
      cb(null, {
        origin: '*',
        credentials: false,
        methods: ['GET', 'POST', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'Authorization', 'MCP-Protocol-Version'],
        exposedHeaders: ['Retry-After', 'WWW-Authenticate']
      });
      return;
    }
    cb(null, {
      credentials: true,
      origin(origin, originCb) {
        if (!origin) {
          originCb(null, true);
          return;
        }
        originCb(null, isTrustedOrigin(origin, mergedEnv));
      }
    });
  });
  await app.register(cookie);

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof WorkspaceConflictError) {
      return reply.code(409).send({ error: err.message });
    }
    const status = (err as { statusCode?: number }).statusCode || 500;
    return reply.code(status).send({
      error: status >= 500 ? 'Internal server error.' : (err as Error).message
    });
  });

  app.addHook('onSend', async (_req, reply, payload) => {
    if (!reply.getHeader('x-content-type-options')) {
      reply.header('X-Content-Type-Options', 'nosniff');
    }
    if (!reply.getHeader('referrer-policy')) {
      reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    }
    if (!reply.getHeader('permissions-policy')) {
      reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    }
    if (!reply.getHeader('x-frame-options')) {
      reply.header('X-Frame-Options', 'SAMEORIGIN');
    }
    return payload;
  });

  // Preserve raw binary chunks for Cloudflare R2 multipart part uploads
  app.addContentTypeParser(
    ['application/octet-stream', 'video/mp4', 'video/webm', 'video/quicktime', 'application/pdf'],
    { parseAs: 'buffer' },
    (req, body, done) => {
      const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
      const view = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      (req as unknown as { rawBytes?: Uint8Array }).rawBytes = view;
      done(null, view);
    }
  );

  // Support OAuth 2.1 application/x-www-form-urlencoded POST bodies (/oauth/token, /oauth/revoke)
  app.addContentTypeParser(
    'application/x-www-form-urlencoded',
    { parseAs: 'string' },
    (req, body, done) => {
      const raw = typeof body === 'string' ? body : body.toString('utf-8');
      (req as unknown as { rawBody?: string }).rawBody = raw;
      const parsed: Record<string, string> = {};
      if (raw) {
        new URLSearchParams(raw).forEach((v, k) => {
          parsed[k] = v;
        });
      }
      done(null, parsed);
    }
  );

  // Preserve raw JSON body string for Stripe / Meta HMAC webhook verification
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    const raw = typeof body === 'string' ? body : body.toString('utf-8');
    (req as unknown as { rawBody?: string }).rawBody = raw;
    if (!raw) {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(raw));
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  const bindMethod = (
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    path: string,
    handler: RouteHandler
  ) => {
    app[method](path, async (fReq, fReply) => {
      const headersObj: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(fReq.headers)) {
        headersObj[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
      }

      const trustedOrigin = resolveTrustedHostOrigin(headersObj, mergedEnv);

      const replyAdapter: RouteReply = {
        code(s: number) {
          fReply.code(s);
          return replyAdapter;
        },
        header(k: string, v: string) {
          fReply.header(k, v);
          return replyAdapter;
        },
        setCookie(name: string, val: string, opts?: CookieOptions) {
          fReply.setCookie(name, val, {
            path: opts?.path || '/',
            httpOnly: opts?.httpOnly ?? false,
            sameSite: opts?.sameSite || 'lax',
            secure: opts?.secure ?? false,
            maxAge: opts?.maxAge
          });
          return replyAdapter;
        },
        clearCookie(name: string, opts?: CookieOptions) {
          fReply.clearCookie(name, {
            path: opts?.path || '/',
            httpOnly: opts?.httpOnly ?? false,
            sameSite: opts?.sameSite || 'lax',
            secure: opts?.secure ?? false
          });
          return replyAdapter;
        }
      };

      const res = await handler(
        {
          body: fReq.body,
          rawBody: (fReq as unknown as { rawBody?: string }).rawBody,
          rawBytes: (fReq as unknown as { rawBytes?: Uint8Array }).rawBytes,
          query: fReq.query,
          params: fReq.params,
          headers: headersObj,
          cookies: fReq.cookies,
          ip: fReq.ip,
          countryCode: headersObj['cf-ipcountry'],
          origin: trustedOrigin,
          env: mergedEnv
        },
        replyAdapter
      );

      if (isRedirectHttpPayload(res)) {
        return fReply.redirect(res.__redirectUrl, 302);
      }
      if (isBinaryHttpPayload(res)) {
        return fReply.send(Buffer.from(res.bytes));
      }
      return res;
    });
  };

  const registry: RouteRegistry = {
    get: (p, h) => bindMethod('get', p, h),
    post: (p, h) => bindMethod('post', p, h),
    put: (p, h) => bindMethod('put', p, h),
    patch: (p, h) => bindMethod('patch', p, h),
    delete: (p, h) => bindMethod('delete', p, h)
  };

  registerProductionCoreRoutes(registry, repo);
  registerProductionExtraRoutes(registry, repo);

  return app;
}
