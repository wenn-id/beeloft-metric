import { afterEach, describe, expect, it, vi } from 'vitest';
import { exchangeOAuthCallback } from '../services/oauthFlow.js';
import { resolveInstagramGraphContext } from '../services/socialTransport.js';
import type { OAuthCredentialRow } from '../types.js';
import { createSyncHarness, jsonResponse, setToday } from './auditSyncHarness.js';

type Harness = Awaited<ReturnType<typeof createSyncHarness>>;
const ENV = { META_APP_ID: 'app-1', META_APP_SECRET: 'fixture-secret' };

async function metaCallback(h: Harness, fixtures: (url: string) => unknown, env: Record<string, string> = ENV) {
  const state = `oas_meta_${Math.random().toString(36).slice(2)}`;
  await h.repo.saveOAuthState({
    state,
    userId: h.userId,
    blogId: h.blogId,
    network: 'instagram',
    codeVerifier: '',
    redirectOrigin: 'https://beeloftmetric.biz.id',
    createdAt: new Date().toISOString()
  });
  h.seenUrls.length = 0;
  vi.mocked(globalThis.fetch).mockImplementation(async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    h.seenUrls.push(url);
    const body = fixtures(url);
    if (body === undefined) return jsonResponse({ error: { message: `Unexpected URL: ${url}` } }, 400);
    return body instanceof Response ? body : jsonResponse(body);
  });
  const authenticatedUser = (await h.repo.getUserById(h.userId))!;
  return exchangeOAuthCallback({
    repo: h.repo,
    env,
    network: 'instagram',
    code: 'auth-code',
    state,
    authenticatedUser
  });
}

async function instagramState(h: Harness) {
  const ws = await h.workspace();
  const brand = ws.brands.find((b) => b.blogId === h.blogId)!;
  return {
    conn: brand.connections.instagram,
    series: ws.metricsSeries[String(h.blogId)]?.instagram ?? [],
    cred: await h.repo.getOAuthCredential(h.blogId, 'instagram')
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('#136 an Instagram channel is only ever an Instagram professional account', () => {
  it('one Page with 8,000 fans and no Instagram account: nothing is seeded and the channel stays disconnected', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('ig-136-a@example.com', 'facebook');
    const result = await metaCallback(h, (url) => {
      if (url.includes('/oauth/access_token')) return { access_token: 'user-token', expires_in: 3600 };
      if (url.includes('/me/accounts')) {
        return { data: [{ id: 'page-1', name: 'Fixture Page', fan_count: 8000, access_token: 'page-token' }] };
      }
      if (url.includes('/me/assigned_instagram_accounts')) return { data: [] };
      // The follow-up Instagram lookup fails.
      return jsonResponse({ error: { message: 'Unsupported get request' } }, 400);
    });

    expect('error' in result).toBe(true);
    if ('error' in result) expect(result.error).toContain('No Instagram professional account');
    const { conn, series, cred } = await instagramState(h);
    expect(conn.connected).toBe(false);
    expect(conn.accountId ?? '').not.toBe('page-1');
    expect(series.some((p) => p.followers === 8000)).toBe(false);
    expect(series).toEqual([]);
    expect(cred).toBeNull();
  });

  it('page discovery fails entirely: the Instagram audience stays unknown instead of connecting a placeholder', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('ig-136-b@example.com', 'facebook');
    const result = await metaCallback(h, (url) => {
      if (url.includes('/oauth/access_token')) return { access_token: 'user-token', expires_in: 3600 };
      return jsonResponse({ error: { message: 'temporarily unavailable' } }, 500);
    });
    expect('error' in result).toBe(true);
    const { conn, series, cred } = await instagramState(h);
    expect(conn.connected).toBe(false);
    expect(series).toEqual([]);
    expect(cred).toBeNull();
  });

  it('a Page that does link an Instagram professional account still connects with the Instagram ID and count', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('ig-136-c@example.com', 'facebook');
    const result = await metaCallback(h, (url) => {
      if (url.includes('/oauth/access_token')) return { access_token: 'user-token', expires_in: 3600 };
      if (url.includes('/me/accounts')) {
        return {
          data: [
            { id: 'page-0', name: 'No IG Page', fan_count: 8000, access_token: 'page-0-token' },
            {
              id: 'page-1',
              name: 'Fixture Page',
              fan_count: 9000,
              access_token: 'page-token',
              instagram_business_account: { id: 'ig-777', username: 'fixture_ig', followers_count: 1234 }
            }
          ]
        };
      }
      if (url.includes('/ig-777?fields=followers_count')) return { followers_count: 1234, username: 'fixture_ig' };
      return jsonResponse({ error: { message: 'not in fixture' } }, 400);
    });
    expect('error' in result).toBe(false);
    const { conn, series, cred } = await instagramState(h);
    expect(conn.connected).toBe(true);
    expect(conn.accountId).toBe('ig-777');
    expect(cred?.accountId).toBe('ig-777');
    expect(series.filter((p) => p.followersObserved !== false).map((p) => p.followers)).toEqual([1234]);
    expect(series.some((p) => p.followers === 8000 || p.followers === 9000)).toBe(false);
  });
});

describe('#136 Instagram direct login uses the configured Graph version on its own host', () => {
  const cred = (accessToken: string): OAuthCredentialRow => ({
    blogId: 1,
    userId: 1,
    network: 'instagram',
    accessToken,
    refreshToken: null,
    expiresAt: null,
    accountId: 'ig-777',
    accountHandle: '@ig',
    updatedAt: new Date().toISOString()
  });

  it('contract: graph.instagram.com follows META_GRAPH_API_VERSION, with its own optional override', () => {
    expect(resolveInstagramGraphContext(cred('igdirect:tok')).graphBase).toBe('https://graph.instagram.com/v25.0');
    expect(resolveInstagramGraphContext(cred('igdirect:tok'), { META_GRAPH_API_VERSION: 'v26.0' }).graphBase).toBe(
      'https://graph.instagram.com/v26.0'
    );
    expect(
      resolveInstagramGraphContext(cred('igdirect:tok'), {
        META_GRAPH_API_VERSION: 'v26.0',
        INSTAGRAM_GRAPH_API_VERSION: 'v24.0'
      }).graphBase
    ).toBe('https://graph.instagram.com/v24.0');
    // Invalid override falls back to the Meta version.
    expect(
      resolveInstagramGraphContext(cred('igdirect:tok'), { INSTAGRAM_GRAPH_API_VERSION: 'latest' }).graphBase
    ).toBe('https://graph.instagram.com/v25.0');
  });

  it('contract: a Facebook-linked token stays on graph.facebook.com with the same configured version', () => {
    const ctx = resolveInstagramGraphContext(cred('page-token'), { META_GRAPH_API_VERSION: 'v26.0' });
    expect(ctx.graphBase).toBe('https://graph.facebook.com/v26.0');
    expect(ctx.targetNode).toBe('ig-777');
  });

  it('a direct-login sync issues every request against the configured version, none against v21.0', async () => {
    setToday('2026-12-03T10:00:00Z');
    const h = await createSyncHarness('ig-136-d@example.com', 'instagram', { accessToken: 'igdirect:FIXTURE' });
    await h.sync((url) => {
      if (url.includes('/me?fields=followers_count')) return { followers_count: 50, username: 'direct_ig' };
      if (url.includes('/insights')) return { data: [] };
      if (url.includes('/me/media')) return { data: [] };
      return undefined;
    });
    const igCalls = h.seenUrls.filter((u) => u.includes('graph.instagram.com'));
    expect(igCalls.length).toBeGreaterThanOrEqual(4);
    expect(igCalls.every((u) => u.startsWith('https://graph.instagram.com/v25.0/'))).toBe(true);
    expect(h.seenUrls.some((u) => u.includes('/v21.0/'))).toBe(false);
  });
});
