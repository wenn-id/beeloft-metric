import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { syncSingleChannel } from '../services/socialSync.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';

async function registerOwner(app: Awaited<ReturnType<typeof buildApp>>, email: string) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name: 'Analytics Owner', password: 'Password123!' }
  });
  expect(res.statusCode).toBe(200);
  const cookie = extractCookie(res.headers['set-cookie']);
  const status = await app.inject({
    method: 'GET',
    url: '/api/admin/userstatus',
    headers: { cookie }
  });
  return {
    cookie,
    userId: Number(status.json().userId),
    blogId: Number(res.json().primaryBlogId)
  };
}

describe('Analytics Engagement Rate Stability & Meta v25 Instagram Insights', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('excludes internal SPA route_view and session_init telemetry from Brand Summary and Website analytics while keeping real /s/collect beacons', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerOwner(app, 'analytics-clean@beeloft.id');

    // Connect TikTok + Instagram with realistic snapshots (IG reach temporarily 0, TikTok reach 353)
    const today = new Date().toISOString().slice(0, 10);
    const userRow = (await repo.getUserById(owner.userId))!;
    const brand = userRow.workspace.brands[0];
    brand.connections.tiktok.connected = true;
    brand.connections.tiktok.verified = true;
    brand.connections.instagram.connected = true;
    brand.connections.instagram.verified = true;
    brand.connections.web.connected = true;
    brand.connections.web.verified = true;
    userRow.workspace.metricsSeries[String(owner.blogId)] = {
      tiktok: [{ date: today, impressions: 353, reach: 353, followers: 55, interactions: 0, clicks: 0 }],
      instagram: [{ date: today, impressions: 0, reach: 0, followers: 54943, interactions: 74, clicks: 0 }]
    };
    await repo.saveUser(userRow);

    // Simulate 12 internal SPA dashboard navigations (/s route_view) and 2 reloads (/s/session session_init)
    for (let i = 0; i < 2; i += 1) {
      await app.inject({
        method: 'POST',
        url: '/s/session',
        headers: { cookie: owner.cookie },
        payload: { visitorId: 'dash-user-1', path: '/evolution/brandSummary' }
      });
    }
    for (let i = 0; i < 12; i += 1) {
      await app.inject({
        method: 'POST',
        url: '/s',
        headers: { cookie: owner.cookie },
        payload: {
          visitorId: 'dash-user-1',
          sessionId: 'dash-ses-1',
          path: i % 2 === 0 ? '/evolution/instagram' : '/evolution/brandSummary',
          eventName: 'route_view'
        }
      });
    }

    const summaryBefore = await app.inject({
      method: 'GET',
      url: `/api/v2/evolution/summary?blogId=${owner.blogId}&network=brandSummary&days=30`,
      headers: { cookie: owner.cookie }
    });
    expect(summaryBefore.statusCode).toBe(200);
    const kpisBefore = summaryBefore.json().data.kpis as Array<{ id: string; value: unknown; deltaText: string }>;
    // Internal SPA clicks must NOT inflate impressions or interactions
    expect(kpisBefore.find((k) => k.id === 'impressions')?.value).toBe(353);
    expect(kpisBefore.find((k) => k.id === 'reach')?.value).toBe(353);
    // Engagement Rate uses socialInteractions (74) / socialFollowers (54998) = 0.13% instead of 74/353 or >100%
    expect(kpisBefore.find((k) => k.id === 'engagement')?.value).toBe('0.13%');
    expect(kpisBefore.find((k) => k.id === 'engagement')?.deltaText).toBe('74 recorded interactions');

    // Sending 10 MORE internal route_views must leave Engagement Rate completely unchanged
    for (let i = 0; i < 10; i += 1) {
      await app.inject({
        method: 'POST',
        url: '/s',
        headers: { cookie: owner.cookie },
        payload: { visitorId: 'dash-user-1', sessionId: 'dash-ses-1', path: '/evolution/tiktok', eventName: 'route_view' }
      });
    }
    const summaryAfterSpa = await app.inject({
      method: 'GET',
      url: `/api/v2/evolution/summary?blogId=${owner.blogId}&network=brandSummary&days=30`,
      headers: { cookie: owner.cookie }
    });
    const kpisAfterSpa = summaryAfterSpa.json().data.kpis as Array<{ id: string; value: unknown }>;
    expect(kpisAfterSpa.find((k) => k.id === 'impressions')?.value).toBe(353);
    expect(kpisAfterSpa.find((k) => k.id === 'engagement')?.value).toBe('0.13%');

    // Real external /s/collect tracker beacons STILL count in Website & Blog analytics
    const trackingKey = brand.trackingKey!;
    const collectRes = await app.inject({
      method: 'POST',
      url: '/s/collect',
      payload: { trackingKey, visitorId: 'ext-vis-1', sessionId: 'ext-ses-1', eventType: 'pageview', eventName: 'page_view', path: '/' }
    });
    expect(collectRes.statusCode).toBe(200);

    const webSummary = await app.inject({
      method: 'GET',
      url: `/api/v2/evolution/summary?blogId=${owner.blogId}&network=web&days=30`,
      headers: { cookie: owner.cookie }
    });
    const webKpis = webSummary.json().data.kpis as Array<{ id: string; value: unknown }>;
    expect(webKpis.find((k) => k.id === 'impressions')?.value).toBe(1);
    expect(webKpis.find((k) => k.id === 'reach')?.value).toBe(1);

    await app.close();
  });

  it('syncs Instagram Insights using Meta v25 reach (time_series) and views (total_value) without deprecated impressions metric', async () => {
    const { db } = createSqliteD1Adapter();
    const repo = new D1PlatformRepository(db);
    const app = await buildApp(repo);
    const owner = await registerOwner(app, 'ig-v25-insights@beeloft.id');

    const cred = {
      blogId: owner.blogId,
      userId: owner.userId,
      network: 'instagram' as const,
      accessToken: 'SUAT_V25_TOKEN',
      refreshToken: null,
      expiresAt: null,
      accountId: '1784140011223344',
      accountHandle: '@beeloftbaby',
      updatedAt: new Date().toISOString()
    };
    await repo.saveOAuthCredential(cred);

    const seenUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      seenUrls.push(url);
      if (url.includes('fields=followers_count,username')) {
        return new Response(JSON.stringify({ followers_count: 54943, username: 'beeloftbaby' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (url.includes('/insights?metric=reach&period=day&metric_type=time_series')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                name: 'reach',
                period: 'day',
                values: [
                  { value: 1200, end_time: '2026-12-02T08:00:00+0000' },
                  { value: 2800, end_time: '2026-12-03T08:00:00+0000' }
                ]
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/insights?metric=views&period=day&metric_type=total_value')) {
        return new Response(
          JSON.stringify({
            data: [{ name: 'views', period: 'day', total_value: { value: 10000 } }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/media?fields=')) {
        return new Response(
          JSON.stringify({
            data: [
              { id: 'm1', caption: 'Post 1', media_type: 'REELS', timestamp: '2026-12-03T05:00:00+0000', like_count: 60, comments_count: 14 }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ error: { message: `Unexpected URL: ${url}` } }), { status: 400 });
    });

    const userRow = (await repo.getUserById(owner.userId))!;
    const brand = userRow.workspace.brands[0];
    brand.connections.instagram.connected = true;
    brand.connections.instagram.verified = true;

    const note = await syncSingleChannel({
      repo,
      workspace: userRow.workspace,
      brand,
      network: 'instagram',
      cred
    });
    expect(note).toMatch(/54[,.]943 followers/);
    await repo.saveUser(userRow);

    // Must never send deprecated metric=impressions,reach
    expect(seenUrls.some((u) => u.includes('metric=impressions'))).toBe(false);
    expect(seenUrls.some((u) => u.includes('metric=reach&period=day&metric_type=time_series'))).toBe(true);
    expect(seenUrls.some((u) => u.includes('metric=views&period=day&metric_type=total_value'))).toBe(true);

    const igPoints = userRow.workspace.metricsSeries[String(owner.blogId)]?.instagram ?? [];
    const totalImpressions = igPoints.reduce((s, p) => s + p.impressions, 0);
    const totalReach = igPoints.reduce((s, p) => s + p.reach, 0);
    expect(totalImpressions).toBe(10000);
    expect(totalReach).toBe(4000);
    // Proportional distribution across reach days: 1200/4000 = 30% -> 3000, 2800/4000 = 70% -> 7000
    expect(igPoints.find((p) => p.date === '2026-12-02')?.impressions).toBe(3000);
    expect(igPoints.find((p) => p.date === '2026-12-03')?.impressions).toBe(7000);

    // Evolution summary now reports real reach-based Engagement Rate: 74 / 4000 = 1.85%
    const igSummary = await app.inject({
      method: 'GET',
      url: `/api/v2/evolution/summary?blogId=${owner.blogId}&network=instagram&days=30`,
      headers: { cookie: owner.cookie }
    });
    const igKpis = igSummary.json().data.kpis as Array<{ id: string; value: unknown }>;
    expect(igKpis.find((k) => k.id === 'impressions')?.value).toBe(10000);
    expect(igKpis.find((k) => k.id === 'reach')?.value).toBe(4000);
    expect(igKpis.find((k) => k.id === 'engagement')?.value).toBe('1.85%');

    await app.close();
  });
});
