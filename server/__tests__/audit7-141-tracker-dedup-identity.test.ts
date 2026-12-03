import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { buildApp } from '../app.js';
import { buildEmbedTrackerScript } from '../services/trackerScript.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import type { PlatformRepository } from '../types.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';

const REPOS = [
  ['memory', () => new MemoryPlatformRepository() as PlatformRepository],
  ['D1', () => new D1PlatformRepository(createSqliteD1Adapter().db) as PlatformRepository]
] as const;

type Beacon = Record<string, unknown>;

/**
 * One customer page (https://shop.example/pricing) in one browser. `embeds` copies of the brand's
 * snippet are executed; `storage: 'blocked'` makes every storage access throw, as a browser with
 * storage disabled does.
 */
function loadPage(opts: { embeds?: number; storage?: 'ok' | 'blocked'; webdriver?: boolean } = {}) {
  const posts: Beacon[] = [];
  const clickHandlers: Array<(ev: unknown) => void> = [];
  const store = new Map<string, string>();
  const blocked = () => {
    throw new Error('SecurityError: storage access denied');
  };
  const storage =
    opts.storage === 'blocked'
      ? { getItem: blocked, setItem: blocked }
      : { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  const sandbox: Record<string, unknown> = {
    document: {
      currentScript: { getAttribute: (name: string) => (name === 'data-key' ? 'bm_trk_test' : null) },
      referrer: '',
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        if (type === 'click') clickHandlers.push(fn);
      }
    },
    location: { search: '', pathname: '/pricing', hostname: 'shop.example' },
    localStorage: storage,
    sessionStorage: storage,
    history: {},
    navigator: { webdriver: opts.webdriver === true },
    URLSearchParams,
    URL,
    Blob,
    setTimeout,
    clearTimeout,
    fetch: (_url: string, init: { body: string }) => {
      posts.push(JSON.parse(init.body));
      return Promise.resolve({ ok: true, status: 200, headers: { get: () => null } });
    }
  };
  sandbox.window = sandbox;
  sandbox.addEventListener = () => undefined;
  const context = vm.createContext(sandbox);
  const script = buildEmbedTrackerScript('https://collector.example');
  for (let i = 0; i < (opts.embeds ?? 1); i += 1) vm.runInContext(script, context);
  const clickOutbound = (href: string) => {
    for (const fn of clickHandlers) fn({ target: { closest: () => ({ href, hostname: new URL(href).hostname }) } });
  };
  return { posts, clickOutbound };
}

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
  const collect = (beacon: Beacon, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url: '/s/collect', headers, payload: { ...beacon, trackingKey } });
  const totals = async () => {
    const rows = await repo.aggregateWebDailyMetrics(
      blogId,
      new Date(Date.now() - 86400000).toISOString(),
      new Date(Date.now() + 60000).toISOString()
    );
    return rows.reduce((t, r) => ({ views: t.views + r.impressions, clicks: t.clicks + r.clicks }), { views: 0, clicks: 0 });
  };
  const realtime = () =>
    repo.aggregateRealtimeWebEvents(
      blogId,
      new Date(Date.now() - 30 * 60000).toISOString(),
      new Date(Date.now() - 5 * 60000).toISOString()
    );
  const stored = () => repo.listWebEventsSince(blogId, new Date(Date.now() - 3600000).toISOString(), 100);
  return { app, repo, blogId, trackingKey, collect, totals, realtime, stored };
}

describe('Analytics audit #28 (#141): duplicate embeds, re-delivery, storage-blocked browsers and automated clients', () => {
  for (const [label, makeRepo] of REPOS) {
    it(`two copies of the embed, one load and one outbound click = 1 view and 1 click, not 2 and 2 (${label})`, async () => {
      const c = await ctx(`a141-embed-${label.toLowerCase()}@example.com`, makeRepo());
      const page = loadPage({ embeds: 2 });
      page.clickOutbound('https://partner.example/deal');

      expect(page.posts.map((p) => p.eventName)).toEqual(['page_view', 'outbound_click']);
      for (const beacon of page.posts) expect((await c.collect(beacon)).statusCode).toBe(200);

      expect(await c.totals()).toEqual({ views: 1, clicks: 1 });
    });

    it(`the same logical pageview delivered twice is stored once (${label})`, async () => {
      const c = await ctx(`a141-redeliver-${label.toLowerCase()}@example.com`, makeRepo());
      const [view] = loadPage().posts;
      expect(typeof view.eventId).toBe('string');

      const first = await c.collect(view);
      const second = await c.collect(view);
      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      expect(first.json().duplicate).toBe(false);
      expect(second.json().duplicate).toBe(true);
      expect(second.json().eventId).toBe(first.json().eventId);

      expect(await c.stored()).toHaveLength(1);
      expect(await c.totals()).toEqual({ views: 1, clicks: 0 });

      // A different logical event (a second real load) has its own id and is counted.
      const [secondLoad] = loadPage().posts;
      expect(secondLoad.eventId).not.toBe(view.eventId);
      await c.collect(secondLoad);
      expect((await c.totals()).views).toBe(2);
    });

    it(`the event id is scoped to the brand: another brand's event with the same id is not swallowed (${label})`, async () => {
      const repo = makeRepo();
      const a = await ctx(`a141-brand-a-${label.toLowerCase()}@example.com`, repo);
      const b = await ctx(`a141-brand-b-${label.toLowerCase()}@example.com`, repo);
      const [view] = loadPage().posts;
      expect((await a.collect(view)).json().duplicate).toBe(false);
      expect((await b.collect(view)).json().duplicate).toBe(false);
      expect((await a.totals()).views).toBe(1);
      expect((await b.totals()).views).toBe(1);
    });

    it(`two browsers that both reject storage are 2 visitors, not one shared vis_anon (${label})`, async () => {
      const c = await ctx(`a141-storage-${label.toLowerCase()}@example.com`, makeRepo());
      const [one] = loadPage({ storage: 'blocked' }).posts;
      const [two] = loadPage({ storage: 'blocked' }).posts;
      expect(one.visitorId).not.toBe('vis_anon');
      expect(one.sessionId).not.toBe('ses_anon');
      expect(one.visitorId).not.toBe(two.visitorId);
      await c.collect(one);
      await c.collect(two);

      expect((await c.realtime()).activeVisitors).toBe(2);
    });

    it(`a positively identified automated visit is stored as machine traffic and adds no visitor or view (${label})`, async () => {
      const c = await ctx(`a141-bot-${label.toLowerCase()}@example.com`, makeRepo());
      const [human] = loadPage().posts;
      await c.collect(human, { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36' });

      // A JS-capable crawler that names itself, and a browser under automation control.
      const [crawler] = loadPage().posts;
      await c.collect(crawler, { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' });
      const [driven] = loadPage({ webdriver: true }).posts;
      expect(driven.automated).toBe(true);
      await c.collect(driven, { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36' });

      expect((await c.realtime()).activeVisitors).toBe(1);
      expect(await c.totals()).toEqual({ views: 1, clicks: 0 });
      // Nothing is deleted: the automated beacons are kept, labelled.
      const rows = await c.stored();
      expect(rows).toHaveLength(3);
      expect(rows.filter((r) => r.eventType === 'machine')).toHaveLength(2);
    });
  }
});
