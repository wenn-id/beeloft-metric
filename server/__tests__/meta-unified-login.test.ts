import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';

async function registerAdmin(
  app: Awaited<ReturnType<typeof buildApp>>,
  repo: D1PlatformRepository,
  email = 'unified-admin@beeloft.id'
) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name: 'Unified Admin', password: 'Password123!' }
  });
  expect(res.statusCode).toBe(200);
  const regBody = res.json();
  const cookie = extractCookie(res.headers['set-cookie']);
  const status = await app.inject({
    method: 'GET',
    url: '/api/admin/userstatus',
    headers: { cookie }
  });
  const userId = Number(status.json().userId);
  const userRow = (await repo.getUserById(userId))!;
  userRow.role = 'ADMIN';
  await repo.saveUser(userRow);
  return { cookie, userId, blogId: Number(regBody.primaryBlogId) };
}

describe('Meta Instagram API with Unified Login (config_id + SUAT)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('authorizes Instagram via Meta Unified Login config_id without inline scope and connects via /me/assigned_instagram_accounts without a Facebook Page', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const admin = await registerAdmin(app, repo);

    // 1. Save Meta App ID + App Secret first (no configId yet)
    const saveMetaOnly = await app.inject({
      method: 'PUT',
      url: '/api/v2/backoffice/oauth-apps',
      headers: { cookie: admin.cookie },
      payload: {
        provider: 'meta',
        clientId: '2639236416523266',
        clientSecret: 'meta-secret-xyz'
      }
    });
    expect(saveMetaOnly.statusCode).toBe(200);

    // 2. Now save ONLY configId (preserving previously saved Meta App ID & Secret)
    const saveConfigIdOnly = await app.inject({
      method: 'PUT',
      url: '/api/v2/backoffice/oauth-apps',
      headers: { cookie: admin.cookie },
      payload: {
        provider: 'meta',
        configId: '987654321098765'
      }
    });
    expect(saveConfigIdOnly.statusCode).toBe(200);

    const appsRes = await app.inject({
      method: 'GET',
      url: '/api/v2/backoffice/oauth-apps',
      headers: { cookie: admin.cookie }
    });
    expect(appsRes.statusCode).toBe(200);
    const metaRow = (appsRes.json().data as Array<Record<string, unknown>>).find((r) => r.provider === 'meta');
    expect(metaRow?.clientId).toBe('2639236416523266');
    expect(metaRow?.hasSecret).toBe(true);
    expect(metaRow?.configId).toBe('987654321098765');
    expect(metaRow?.configIdSource).toBe('admin');

    // 3. Provider status marks Instagram direct login active in unified mode
    const provRes = await app.inject({
      method: 'GET',
      url: '/api/v2/oauth/providers',
      headers: { cookie: admin.cookie }
    });
    const igProv = (provRes.json().data as Array<Record<string, unknown>>).find((p) => p.network === 'instagram');
    expect(igProv?.configured).toBe(true);
    expect(igProv?.directInstagramConfigured).toBe(true);
    expect(igProv?.instagramLoginMode).toBe('unified');

    // 4. Authorize URL uses facebook.com dialog/oauth with config_id and NO inline scope
    const authRes = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/instagram/authorize?blogId=${admin.blogId}&mode=popup&method=instagram`,
      headers: { cookie: admin.cookie }
    });
    expect(authRes.statusCode).toBe(200);
    const authorizeUrl = new URL(authRes.json().data.authorizeUrl as string);
    expect(authorizeUrl.hostname).toBe('www.facebook.com');
    expect(authorizeUrl.pathname).toContain('/dialog/oauth');
    expect(authorizeUrl.searchParams.get('client_id')).toBe('2639236416523266');
    expect(authorizeUrl.searchParams.get('config_id')).toBe('987654321098765');
    expect(authorizeUrl.searchParams.get('response_type')).toBe('code');
    expect(authorizeUrl.searchParams.get('override_default_response_type')).toBe('true');
    expect(authorizeUrl.searchParams.get('scope')).toBeNull();
    const state = authorizeUrl.searchParams.get('state') || '';
    expect(state.startsWith('oaspigun_')).toBe(true);

    // 5. Mock Graph API callback: token exchange returns non-expiring SUAT, /me/assigned_instagram_accounts returns IG account (no FB page)
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/oauth/access_token')) {
        return new Response(JSON.stringify({ access_token: 'SUAT_TOKEN_LIVE_123', token_type: 'bearer' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('/me/assigned_instagram_accounts')) {
        return new Response(
          JSON.stringify({
            data: [{ id: '17841400999888777', username: 'beeloft_creator', followers_count: 14820 }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/17841400999888777')) {
        return new Response(
          JSON.stringify({
            id: '17841400999888777',
            username: 'beeloft_creator',
            followers_count: 14820,
            media_count: 42
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    const authStateCookie = extractCookie(authRes.headers['set-cookie']);
    const cbRes = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/instagram/callback?code=unified-auth-code&state=${encodeURIComponent(state)}`,
      headers: { cookie: `${admin.cookie}; ${authStateCookie}` }
    });
    expect(cbRes.statusCode).toBe(200);
    expect(cbRes.body).toContain('/api/v2/oauth/bridge.js');
    expect(cbRes.body).toContain('&quot;ok&quot;:true');
    expect(cbRes.body).toContain('@beeloft_creator');
    expect(fetchMock).toHaveBeenCalled();

    // 6. Saved credential stores raw SUAT (graph.facebook.com) with expiresAt = null and IG account ID
    const cred = await repo.getOAuthCredential(admin.blogId, 'instagram');
    expect(cred?.accessToken).toBe('SUAT_TOKEN_LIVE_123');
    expect(cred?.expiresAt).toBeNull();
    expect(cred?.accountId).toBe('17841400999888777');
    expect(cred?.accountHandle).toBe('@beeloft_creator');

    const userAfter = (await repo.getUserById(admin.userId))!;
    const igConn = userAfter.workspace.brands[0].connections.instagram;
    expect(igConn.connected).toBe(true);
    expect(igConn.verified).toBe(true);
    expect(igConn.accountId).toBe('17841400999888777');
    expect(igConn.accountHandle).toBe('@beeloft_creator');

    await app.close();
  });

  it('fails closed during Unified Login callback when no Instagram professional account was shared and supports Cloudflare env META_APP_ID with admin-saved configId', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo, {
      META_APP_ID: 'env-meta-id-999',
      META_APP_SECRET: 'env-meta-secret-999'
    });
    const admin = await registerAdmin(app, repo, 'unified-env@beeloft.id');

    // Admin saves only configId while META_APP_ID/SECRET come from Cloudflare env
    const saveCfg = await app.inject({
      method: 'PUT',
      url: '/api/v2/backoffice/oauth-apps',
      headers: { cookie: admin.cookie },
      payload: { provider: 'meta', configId: '555444333222' }
    });
    expect(saveCfg.statusCode).toBe(200);

    // Rejects invalid configId format
    const badCfg = await app.inject({
      method: 'PUT',
      url: '/api/v2/backoffice/oauth-apps',
      headers: { cookie: admin.cookie },
      payload: { provider: 'meta', configId: 'https://evil.example/bad id' }
    });
    expect(badCfg.statusCode).toBe(400);

    const authRes = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/instagram/authorize?blogId=${admin.blogId}&mode=popup&method=instagram`,
      headers: { cookie: admin.cookie }
    });
    expect(authRes.statusCode).toBe(200);
    const state = new URL(authRes.json().data.authorizeUrl as string).searchParams.get('state') || '';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/oauth/access_token')) {
        return new Response(JSON.stringify({ access_token: 'SUAT_NO_ASSET' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    });

    const authStateCookie2 = extractCookie(authRes.headers['set-cookie']);
    const cbRes = await app.inject({
      method: 'GET',
      url: `/api/v2/oauth/instagram/callback?code=no-asset-code&state=${encodeURIComponent(state)}`,
      headers: { cookie: `${admin.cookie}; ${authStateCookie2}` }
    });
    expect(cbRes.statusCode).toBe(200);
    expect(cbRes.body).toContain('/api/v2/oauth/bridge.js');
    expect(cbRes.body).toContain('&quot;ok&quot;:false');
    expect(cbRes.body).toContain('No Instagram professional account was shared');
    expect(await repo.getOAuthCredential(admin.blogId, 'instagram')).toBeNull();

    await app.close();
  });
});
