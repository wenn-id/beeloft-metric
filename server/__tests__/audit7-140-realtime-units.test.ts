import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { buildApp } from '../app.js';
import { buildEmbedTrackerScript } from '../services/trackerScript.js';
import { factsOfEvent } from '../services/webEventFacts.js';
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

  let seq = 0;
  const insert = (patch: Partial<WebEventRow> = {}, minutesAgo = 0) =>
    repo.insertWebEvent({
      id: `wev_a140_${(seq += 1)}`,
      blogId,
      visitorId: 'vis-a',
      sessionId: 'ses-a',
      eventType: 'pageview',
      path: '/pricing',
      eventName: 'page_view',
      utmSource: null,
      utmMedium: null,
      referrer: null,
      countryCode: 'ID',
      countryName: 'Indonesia',
      createdAt: new Date(Date.now() - minutesAgo * 60000).toISOString(),
      ...patch
    });
  const connectWeb = async () => {
    const row = (await repo.getUserById(userId))!;
    row.workspace.brands.find((b) => b.blogId === blogId)!.connections.web.connected = true;
    await repo.saveUser(row);
  };
  const realtime = async () =>
    (await app.inject({ method: 'GET', url: `/api/v2/evolution/realtime?blogId=${blogId}`, headers: { cookie } })).json().data;
  const dailyImpressions = async () => {
    const rows = await repo.aggregateWebDailyMetrics(
      blogId,
      new Date(Date.now() - 86400000).toISOString(),
      new Date(Date.now() + 60000).toISOString()
    );
    return rows.reduce((sum, r) => sum + r.impressions, 0);
  };
  return { app, repo, blogId, trackingKey, insert, connectWeb, realtime, dailyImpressions };
}

/** Runs the shipped tracker on https://shop.example/pricing and returns what it posts. */
function runTracker() {
  const posts: Array<Record<string, unknown>> = [];
  const listeners: Record<string, (ev: unknown) => void> = {};
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v)
  };
  const sandbox: Record<string, unknown> = {
    document: {
      currentScript: { getAttribute: (name: string) => (name === 'data-key' ? 'bm_trk_test' : null) },
      referrer: '',
      addEventListener: (type: string, fn: (ev: unknown) => void) => void (listeners[type] = fn)
    },
    location: { search: '', pathname: '/pricing', hostname: 'shop.example' },
    localStorage: storage,
    sessionStorage: storage,
    history: {},
    navigator: {},
    URLSearchParams,
    URL,
    Blob,
    Math,
    Date,
    setTimeout,
    clearTimeout,
    fetch: (_url: string, init: { body: string }) => {
      posts.push(JSON.parse(init.body));
      return Promise.resolve({ ok: true, status: 200, headers: { get: () => null } });
    }
  };
  sandbox.window = sandbox;
  sandbox.addEventListener = () => undefined;
  vm.runInNewContext(buildEmbedTrackerScript('https://collector.example'), sandbox);
  return { posts, click: (href: string) => listeners.click?.({ target: { closest: () => ({ href, hostname: new URL(href).hostname }) } }) };
}

describe('Analytics audit #27 (#140): real-time pageviews, page rows and country counts share units and windows', () => {
  for (const [label, makeRepo] of REPOS) {
    it(`one pageview + one SmartLink click by the same person = 1 real-time pageview = 1 daily impression (${label})`, async () => {
      const c = await ctx(`a140-pv-${label.toLowerCase()}@example.com`, makeRepo());
      await c.connectWeb();
      await c.insert();
      await c.insert({ eventType: 'smartlink_click', eventName: 'click:Store', path: '/bio/shop' });

      const rt = await c.realtime();
      expect(rt.pageViewsLast30m).toBe(1);
      expect(await c.dailyImpressions()).toBe(1);
      expect(rt.activeVisitors).toBe(1);
    });

    it(`a visitor last seen 20 minutes ago is 0 active, and the row that still lists them is labelled as a 30-minute row (${label})`, async () => {
      const c = await ctx(`a140-win-${label.toLowerCase()}@example.com`, makeRepo());
      await c.connectWeb();
      await c.insert({}, 20);

      const rt = await c.realtime();
      expect(rt.activeVisitors).toBe(0);
      expect(rt.activeWindowMinutes).toBe(5);
      // The country / page rows cover the list window, which the response now states explicitly.
      expect(rt.listWindowMinutes).toBe(30);
      expect(rt.countries).toEqual([{ country: 'Indonesia', code: 'ID', visitors: 1 }]);
      expect(rt.topActivePages).toEqual([{ path: '/pricing', visitors: 1 }]);
    });

    it(`nine countries with one visitor each are counted as 9, while the list stays capped at eight (${label})`, async () => {
      const c = await ctx(`a140-geo-${label.toLowerCase()}@example.com`, makeRepo());
      await c.connectWeb();
      const codes = ['ID', 'SG', 'MY', 'TH', 'VN', 'PH', 'JP', 'KR', 'AU'];
      for (const [i, code] of codes.entries()) {
        await c.insert({ visitorId: `vis-${i}`, sessionId: `ses-${i}`, countryCode: code, countryName: code });
      }
      // A visitor whose country the edge did not report is not a tenth country.
      await c.insert({ visitorId: 'vis-x', sessionId: 'ses-x', countryCode: null, countryName: null });

      const rt = await c.realtime();
      expect(rt.countries).toHaveLength(8);
      expect(rt.activeCountries).toBe(9);
    });

    it(`an outbound click keeps the source page as its path and never adds the destination as an active page (${label})`, async () => {
      const c = await ctx(`a140-out-${label.toLowerCase()}@example.com`, makeRepo());
      await c.connectWeb();
      const t = runTracker();
      t.click('https://partner.example/deal?ref=1');
      expect(t.posts).toHaveLength(2);
      const [view, click] = t.posts;
      expect(click.eventName).toBe('outbound_click');
      expect(click.path).toBe('/pricing');
      expect(click.target).toBe('https://partner.example/deal?ref=1');

      for (const body of [view, click]) {
        const res = await c.app.inject({ method: 'POST', url: '/s/collect', payload: { ...body, trackingKey: c.trackingKey } });
        expect(res.statusCode).toBe(200);
      }
      // A row written by the previous embed: the destination was stored as the path.
      await c.insert({ eventType: 'event', eventName: 'outbound_click', path: 'https://old.example/landing' });

      const rt = await c.realtime();
      expect(rt.topActivePages).toEqual([{ path: '/pricing', visitors: 1 }]);
      // The destination is kept, without its query string, next to the event name.
      const stored = await c.repo.listWebEventsSince(c.blogId, new Date(Date.now() - 60000).toISOString(), 50);
      expect(stored.some((ev) => ev.eventName === 'outbound_click:https://partner.example/deal' && ev.path === '/pricing')).toBe(true);
      expect(rt.pageViewsLast30m).toBe(1);
    });
  }

  it('the materialised daily facts use the same pageview definition', () => {
    expect(factsOfEvent({ eventType: 'pageview', eventName: 'page_view' }).impressions).toBe(1);
    expect(factsOfEvent({ eventType: 'smartlink_click', eventName: 'click:Store' }).impressions).toBe(0);
    expect(factsOfEvent({ eventType: 'session', eventName: 'session_start' }).impressions).toBe(0);
  });
});
