import { describe, expect, it } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import type { PlatformRepository, WebEventRow } from '../types.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';

const REPOS = [
  ['memory', () => new MemoryPlatformRepository() as PlatformRepository],
  ['D1', () => new D1PlatformRepository(createSqliteD1Adapter().db) as PlatformRepository]
] as const;

async function ctx(email: string, repo: PlatformRepository) {
  const app = await buildApp(repo);
  const res = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name: 'Audit Owner', password: 'Password123!' }
  });
  expect(res.statusCode).toBe(200);
  const cookie = extractCookie(res.headers['set-cookie']);
  const blogId = Number(res.json().primaryBlogId);
  const status = await app.inject({ method: 'GET', url: '/api/admin/userstatus', headers: { cookie } });
  const userId = Number(status.json().userId);
  const trackingKey = (await repo.getUserById(userId))!.workspace.brands.find((b) => b.blogId === blogId)!.trackingKey;
  const realtime = () =>
    repo.aggregateRealtimeWebEvents(
      blogId,
      new Date(Date.now() - 30 * 60000).toISOString(),
      new Date(Date.now() - 5 * 60000).toISOString()
    );
  const today = new Date().toISOString().slice(0, 10);
  const daily = async () =>
    (await repo.aggregateWebDailyMetrics(blogId, `${today}T00:00:00.000Z`, `${today}T23:59:59.999Z`))[0] ?? null;
  const testBeacon = () =>
    app.inject({ method: 'POST', url: '/api/v2/settings/brands/connections/web/test', headers: { cookie }, payload: { blogId } });
  return { app, repo, cookie, blogId, userId, trackingKey, realtime, daily, testBeacon };
}

let seq = 0;
const legacyRow = (blogId: number, patch: Partial<WebEventRow>): WebEventRow => ({
  id: `wev_legacy_${(seq += 1)}`,
  blogId,
  visitorId: `vis_legacy_${seq}`,
  sessionId: `ses_legacy_${seq}`,
  eventType: 'pageview',
  path: '/',
  eventName: 'page_view',
  utmSource: null,
  utmMedium: null,
  referrer: null,
  countryCode: null,
  countryName: null,
  createdAt: new Date().toISOString(),
  ...patch
});

describe('Analytics audit #17 (#130): web events are aggregated by producer, not by event name', () => {
  for (const [label, makeRepo] of REPOS) {
    it(`one SmartLink click + one Connections test beacon = 1 active visitor, not 2 (${label})`, async () => {
      const c = await ctx(`a130-rt-${label.toLowerCase()}@example.com`, makeRepo());
      const slug = `rt-${c.blogId}-${label.toLowerCase()}`;
      const created = await c.app.inject({
        method: 'POST',
        url: '/api/v2/smart-links/links',
        headers: { cookie: c.cookie },
        payload: { blogId: c.blogId, title: 'Shop', slug }
      });
      await c.app.inject({
        method: 'PUT',
        url: `/api/v2/smart-links/links/${created.json().data.id}`,
        headers: { cookie: c.cookie },
        payload: { buttons: [{ id: 'btn-a', label: 'Store', url: 'https://example.com/', active: true }] }
      });
      const click = await c.app.inject({
        method: 'POST',
        url: `/api/v2/public/smart-links/${slug}/click`,
        payload: { buttonId: 'btn-a', visitorId: 'vis-real-1', sessionId: 'ses-real-1' }
      });
      expect(click.statusCode).toBe(200);

      const beacon = await c.testBeacon();
      expect(beacon.statusCode).toBe(200);
      expect(typeof beacon.json().data.lastTestAt).toBe('string');

      const rt = await c.realtime();
      expect(rt.activeVisitors).toBe(1);
      // #140: a SmartLink click is a click, not a page load (the daily series never counted it either).
      expect(rt.pageViewsLast30m).toBe(0);
      expect(rt.topActivePages.map((p) => p.path)).toEqual([`/bio/${slug}`]);
    });

    it(`ten test beacons add zero visitors, zero pageviews, and do not mark the website connected (${label})`, async () => {
      const c = await ctx(`a130-ten-${label.toLowerCase()}@example.com`, makeRepo());
      let lastTestAt = '';
      for (let i = 0; i < 10; i += 1) {
        const res = await c.testBeacon();
        expect(res.statusCode).toBe(200);
        lastTestAt = res.json().data.lastTestAt;
      }
      const rt = await c.realtime();
      expect(rt.activeVisitors).toBe(0);
      expect(rt.pageViewsLast30m).toBe(0);
      expect(await c.daily()).toBeNull();
      expect(await c.repo.hasBrandWebEvents(c.blogId)).toBe(false);

      // The integration check is its own timestamp, separate from traffic.
      const conns = await c.app.inject({
        method: 'GET',
        url: `/api/v2/settings/brands/connections?blogId=${c.blogId}`,
        headers: { cookie: c.cookie }
      });
      const web = conns.json().data.find((x: { network: string }) => x.network === 'web');
      expect(web.lastTestAt).toBe(lastTestAt);
      expect(web.connected).toBe(false);
    });

    it(`counts an external register_success sent by the embedded track() function (${label})`, async () => {
      const c = await ctx(`a130-ext-${label.toLowerCase()}@example.com`, makeRepo());
      const res = await c.app.inject({
        method: 'POST',
        url: '/s/collect',
        payload: {
          trackingKey: c.trackingKey,
          visitorId: 'vis_k3j2h1g0f9mi4x2abc',
          sessionId: 'ses_a1b2c3d4e5',
          eventType: 'event',
          eventName: 'register_success',
          path: '/signup/thanks'
        }
      });
      expect(res.statusCode).toBe(200);
      const day = await c.daily();
      expect(day).toMatchObject({ reach: 1, interactions: 1 });
      expect((await c.realtime()).activeVisitors).toBe(1);
      expect(await c.repo.hasBrandWebEvents(c.blogId)).toBe(true);
    });

    it(`keeps dashboard route/login/register/session telemetry out of brand metrics by producer (${label})`, async () => {
      const c = await ctx(`a130-dash-${label.toLowerCase()}@example.com`, makeRepo());
      await c.app.inject({ method: 'POST', url: '/s/session', headers: { cookie: c.cookie }, payload: { path: '/evolution' } });
      // A dashboard event with a name outside the old four-name blacklist must not leak in either.
      for (const eventName of ['route_view', 'login_success', 'register_success', 'plan_upgrade_opened']) {
        await c.app.inject({
          method: 'POST',
          url: '/s',
          headers: { cookie: c.cookie },
          payload: { visitorId: 'dash-user-1', sessionId: 'dash-ses-1', path: '/evolution', eventName }
        });
      }
      expect((await c.realtime()).activeVisitors).toBe(0);
      expect(await c.daily()).toBeNull();
      expect(await c.repo.hasBrandWebEvents(c.blogId)).toBe(false);
    });

    it(`excludes rows stored before producers existed by their identifiable signature (${label})`, async () => {
      const c = await ctx(`a130-legacy-${label.toLowerCase()}@example.com`, makeRepo());
      // Old Connections test beacon: a normal pageview with the fixed ping signature and random ids.
      for (let i = 0; i < 3; i += 1) {
        await c.repo.insertWebEvent(
          legacyRow(c.blogId, {
            eventName: 'verification_ping',
            path: '/verification-test',
            utmSource: 'beeloft_connections'
          })
        );
      }
      // Old dashboard telemetry: server-issued 16-hex session ids (or the anonymous fallback).
      await c.repo.insertWebEvent(
        legacyRow(c.blogId, { eventType: 'session', eventName: 'session_init', sessionId: 'ses_0123456789abcdef' })
      );
      await c.repo.insertWebEvent(
        legacyRow(c.blogId, { eventType: 'event', eventName: 'route_view', sessionId: 'ses_0123456789abcdef' })
      );
      await c.repo.insertWebEvent(
        legacyRow(c.blogId, { eventType: 'event', eventName: 'login_success', sessionId: 'ses-anon', visitorId: 'vis-anon' })
      );
      expect((await c.realtime()).activeVisitors).toBe(0);
      expect(await c.daily()).toBeNull();
      expect(await c.repo.hasBrandWebEvents(c.blogId)).toBe(false);

      // An external site's own register_success from the same period (embedded-tracker ids) counts.
      await c.repo.insertWebEvent(
        legacyRow(c.blogId, { eventType: 'event', eventName: 'register_success', sessionId: 'ses_a1b2c3d4e5', visitorId: 'vis_ext_1' })
      );
      expect((await c.realtime()).activeVisitors).toBe(1);
      expect(await c.daily()).toMatchObject({ reach: 1, interactions: 1 });
    });
  }

  it('does not let the public collector mint dashboard or verification events', async () => {
    const c = await ctx('a130-public@example.com', new MemoryPlatformRepository());
    for (const eventType of ['dashboard', 'verification']) {
      await c.app.inject({
        method: 'POST',
        url: '/s/collect',
        payload: { trackingKey: c.trackingKey, visitorId: `vis-${eventType}`, sessionId: 'ses-x', eventType, eventName: 'page_view', path: '/' }
      });
    }
    const rows = await c.repo.listWebEventsSince(c.blogId, '2000-01-01T00:00:00.000Z');
    expect(rows.map((r) => r.eventType)).toEqual(['pageview', 'pageview']);
  });

  it('requires write access to the brand for the test beacon', async () => {
    const c = await ctx('a130-auth@example.com', new MemoryPlatformRepository());
    const anon = await c.app.inject({ method: 'POST', url: '/api/v2/settings/brands/connections/web/test', payload: { blogId: c.blogId } });
    expect(anon.statusCode).toBe(401);
  });
});
