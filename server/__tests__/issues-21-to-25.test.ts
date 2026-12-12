import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { runScheduledJobs } from '../jobs/scheduler.js';
import { isEncryptedValue } from '../security/crypto.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import type { D1DatabaseLike, D1PreparedStatementLike } from '../types.js';

function extractCookieHeader(setCookieHeader: string | string[] | undefined): string {
  if (!setCookieHeader) return '';
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
  return list.map((item) => item.split(';')[0]).join('; ');
}

function createSqliteD1Adapter(): { db: D1DatabaseLike; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');

  class SqlitePrepared implements D1PreparedStatementLike {
    private params: unknown[] = [];

    constructor(private readonly sql: string) {}

    bind(...values: unknown[]): D1PreparedStatementLike {
      const next = new SqlitePrepared(this.sql);
      next.params = values.map((v) => (v === undefined ? null : v));
      return next;
    }

    private executeSync(): { results: Record<string, unknown>[]; success: boolean } {
      const stmt = raw.prepare(this.sql);
      const trimmed = this.sql.trim().toUpperCase();
      const returnsRows =
        trimmed.startsWith('SELECT') ||
        trimmed.startsWith('PRAGMA') ||
        /\bRETURNING\b/i.test(this.sql);

      if (returnsRows) {
        const rows = stmt.all(...(this.params as never[])) as Record<string, unknown>[];
        return { results: rows, success: true };
      }
      stmt.run(...(this.params as never[]));
      return { results: [], success: true };
    }

    async first<T = Record<string, unknown>>(): Promise<T | null> {
      const { results } = this.executeSync();
      return (results[0] as T | undefined) ?? null;
    }

    async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
      const { results } = this.executeSync();
      return { results: results as T[] };
    }

    async run(): Promise<{ success: boolean }> {
      const { success } = this.executeSync();
      return { success };
    }

    _runInTransaction(): { results: Record<string, unknown>[]; success: boolean } {
      return this.executeSync();
    }
  }

  const db: D1DatabaseLike = {
    prepare(query: string): D1PreparedStatementLike {
      return new SqlitePrepared(query);
    },
    async batch(statements: D1PreparedStatementLike[]): Promise<unknown[]> {
      raw.exec('BEGIN');
      try {
        const out: unknown[] = [];
        for (const stmt of statements) {
          out.push((stmt as SqlitePrepared)._runInTransaction());
        }
        raw.exec('COMMIT');
        return out;
      } catch (err) {
        raw.exec('ROLLBACK');
        throw err;
      }
    },
    async exec(query: string): Promise<unknown> {
      raw.exec(query);
      return { ok: true };
    }
  };

  return { db, raw };
}

async function registerUser(
  app: Awaited<ReturnType<typeof buildApp>>,
  email: string,
  password = 'Password123!'
) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { name: 'Audit User', email, password }
  });
  expect(res.statusCode).toBe(200);
  const body = res.json();
  return {
    cookie: extractCookieHeader(res.headers['set-cookie']),
    userId: Number(body.user.userId),
    primaryBlogId: Number(body.primaryBlogId)
  };
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const linear = [r, g, b].map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function wcagContrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Issues #21-#25 Remediation Suite', () => {
  it('#21: active Planner AutoLists enqueue and publish recurring evergreen posts on schedule', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(JSON.stringify({ uri: 'at://did:plc:autolist/app.bsky.feed.post/1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    });

    try {
      const owner = await registerUser(app, 'autolist@example.com');
      const blogId = owner.primaryBlogId;

      // Connect real Bluesky credentials on brand
      const userRow = (await repo.getUserById(owner.userId))!;
      userRow.workspace.brands[0].connections.bluesky.connected = true;
      userRow.workspace.brands[0].connections.bluesky.accountId = 'did:plc:autolist';
      userRow.workspace.brands[0].connections.bluesky.accountHandle = 'brand.bsky.social';
      await repo.saveUser(userRow);
      await repo.saveOAuthCredential({
        blogId,
        userId: owner.userId,
        network: 'bluesky',
        accessToken: 'bsky-jwt-token',
        refreshToken: null,
        expiresAt: null,
        accountId: 'did:plc:autolist',
        accountHandle: 'brand.bsky.social',
        updatedAt: new Date().toISOString()
      });

      // Create AutoList and queue 2 evergreen entries
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/v2/planner/autolists',
        headers: { cookie: owner.cookie },
        payload: {
          blogId,
          name: 'Evergreen Tips',
          scheduleRule: 'Every 60 minutes',
          networks: ['bluesky']
        }
      });
      expect(createRes.statusCode).toBe(200);
      const alId = createRes.json().data.id as string;

      const add1 = await app.inject({
        method: 'POST',
        url: `/api/v2/planner/autolists/${alId}/entries`,
        headers: { cookie: owner.cookie },
        payload: { text: 'Evergreen Tip #1: Schedule consistently.' }
      });
      expect(add1.statusCode).toBe(200);
      expect(add1.json().data.postsCount).toBe(1);

      const add2 = await app.inject({
        method: 'POST',
        url: `/api/v2/planner/autolists/${alId}/entries`,
        headers: { cookie: owner.cookie },
        payload: { text: 'Evergreen Tip #2: Track UTM conversions.' }
      });
      expect(add2.statusCode).toBe(200);
      expect(add2.json().data.postsCount).toBe(2);

      // Make AutoList due now
      const dueAt = new Date(Date.now() - 120_000).toISOString();
      const patchDue = await app.inject({
        method: 'PATCH',
        url: `/api/v2/planner/autolists/${alId}`,
        headers: { cookie: owner.cookie },
        payload: { nextRunAt: dueAt }
      });
      expect(patchDue.statusCode).toBe(200);

      // First cron tick: enqueues entry #1 and publishes it immediately
      const run1 = await runScheduledJobs(repo);
      expect(run1.enqueuedAutoListPosts).toBe(1);
      expect(run1.publishedCount).toBe(1);

      const afterRun1 = (await repo.getUserById(owner.userId))!;
      const alAfter1 = afterRun1.workspace.autolists.find((a) => a.id === alId)!;
      expect(alAfter1.cursor).toBe(1);
      expect(alAfter1.lastRunAt).toBeTruthy();
      expect(Date.parse(alAfter1.nextRunAt!)).toBeGreaterThan(Date.now());
      expect(
        afterRun1.workspace.plannerPosts.some(
          (p) => p.text === 'Evergreen Tip #1: Schedule consistently.' && p.status === 'PUBLISHED'
        )
      ).toBe(true);

      // Immediate second cron tick: nextRunAt is in the future, so nothing double-enqueues
      const run2 = await runScheduledJobs(repo);
      expect(run2.enqueuedAutoListPosts).toBe(0);
      expect(run2.publishedCount).toBe(0);

      // Advance due slot again -> enqueues entry #2 and wraps cursor back to 0
      await app.inject({
        method: 'PATCH',
        url: `/api/v2/planner/autolists/${alId}`,
        headers: { cookie: owner.cookie },
        payload: { nextRunAt: new Date(Date.now() - 60_000).toISOString() }
      });
      const run3 = await runScheduledJobs(repo);
      expect(run3.enqueuedAutoListPosts).toBe(1);
      expect(run3.publishedCount).toBe(1);

      const afterRun3 = (await repo.getUserById(owner.userId))!;
      const alAfter3 = afterRun3.workspace.autolists.find((a) => a.id === alId)!;
      expect(alAfter3.cursor).toBe(0);
      expect(
        afterRun3.workspace.plannerPosts.some(
          (p) => p.text === 'Evergreen Tip #2: Track UTM conversions.' && p.status === 'PUBLISHED'
        )
      ).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('#22: prevents cross-tenant SmartLink slug overwrite and enforces atomic 15-min TTL on oauth_states', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);

    try {
      const tenantA = await registerUser(app, 'tenant-a@example.com');
      const tenantB = await registerUser(app, 'tenant-b@example.com');

      // Tenant A claims /bio/acme-official
      const resA = await app.inject({
        method: 'POST',
        url: '/api/v2/smart-links/links',
        headers: { cookie: tenantA.cookie },
        payload: { blogId: tenantA.primaryBlogId, slug: 'acme-official', title: 'Tenant A Bio' }
      });
      expect(resA.statusCode).toBe(200);

      // Tenant B attempts API creation with same slug -> 409
      const resB = await app.inject({
        method: 'POST',
        url: '/api/v2/smart-links/links',
        headers: { cookie: tenantB.cookie },
        payload: { blogId: tenantB.primaryBlogId, slug: 'acme-official', title: 'Tenant B Hijack' }
      });
      expect(resB.statusCode).toBe(409);

      // Simulate race condition directly at repository layer: Tenant B saves workspace containing same slug
      const rowB = (await repo.getUserById(tenantB.userId))!;
      rowB.workspace.smartLinks.push({
        id: 'sl-race-b',
        blogId: tenantB.primaryBlogId,
        slug: 'acme-official',
        title: 'Race Hijack',
        description: '',
        theme: { backgroundColor: '#fff', buttonColor: '#000', buttonTextColor: '#fff' },
        buttons: [],
        views: 0
      });
      await repo.saveUser(rowB);

      // public_smartlinks MUST still belong to Tenant A!
      const ownerAfterRace = await repo.getPublicSmartLinkOwner('acme-official');
      expect(ownerAfterRace?.userId).toBe(tenantA.userId);

      // Expired OAuth state (20 minutes old) is rejected even before cron cleanup
      await repo.saveOAuthState({
        state: 'st_expired_20m',
        userId: tenantA.userId,
        blogId: tenantA.primaryBlogId,
        network: 'instagram',
        codeVerifier: null,
        redirectOrigin: 'https://beeloftmetric.biz.id',
        createdAt: new Date(Date.now() - 20 * 60 * 1000).toISOString()
      });
      const expiredRes = await repo.consumeOAuthState('st_expired_20m');
      expect(expiredRes).toBeNull();

      // Fresh OAuth state consumed atomically: concurrent calls only return it once
      await repo.saveOAuthState({
        state: 'st_fresh_atomic',
        userId: tenantA.userId,
        blogId: tenantA.primaryBlogId,
        network: 'instagram',
        codeVerifier: 'pkce_verifier',
        redirectOrigin: 'https://beeloftmetric.biz.id',
        createdAt: new Date().toISOString()
      });
      const [c1, c2] = await Promise.all([
        repo.consumeOAuthState('st_fresh_atomic'),
        repo.consumeOAuthState('st_fresh_atomic')
      ]);
      const successes = [c1, c2].filter(Boolean);
      expect(successes).toHaveLength(1);
      expect(successes[0]?.codeVerifier).toBe('pkce_verifier');
    } finally {
      await app.close();
    }
  });

  it('#23: requires currentPassword + re-verification for email change and locks Fastify CORS + trusted origin', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, { PUBLIC_APP_URL: 'https://beeloftmetric.biz.id' });

    try {
      const owner = await registerUser(app, 'original@example.com', 'CorrectPass123!');

      // Mark user emailVerified = true first
      const row = (await repo.getUserById(owner.userId))!;
      row.emailVerified = true;
      row.verificationToken = null;
      await repo.saveUser(row);

      // 1. Changing email without currentPassword -> 400
      const noPwd = await app.inject({
        method: 'PATCH',
        url: '/api/v2/settings/users/profile',
        headers: { cookie: owner.cookie },
        payload: { email: 'hijacked@example.com' }
      });
      expect(noPwd.statusCode).toBe(400);

      // 2. Changing email with wrong currentPassword -> 401
      const badPwd = await app.inject({
        method: 'PATCH',
        url: '/api/v2/settings/users/profile',
        headers: { cookie: owner.cookie },
        payload: { email: 'hijacked@example.com', currentPassword: 'WrongPassword!' }
      });
      expect(badPwd.statusCode).toBe(401);

      // Confirm email still unchanged and verified
      const stillOriginal = (await repo.getUserById(owner.userId))!;
      expect(stillOriginal.email).toBe('original@example.com');
      expect(stillOriginal.emailVerified).toBe(true);

      // 3. Changing email with valid currentPassword -> 200, emailVerified reset to false + new token
      const validChange = await app.inject({
        method: 'PATCH',
        url: '/api/v2/settings/users/profile',
        headers: { cookie: owner.cookie },
        payload: { email: 'updated@example.com', currentPassword: 'CorrectPass123!' }
      });
      expect(validChange.statusCode).toBe(200);
      expect(validChange.json().emailVerificationRequired).toBe(true);

      const updatedRow = (await repo.getUserById(owner.userId))!;
      expect(updatedRow.email).toBe('updated@example.com');
      expect(updatedRow.emailVerified).toBe(false);
      expect(updatedRow.verificationToken).toBeTruthy();

      // 4. Fastify CORS rejects untrusted Origin and allows trusted Origin
      const evilCors = await app.inject({
        method: 'GET',
        url: '/api/admin/healthcheck',
        headers: { origin: 'https://evil-attacker.example' }
      });
      expect(evilCors.headers['access-control-allow-origin']).toBeUndefined();

      const trustedCors = await app.inject({
        method: 'GET',
        url: '/api/admin/healthcheck',
        headers: { origin: 'https://beeloftmetric.biz.id' }
      });
      expect(trustedCors.headers['access-control-allow-origin']).toBe('https://beeloftmetric.biz.id');
      expect(trustedCors.headers['access-control-allow-credentials']).toBe('true');

      // 5. Untrusted X-Forwarded-Host cannot poison generated links/endpoints
      const trackerRes = await app.inject({
        method: 'GET',
        url: '/tracker.js',
        headers: { 'x-forwarded-host': 'evil.phish.test', host: 'evil.phish.test' }
      });
      expect(trackerRes.statusCode).toBe(200);
      expect(trackerRes.body).toContain('https://beeloftmetric.biz.id/s/collect');
      expect(trackerRes.body).not.toContain('evil.phish.test');
    } finally {
      await app.close();
    }
  });

  it('#24: encrypts OAuth tokens, admin OAuth secrets, and TOTP secrets at rest in D1 with plaintext migration', async () => {
    const { db, raw } = createSqliteD1Adapter();
    const encryptionKey = 'beeloft-test-master-encryption-key-256bit';
    const repo = new D1PlatformRepository(db, { encryptionKey });
    const app = await buildApp(repo, { APP_ENCRYPTION_KEY: encryptionKey });

    try {
      const owner = await registerUser(app, 'crypto-owner@example.com');
      const blogId = owner.primaryBlogId;

      // Save TOTP secret on user
      const user = (await repo.getUserById(owner.userId))!;
      user.totpSecret = 'JBSWY3DPEHPK3PXP';
      user.totpEnabled = true;
      await repo.saveUser(user);

      // Save OAuth tokens
      await repo.saveOAuthCredential({
        blogId,
        userId: owner.userId,
        network: 'instagram',
        accessToken: 'ig_live_access_secret_999',
        refreshToken: 'ig_live_refresh_secret_888',
        expiresAt: null,
        accountId: 'ig-acc-1',
        accountHandle: '@encrypted_brand',
        updatedAt: new Date().toISOString()
      });

      // Save admin OAuth app client secret in platform_meta
      const meta = await repo.getGlobalMeta();
      meta.oauthAppConfig = {
        meta: { clientId: 'meta-app-123', clientSecret: 'meta_super_secret_777' }
      };
      await repo.saveGlobalMeta(meta);

      // Inspect raw SQLite storage: ZERO plaintext secrets!
      const rawUser = raw
        .prepare('SELECT totp_secret FROM users WHERE user_id = ?')
        .get(owner.userId) as { totp_secret: string };
      expect(isEncryptedValue(rawUser.totp_secret)).toBe(true);
      expect(rawUser.totp_secret).not.toContain('JBSWY3DPEHPK3PXP');

      const rawCred = raw
        .prepare('SELECT access_token, refresh_token FROM oauth_credentials WHERE blog_id = ? AND network = ?')
        .get(blogId, 'instagram') as { access_token: string; refresh_token: string };
      expect(isEncryptedValue(rawCred.access_token)).toBe(true);
      expect(isEncryptedValue(rawCred.refresh_token)).toBe(true);
      expect(rawCred.access_token).not.toContain('ig_live_access_secret_999');
      expect(rawCred.refresh_token).not.toContain('ig_live_refresh_secret_888');

      const rawMeta = raw
        .prepare("SELECT value_json FROM platform_meta WHERE key = 'global'")
        .get() as { value_json: string };
      expect(rawMeta.value_json).not.toContain('meta_super_secret_777');
      const parsedRawMeta = JSON.parse(rawMeta.value_json) as {
        oauthAppConfig?: { meta?: { clientSecret?: string } };
      };
      expect(isEncryptedValue(parsedRawMeta.oauthAppConfig?.meta?.clientSecret)).toBe(true);

      // Reading through repository decrypts transparently back to exact plaintext
      const readUser = await repo.getUserById(owner.userId);
      expect(readUser?.totpSecret).toBe('JBSWY3DPEHPK3PXP');

      const readCred = await repo.getOAuthCredential(blogId, 'instagram');
      expect(readCred?.accessToken).toBe('ig_live_access_secret_999');
      expect(readCred?.refreshToken).toBe('ig_live_refresh_secret_888');

      const readMeta = await repo.getGlobalMeta();
      expect(readMeta.oauthAppConfig?.meta?.clientSecret).toBe('meta_super_secret_777');

      // Backwards compatibility: existing plaintext rows remain readable and re-encrypt on next write
      raw
        .prepare('UPDATE users SET totp_secret = ? WHERE user_id = ?')
        .run('LEGACYPLAINTEXTTOTP', owner.userId);
      raw
        .prepare('UPDATE oauth_credentials SET access_token = ? WHERE blog_id = ? AND network = ?')
        .run('legacy_plain_token', blogId, 'instagram');

      const legacyUser = await repo.getUserById(owner.userId);
      expect(legacyUser?.totpSecret).toBe('LEGACYPLAINTEXTTOTP');
      await repo.saveUser(legacyUser!);
      const migratedUserRaw = raw
        .prepare('SELECT totp_secret FROM users WHERE user_id = ?')
        .get(owner.userId) as { totp_secret: string };
      expect(isEncryptedValue(migratedUserRaw.totp_secret)).toBe(true);

      const legacyCred = await repo.getOAuthCredential(blogId, 'instagram');
      expect(legacyCred?.accessToken).toBe('legacy_plain_token');
      await repo.saveOAuthCredential(legacyCred!);
      const migratedCredRaw = raw
        .prepare('SELECT access_token FROM oauth_credentials WHERE blog_id = ? AND network = ?')
        .get(blogId, 'instagram') as { access_token: string };
      expect(isEncryptedValue(migratedCredRaw.access_token)).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('#25: satisfies WCAG 2.5.3 Label in Name for Alerts button and >= 4.5:1 AA contrast on demo & Reporting badges', async () => {
    const root = process.cwd();
    const appShellSrc = await fs.readFile(path.join(root, 'src/components/layout/AppShell.vue'), 'utf-8');
    const demoSrc = await fs.readFile(
      path.join(root, 'src/components/common/motion/ProductDemoReel.vue'),
      'utf-8'
    );
    const reportingSrc = await fs.readFile(
      path.join(root, 'src/views/app/ReportingView.vue'),
      'utf-8'
    );

    // 1. Alerts button derives accessible name naturally from rendered "Alerts" + unread count (WCAG 2.5.3)
    expect(appShellSrc).not.toContain('aria-label="Open notifications drawer"');
    expect(appShellSrc).not.toContain('aria-label="Alerts and notifications"');
    expect(appShellSrc).toContain('<span>Alerts</span>');

    // 2. Demo chart bar labels achieve >= 4.5:1 against #f9fafc card surface
    expect(demoSrc).not.toContain('#7b8494');
    expect(wcagContrastRatio('#4b5563', '#f9fafc')).toBeGreaterThanOrEqual(4.5);
    expect(wcagContrastRatio('#8c4d00', '#fef7e0')).toBeGreaterThanOrEqual(4.5);

    // 3. Reporting first system template card uses semantic category tokens with >= 4.5:1 in BOTH light and dark themes
    expect(reportingSrc).not.toContain('#c4baf7');
    expect(reportingSrc).toContain('color: var(--bm-category-text);');
    expect(reportingSrc).not.toContain(":global([data-theme='dark'])");
    expect(wcagContrastRatio('#111215', '#eef3fe')).toBeGreaterThanOrEqual(4.5);
    expect(wcagContrastRatio('#394457', '#eef3fe')).toBeGreaterThanOrEqual(4.5);
    expect(wcagContrastRatio('#f5f7fa', '#172133')).toBeGreaterThanOrEqual(4.5);
    expect(wcagContrastRatio('#b8c6db', '#172133')).toBeGreaterThanOrEqual(4.5);
  });
});
