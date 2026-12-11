import { describe, expect, it } from 'vitest';
import vm from 'node:vm';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { collectDropCheckpoint } from '../services/collectDrops.js';
import { buildEmbedTrackerScript } from '../services/trackerScript.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import type { PlatformRepository } from '../types.js';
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
  const row = (await repo.getUserById(userId))!;
  const brand = row.workspace.brands.find((b) => b.blogId === blogId)!;
  brand.connections.web.connected = true;
  await repo.saveUser(row);
  const trackingKey = brand.trackingKey;

  let seq = 0;
  const pageview = (ip: string) =>
    app.inject({
      method: 'POST',
      url: '/s/collect',
      headers: { 'x-forwarded-for': ip },
      payload: { trackingKey, eventId: `ev_a142_${String((seq += 1)).padStart(6, '0')}`, visitorId: `vis_${seq}`, sessionId: `ses_${seq}`, eventType: 'pageview', eventName: 'page_view', path: '/' }
    });
  const today = new Date().toISOString().slice(0, 10);
  const storedViews = async () =>
    (await repo.aggregateWebDailyMetrics(blogId, new Date(Date.now() - 3600000).toISOString(), new Date(Date.now() + 60000).toISOString()))
      .reduce((sum, r) => sum + r.impressions, 0);
  const summary = async (network: string) =>
    (await app.inject({ method: 'GET', url: `/api/v2/evolution/summary?blogId=${blogId}&network=${network}&days=7`, headers: { cookie } })).json().data;
  const drops = () => repo.listCollectDrops(blogId, today, today);
  return { app, repo, blogId, trackingKey, pageview, storedViews, summary, drops, today };
}

describe('Analytics audit #29 (#142): collector rate limits stay, and capped traffic is reported as partial coverage', () => {
  for (const [label, makeRepo] of REPOS) {
    it(`121 pageviews in one minute from one office IP: 120 stored, the 121st rejected and reported (${label})`, async () => {
      const c = await ctx(`a142-ip-${label.toLowerCase()}@example.com`, makeRepo());
      const before = await c.summary('brandSummary');
      expect(before.webCollection).toEqual({ rejectedRequests: 0, days: 0 });
      expect(String(before.analyticsNotice ?? '')).not.toContain('coverage is partial');

      const statuses: number[] = [];
      for (let i = 0; i < 121; i += 1) statuses.push((await c.pageview('203.0.113.7')).statusCode);
      // The protection is unchanged: exactly 120 accepted per IP per minute.
      expect(statuses.filter((s) => s === 200)).toHaveLength(120);
      expect(statuses[120]).toBe(429);
      expect(await c.storedViews()).toBe(120);

      expect(await c.drops()).toEqual([{ day: c.today, ipLimited: 1, keyLimited: 0 }]);
      for (const network of ['brandSummary', 'web']) {
        const data = await c.summary(network);
        expect(data.webCollection).toEqual({ rejectedRequests: 1, days: 1 });
        expect(data.analyticsNotice).toContain('coverage is partial');
        expect(data.analyticsNotice).toContain('At least 1 tracking request');
      }
    }, 60000);

    it(`601 beacons on one key across many IPs: 600 stored, the 601st rejected and reported (${label})`, async () => {
      const c = await ctx(`a142-key-${label.toLowerCase()}@example.com`, makeRepo());
      const statuses: number[] = [];
      for (let i = 0; i < 601; i += 1) statuses.push((await c.pageview(`198.51.100.${i % 250}`)).statusCode);
      expect(statuses.filter((s) => s === 200)).toHaveLength(600);
      expect(statuses[600]).toBe(429);
      expect(await c.storedViews()).toBe(600);

      expect(await c.drops()).toEqual([{ day: c.today, ipLimited: 0, keyLimited: 1 }]);
      expect((await c.summary('brandSummary')).webCollection).toEqual({ rejectedRequests: 1, days: 1 });
    }, 120000);

    it(`drop telemetry is written at sparse checkpoints, not once per rejected beacon, and is a lower bound (${label})`, async () => {
      const c = await ctx(`a142-sparse-${label.toLowerCase()}@example.com`, makeRepo());
      let writes = 0;
      const original = c.repo.recordCollectDrops.bind(c.repo);
      c.repo.recordCollectDrops = async (...args) => {
        writes += 1;
        return original(...args);
      };
      // 120 accepted + 10 rejected.
      for (let i = 0; i < 130; i += 1) await c.pageview('203.0.113.9');

      expect(writes).toBe(4); // rejected requests 1, 2, 4 and 8
      const [day] = await c.drops();
      expect(day.ipLimited).toBe(8);
      expect(day.ipLimited).toBeLessThanOrEqual(10);
      expect(await c.storedViews()).toBe(120);
    }, 60000);

    it(`a rejected request for an unknown tracking key stores no telemetry (${label})`, async () => {
      const c = await ctx(`a142-unknown-${label.toLowerCase()}@example.com`, makeRepo());
      for (let i = 0; i < 125; i += 1) {
        await c.app.inject({ method: 'POST', url: '/s/collect', headers: { 'cf-connecting-ip': '203.0.113.11' }, payload: { trackingKey: 'bm_trk_does_not_exist' } });
      }
      expect(await c.drops()).toEqual([]);
    }, 60000);
  }

  it('checkpoints add up to the overflow at every power of two', () => {
    let total = 0;
    for (let over = 1; over <= 64; over += 1) {
      total += collectDropCheckpoint(over);
      if ((over & (over - 1)) === 0) expect(total).toBe(over);
      expect(total).toBeGreaterThanOrEqual(over / 2);
      expect(total).toBeLessThanOrEqual(over);
    }
  });

  it('the embed retries a rate-limited beacon at most 3 times, with the same event id, honouring Retry-After', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const waits: number[] = [];
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const sandbox: Record<string, unknown> = {
      document: {
        currentScript: { getAttribute: (name: string) => (name === 'data-key' ? 'bm_trk_test' : null) },
        referrer: '',
        addEventListener: () => undefined
      },
      location: { search: '', pathname: '/pricing', hostname: 'shop.example' },
      localStorage: storage,
      sessionStorage: storage,
      history: {},
      navigator: {},
      URLSearchParams,
      URL,
      Blob,
      setTimeout: (fn: () => void, ms: number) => {
        waits.push(ms);
        queueMicrotask(fn);
        return 0;
      },
      fetch: (_url: string, init: { body: string }) => {
        bodies.push(JSON.parse(init.body));
        return Promise.resolve({ ok: false, status: 429, headers: { get: (h: string) => (h === 'Retry-After' ? '7' : null) } });
      }
    };
    sandbox.window = sandbox;
    sandbox.addEventListener = () => undefined;
    vm.runInNewContext(buildEmbedTrackerScript('https://collector.example'), sandbox);
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(bodies).toHaveLength(3);
    expect(new Set(bodies.map((b) => b.eventId)).size).toBe(1);
    expect(waits).toHaveLength(2);
    for (const ms of waits) {
      expect(ms).toBeGreaterThanOrEqual(7000);
      expect(ms).toBeLessThan(7500);
    }
  });

  it('the collector exposes Retry-After to the cross-origin embed on a 429', async () => {
    const c = await ctx('a142-header@example.com', new MemoryPlatformRepository());
    let last = await c.pageview('203.0.113.13');
    for (let i = 0; i < 120; i += 1) last = await c.pageview('203.0.113.13');
    expect(last.statusCode).toBe(429);
    expect(Number(last.headers['retry-after'])).toBeGreaterThan(0);
    expect(String(last.headers['access-control-expose-headers'])).toContain('Retry-After');
    expect(last.headers['access-control-allow-origin']).toBe('*');
  }, 60000);
});
