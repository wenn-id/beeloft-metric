import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import type { DailyMetricPoint, NetworkKey, PlatformRepository } from '../types.js';
import { createSyncHarness, setToday } from './auditSyncHarness.js';
import { extractCookie } from './sqliteD1Helper.js';

const FROM = '2026-11-10';
const TO = '2026-11-16';
const day = (n: number) => `2026-11-${String(10 + n).padStart(2, '0')}`;
const row = (date: string, patch: Partial<DailyMetricPoint>): DailyMetricPoint => ({
  date,
  impressions: 0,
  reach: 0,
  followers: 0,
  interactions: 0,
  clicks: 0,
  ...patch
});

interface Ctx {
  app: Awaited<ReturnType<typeof buildApp>>;
  repo: PlatformRepository;
  userId: number;
  blogId: number;
  cookie: string;
}

async function memoryCtx(email: string): Promise<Ctx> {
  const repo = new MemoryPlatformRepository();
  const app = await buildApp(repo);
  const res = await app.inject({
    method: 'POST',
    url: '/api/v2/auth/register',
    payload: { email, name: 'Audit Owner', password: 'Password123!' }
  });
  expect(res.statusCode).toBe(200);
  const cookie = extractCookie(res.headers['set-cookie']);
  const status = await app.inject({ method: 'GET', url: '/api/admin/userstatus', headers: { cookie } });
  return { app, repo, cookie, userId: Number(status.json().userId), blogId: Number(res.json().primaryBlogId) };
}

async function seed(c: Ctx, series: Partial<Record<NetworkKey, DailyMetricPoint[]>>) {
  const user = (await c.repo.getUserById(c.userId))!;
  const brand = user.workspace.brands.find((b) => b.blogId === c.blogId)!;
  for (const net of Object.keys(series) as NetworkKey[]) {
    brand.connections[net].connected = true;
    brand.connections[net].accountId = `${net}-acct`;
    brand.connections[net].accountHandle = `@${net}`;
  }
  user.workspace.metricsSeries[String(c.blogId)] = series as Record<string, DailyMetricPoint[]>;
  await c.repo.saveUser(user);
}

async function visit(c: Ctx, id: string, visitorId: string, date: string) {
  await c.repo.insertWebEvent({
    id,
    blogId: c.blogId,
    visitorId,
    sessionId: `s-${id}`,
    eventType: 'pageview',
    path: '/',
    eventName: 'page_view',
    utmSource: null,
    utmMedium: null,
    referrer: null,
    countryCode: 'ID',
    countryName: 'Indonesia',
    createdAt: `${date}T12:00:00.000Z`
  });
}

async function summary(c: Ctx, network: string) {
  const res = await c.app.inject({
    method: 'GET',
    url: `/api/v2/evolution/summary?blogId=${c.blogId}&network=${network}&dateFrom=${FROM}&dateTo=${TO}`,
    headers: { cookie: c.cookie }
  });
  expect(res.statusCode).toBe(200);
  const data = res.json().data as {
    kpis: Array<{ id: string; label: string; value: unknown; deltaText: string }>;
    series: DailyMetricPoint[];
    paidTotals?: { networks: string[]; impressions: number; reach: number } | null;
    webUniqueVisitors?: { value: number; basis: string } | null;
  };
  const kpi = (id: string) => data.kpis.find((k) => k.id === id)!;
  return { data, kpi };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('#125 reach is labelled for what it is, and paid exposure is not added twice', () => {
  it.each(['d1', 'memory'] as const)(
    'one visitor on each of two days is 1 unique visitor for the period (%s repository)',
    async (kind) => {
      setToday('2026-12-03T10:00:00Z');
      const c: Ctx = kind === 'd1' ? await createSyncHarness(`reach-125-${kind}@example.com`, 'instagram') : await memoryCtx(`reach-125-${kind}@example.com`);
      await visit(c, 'e1', 'same-person', day(0));
      await visit(c, 'e2', 'same-person', day(1));

      const web = await summary(c, 'web');
      expect(web.kpi('reach').value).toBe(1);
      expect(web.kpi('reach').label).toBe('Unique Visitors');
      expect(await c.repo.countUniqueVisitorsInRange(c.blogId, `${FROM}T00:00:00.000Z`, `${TO}T23:59:59.999Z`)).toBe(1);
      expect(web.data.webUniqueVisitors).toEqual({ value: 1, basis: 'period_distinct' });
      // The chart rows keep the daily counts (1 and 1).
      expect(web.data.series.filter((p) => p.reach > 0).map((p) => p.reach)).toEqual([1, 1]);
    }
  );

  it('daily visitor rows that raw events no longer cover stay a labelled daily sum', async () => {
    setToday('2026-12-03T10:00:00Z');
    const c = await createSyncHarness('reach-125-stored@example.com', 'instagram');
    await seed(c, { web: [row(day(0), { reach: 4, followers: 4 }), row(day(1), { reach: 3, followers: 3 })] });
    const web = await summary(c, 'web');
    expect(web.kpi('reach').label).toBe('Daily Visitors (summed)');
    expect(web.kpi('reach').value).toBe(7);
    expect(web.data.webUniqueVisitors).toEqual({ value: 7, basis: 'daily_sum' });
  });

  it('the same ten people reached on seven days are shown as 70 summed daily reach, never as accounts reached', async () => {
    setToday('2026-12-03T10:00:00Z');
    const c = await createSyncHarness('reach-125-ig@example.com', 'instagram');
    await seed(c, { instagram: Array.from({ length: 7 }, (_, i) => row(day(i), { reach: 10 })) });
    const ig = await summary(c, 'instagram');
    expect(ig.kpi('reach').value).toBe(70);
    expect(ig.kpi('reach').label).toBe('Daily Reach (summed)');
    expect(ig.kpi('reach').deltaText).toContain('not unique people');
    const brand = await summary(c, 'brandSummary');
    expect(brand.kpi('reach').label).toBe('Daily Reach (summed)');
    expect(JSON.stringify([ig.data.kpis, brand.data.kpis])).not.toContain('Accounts Reached');
  });

  it('one paid exposure present in Facebook media views and in Meta Ads counts once in Total Impressions', async () => {
    setToday('2026-12-03T10:00:00Z');
    const c = await createSyncHarness('reach-125-paid@example.com', 'instagram');
    await seed(c, {
      facebook: [row(day(0), { impressions: 1, reach: 1 })],
      metaAds: [row(day(0), { impressions: 1, reach: 1, clicks: 1, interactions: 1 })]
    });
    const brand = await summary(c, 'brandSummary');
    expect(brand.kpi('impressions').value).toBe(1);
    expect(brand.kpi('reach').value).toBe(1);
    expect(brand.data.paidTotals).toEqual(
      expect.objectContaining({ networks: ['metaAds'], impressions: 1, reach: 1 })
    );
    expect(brand.kpi('impressions').deltaText).toContain('ad networks excluded');
    // The ad network's own view still reports its delivery.
    expect((await summary(c, 'metaAds')).kpi('impressions').value).toBe(1);
  });
});
