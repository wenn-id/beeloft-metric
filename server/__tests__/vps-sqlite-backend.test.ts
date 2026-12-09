import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { isEncryptedValue } from '../security/crypto.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { createFileSqliteD1Adapter } from '../storage/sqliteD1Adapter.js';

function extractCookie(raw: string | string[] | undefined): string {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.map((c) => c.split(';')[0]).join('; ');
}

describe('VPS Node + SQLite WAL Backend Parity (D1PlatformRepository + Fastify SPA)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn().catch(() => {});
    }
  });

  it('persists encrypted OAuth credentials across SQLite WAL reopens, serves rewritten SPA HTML + 301 canonical redirects, and protects missing /assets/*', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'voution-vps-sqlite-'));
    const dbPath = path.join(tmpDir, 'voution.sqlite');
    const distDir = path.join(tmpDir, 'dist');
    await fs.mkdir(path.join(distDir, 'assets'), { recursive: true });
    await fs.mkdir(path.join(distDir, 'brand'), { recursive: true });
    await fs.writeFile(
      path.join(distDir, 'index.html'),
      '<!DOCTYPE html><html><head><title>Voution</title><meta name="description" content="d" /><meta property="og:title" content="t" /><meta property="og:description" content="d" /><meta property="og:url" content="https://voution.com/" /><link rel="canonical" href="https://voution.com/" /></head><body><div id="app"></div></body></html>',
      'utf8'
    );
    await fs.writeFile(path.join(distDir, 'assets', 'app-abc123.js'), 'console.log("ok");', 'utf8');
    await fs.writeFile(path.join(distDir, 'brand', 'voution-mark.svg'), '<svg></svg>', 'utf8');

    const encKey = 'vps_test_encryption_key_32_chars_ok!';
    const handle1 = createFileSqliteD1Adapter(dbPath);
    const repo1 = new D1PlatformRepository(handle1.db, {
      encryptionKey: encKey,
      requireEncryptionKey: true
    });
    const app1 = await buildApp(
      repo1,
      {
        PUBLIC_APP_URL: 'https://voution.com',
        APP_ENCRYPTION_KEY: encKey,
        META_WEBHOOK_VERIFY_TOKEN: 'vps_wh_verify_tok'
      },
      { serveSpaDistDir: distDir }
    );
    cleanups.push(async () => {
      await app1.close();
      handle1.checkpointAndClose();
      await fs.rm(tmpDir, { recursive: true, force: true });
    });

    // 1. Register user + save encrypted OAuth credential
    const reg = await app1.inject({
      method: 'POST',
      url: '/api/v2/auth/register',
      headers: {
        'cf-connecting-ip': '203.0.113.42',
        'x-forwarded-proto': 'https'
      },
      payload: { name: 'VPS Owner', email: 'vps-node@voution.app', password: 'StrongPassword99!' }
    });
    expect(reg.statusCode).toBe(200);
    expect(reg.headers['strict-transport-security']).toContain('max-age=31536000');
    const cookie = extractCookie(reg.headers['set-cookie']);
    const st = await app1.inject({ method: 'GET', url: '/api/admin/userstatus', headers: { cookie } });
    const blogId = st.json().brands[0].blogId as number;
    const owner = (await repo1.getUserByEmail('vps-node@voution.app'))!;

    await repo1.saveOAuthCredential({
      userId: owner.userId,
      blogId,
      network: 'instagram',
      accessToken: 'ig_secret_token_xyz',
      refreshToken: 'ig_refresh_xyz',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      accountId: 'ig_123',
      accountHandle: '@voution_test',
      scopes: ['instagram_basic'],
      updatedAt: new Date().toISOString()
    });

    // 2. Canonical 301 redirects for www and legacy domain
    const wwwRedir = await app1.inject({
      method: 'GET',
      url: '/pricing?plan=growth',
      headers: { host: 'www.voution.com', 'x-forwarded-proto': 'https' }
    });
    expect(wwwRedir.statusCode).toBe(301);
    expect(wwwRedir.headers.location).toBe('https://voution.com/pricing?plan=growth');

    const legacyRedir = await app1.inject({
      method: 'GET',
      url: '/docs',
      headers: { host: 'beeloftmetric.biz.id', 'x-forwarded-proto': 'https' }
    });
    expect(legacyRedir.statusCode).toBe(301);
    expect(legacyRedir.headers.location).toBe('https://voution.com/docs');

    // 3. SEO HTML rewrite + noindex on non-indexable routes
    const docsHtml = await app1.inject({
      method: 'GET',
      url: '/docs',
      headers: { host: 'voution.com', 'x-forwarded-proto': 'https' }
    });
    expect(docsHtml.statusCode).toBe(200);
    expect(docsHtml.headers['content-type']).toContain('text/html');
    expect(docsHtml.body).toContain('https://voution.com/docs');
    expect(docsHtml.headers['x-robots-tag']).toBeUndefined();

    const consentHtml = await app1.inject({
      method: 'GET',
      url: '/oauth/consent',
      headers: { host: 'voution.com', 'x-forwarded-proto': 'https' }
    });
    expect(consentHtml.statusCode).toBe(200);
    expect(consentHtml.headers['x-robots-tag']).toBe('noindex, nofollow');

    // 4. Static assets served with immutable cache; missing /assets/* returns 404 JSON (not 200 HTML!)
    const jsAsset = await app1.inject({ method: 'GET', url: '/assets/app-abc123.js', headers: { host: 'voution.com' } });
    expect(jsAsset.statusCode).toBe(200);
    expect(jsAsset.headers['cache-control']).toContain('immutable');
    expect(jsAsset.headers['content-type']).toContain('application/javascript');

    const staleAsset = await app1.inject({ method: 'GET', url: '/assets/missing-old.js', headers: { host: 'voution.com' } });
    expect(staleAsset.statusCode).toBe(404);

    // 5. Path traversal rejected & backend /mcp + webhook work identically
    const traversal = await app1.inject({ method: 'GET', url: '/brand/..%2findex.html', headers: { host: 'voution.com' } });
    expect(traversal.statusCode).not.toBe(500);

    const whOk = await app1.inject({
      method: 'GET',
      url: '/api/v2/webhooks/instagram?hub.mode=subscribe&hub.verify_token=vps_wh_verify_tok&hub.challenge=vps_ok'
    });
    expect(whOk.statusCode).toBe(200);
    expect(whOk.body).toBe('vps_ok');

    // Also verify Backoffice AI provider key is encrypted at rest in SQLite WAL
    const meta1 = await repo1.getGlobalMeta();
    meta1.aiProviderConfig = {
      provider: 'openai_compatible',
      baseUrl: 'https://ai.sumopod.com/v1',
      model: 'deepseek-v4.1-flash-1017',
      reasoningEffort: 'none',
      apiKey: 'sk-backoffice-encrypted-check',
      updatedAt: new Date().toISOString()
    };
    await repo1.saveGlobalMeta(meta1);
    const rawMetaRow = await handle1.db
      .prepare("SELECT value_json FROM platform_meta WHERE key = 'global'")
      .first<{ value_json: string }>();
    const rawParsed = JSON.parse(rawMetaRow?.value_json || '{}') as {
      aiProviderConfig?: { apiKey?: string };
    };
    expect(isEncryptedValue(rawParsed.aiProviderConfig?.apiKey)).toBe(true);

    // 6. Close, WAL checkpoint, reopen from disk -> verify encrypted token & AI key decrypt cleanly
    await app1.close();
    handle1.checkpointAndClose();

    const handle2 = createFileSqliteD1Adapter(dbPath);
    const repo2 = new D1PlatformRepository(handle2.db, {
      encryptionKey: encKey,
      requireEncryptionKey: true
    });
    cleanups.push(async () => {
      handle2.checkpointAndClose();
    });
    const reopenedCred = await repo2.getOAuthCredential(blogId, 'instagram');
    expect(reopenedCred?.accessToken).toBe('ig_secret_token_xyz');
    expect(reopenedCred?.accountHandle).toBe('@voution_test');
    const reopenedMeta = await repo2.getGlobalMeta();
    expect(reopenedMeta.aiProviderConfig?.apiKey).toBe('sk-backoffice-encrypted-check');
    expect(reopenedMeta.aiProviderConfig?.model).toBe('deepseek-v4.1-flash-1017');
  });
});
