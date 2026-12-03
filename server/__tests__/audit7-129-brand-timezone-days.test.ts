import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { computeCanonicalBrandMetrics, computeRollingDateWindow } from '../services/analyticsMetrics.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import type { PlatformRepository, WebEventRow } from '../types.js';
import { createSyncHarness, setToday } from './auditSyncHarness.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';

const REPOS = [
  ['memory', () => new MemoryPlatformRepository() as PlatformRepository],
  ['D1', () => new D1PlatformRepository(createSqliteD1Adapter().db) as PlatformRepository]
] as const;

async function ctx(email: string, repo: PlatformRepository, timezone: string) {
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
  const owner = (await repo.getUserById(userId))!;
  owner.workspace.brands.find((b) => b.blogId === blogId)!.timezone = timezone;
  await repo.saveUser(owner);
  const metrics = async (dateFrom: string, dateTo: string, network = 'web') => {
    const fresh = (await repo.getUserById(userId))!;
    return computeCanonicalBrandMetrics({
      repo,
      workspace: fresh.workspace,
      brand: fresh.workspace.brands.find((b) => b.blogId === blogId)!,
      network,
      dateFrom,
      dateTo
    });
  };
  return { app, repo, cookie, blogId, userId, metrics };
}

let seq = 0;
const pageview = (blogId: number, createdAt: string, visitorId?: string): WebEventRow => ({
  id: `wev_a129_${(seq += 1)}`,
  blogId,
  visitorId: visitorId ?? `vis_a129_${seq}`,
  sessionId: `ses_a129_${seq}`,
  eventType: 'pageview',
  path: '/',
  eventName: 'page_view',
  utmSource: null,
  utmMedium: null,
  referrer: null,
  countryCode: null,
  countryName: null,
  createdAt
});

describe('Analytics audit #16 (#129): reporting days follow the brand timezone', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  for (const [label, makeRepo] of REPOS) {
    it(`Asia/Jakarta: a pageview at Dec 1 18:00Z (Dec 2 01:00 local) is reported on Dec 2, not Dec 1 (${label})`, async () => {
      const c = await ctx(`a129-web-${label.toLowerCase()}@example.com`, makeRepo(), 'Asia/Jakarta');
      await c.repo.insertWebEvent(pageview(c.blogId, '2026-12-01T18:00:00.000Z'));

      const dec2 = await c.metrics('2026-12-02', '2026-12-02');
      expect(dec2.impressions).toBe(1);
      expect(dec2.series.map((pt) => [pt.date, pt.impressions])).toEqual([['2026-12-02', 1]]);
      expect(dec2.webUniqueVisitors).toEqual({ value: 1, basis: 'period_distinct' });

      const dec1 = await c.metrics('2026-12-01', '2026-12-01');
      expect(dec1.impressions).toBe(0);
      expect(dec1.webUniqueVisitors?.value ?? 0).toBe(0);
      expect(dec2.dayConvention.timeZone).toBe('Asia/Jakarta');
      await c.app.close();
    });

    it(`a 25-hour DST day is one local day: America/New_York Nov 1 2026 (${label})`, async () => {
      const c = await ctx(`a129-dst-${label.toLowerCase()}@example.com`, makeRepo(), 'America/New_York');
      // 00:30 EDT and 23:30 EST are both Nov 1 local, 24 hours apart; 00:30 EST is Nov 2.
      await c.repo.insertWebEvent(pageview(c.blogId, '2026-11-01T04:30:00.000Z'));
      await c.repo.insertWebEvent(pageview(c.blogId, '2026-11-02T04:30:00.000Z'));
      await c.repo.insertWebEvent(pageview(c.blogId, '2026-11-02T05:30:00.000Z'));
      // 23:30 EDT on Oct 31 belongs to the day before.
      await c.repo.insertWebEvent(pageview(c.blogId, '2026-11-01T03:30:00.000Z'));

      const range = await c.metrics('2026-10-31', '2026-11-02');
      expect(range.series.map((pt) => [pt.date, pt.impressions])).toEqual([
        ['2026-10-31', 1],
        ['2026-11-01', 2],
        ['2026-11-02', 1]
      ]);
      expect((await c.metrics('2026-11-01', '2026-11-01')).impressions).toBe(2);
      await c.app.close();
    });
  }

  it('a published receipt at Dec 1 18:00Z counts as a Dec 2 post for an Asia/Jakarta brand', async () => {
    const c = await ctx('a129-receipt@example.com', new MemoryPlatformRepository(), 'Asia/Jakarta');
    const owner = (await c.repo.getUserById(c.userId))!;
    owner.workspace.plannerPosts.push({
      id: 'post-a129',
      blogId: c.blogId,
      scheduledAt: '2026-12-01T18:00:00.000Z',
      text: 'hello',
      firstComment: '',
      media: [],
      networks: ['facebook'],
      status: 'PUBLISHED',
      notes: '',
      deliveryResults: [
        { network: 'facebook', status: 'PUBLISHED', detail: 'ok', attemptedAt: '2026-12-01T18:00:00.000Z' }
      ]
    });
    await c.repo.saveUser(owner);

    const dec2 = await c.metrics('2026-12-02', '2026-12-02', 'brandSummary');
    expect([dec2.postsPublished, dec2.deliveriesPublished]).toEqual([1, 1]);
    const dec1 = await c.metrics('2026-12-01', '2026-12-01', 'brandSummary');
    expect([dec1.postsPublished, dec1.deliveriesPublished]).toEqual([0, 0]);
    await c.app.close();
  });

  it('at Dec 2 01:00 local the rolling window ends on Dec 2 and the API states the day convention', async () => {
    const nowMs = Date.parse('2026-12-01T18:00:00.000Z');
    expect(computeRollingDateWindow(7, nowMs, 'Asia/Jakarta')).toEqual({
      dateFrom: '2026-11-26',
      dateTo: '2026-12-02',
      prevDateFrom: '2026-11-19',
      prevDateTo: '2026-11-25'
    });
    // Without a timezone the helper keeps UTC days.
    expect(computeRollingDateWindow(7, nowMs).dateTo).toBe('2026-12-01');

    setToday('2026-12-01T18:00:00.000Z');
    const c = await ctx('a129-rolling@example.com', new MemoryPlatformRepository(), 'Asia/Jakarta');
    await c.repo.insertWebEvent(pageview(c.blogId, '2026-12-01T17:30:00.000Z'));
    const res = await c.app.inject({
      method: 'GET',
      url: `/api/v2/evolution/summary?blogId=${c.blogId}&network=web&days=7`,
      headers: { cookie: c.cookie }
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data as {
      series: Array<{ date: string; impressions: number }>;
      dayConvention: { timeZone: string };
    };
    expect(data.series[data.series.length - 1]).toMatchObject({ date: '2026-12-02', impressions: 1 });
    expect(data.series).toHaveLength(7);
    expect(data.dayConvention.timeZone).toBe('Asia/Jakarta');

    const csv = await c.app.inject({
      method: 'GET',
      url: `/api/v2/evolution/export.csv?blogId=${c.blogId}&network=web&days=7`,
      headers: { cookie: c.cookie }
    });
    expect(csv.statusCode).toBe(200);
    expect(csv.body.split('\r\n')[0]).toContain('date_timezone');
    expect(csv.body).toContain('2026-12-02');
    expect(csv.body).toContain('Asia/Jakarta');
    await c.app.close();
  });

  it('a provider day ending Dec 2 08:00Z (midnight Pacific) is stored as Dec 1, with the provider timezone recorded', async () => {
    setToday('2026-12-02T10:00:00.000Z');
    const h = await createSyncHarness('a129-fb@beeloft.id', 'facebook');
    await h.sync((url) => {
      if (url.includes('/insights')) {
        const name = new URL(url).searchParams.get('metric')!;
        if (name !== 'page_media_view') return { data: [] };
        return { data: [{ name, period: 'day', values: [{ value: 900, end_time: '2026-12-02T08:00:00+0000' }] }] };
      }
      if (url.includes('/posts')) return { data: [] };
      if (url.includes('fields=')) return { followers_count: 500, fan_count: 500, name: 'Page' };
      return undefined;
    });
    const rows = await h.series();
    expect(rows.find((r) => r.date === '2026-12-01')).toMatchObject({ impressions: 900 });
    expect(rows.find((r) => r.date === '2026-12-02')?.impressions ?? 0).toBe(0);
    // The follower count is an observation of the sync day in the brand's timezone (Asia/Jakarta: Dec 2 17:00).
    expect(rows.find((r) => r.date === '2026-12-02')).toMatchObject({ followers: 500, followersObserved: true });
    expect((await h.snapshot())?.providerDay).toMatchObject({ timeZone: 'America/Los_Angeles', label: 'period_covered' });

    const summary = (await h.summary(7)) as unknown as {
      dayConvention: { timeZone: string; providerDays: Array<{ network: string; timeZone: string }> };
    };
    expect(summary.dayConvention.providerDays).toEqual([
      expect.objectContaining({ network: 'facebook', timeZone: 'America/Los_Angeles' })
    ]);
    await h.app.close();
  });

  it('rows stored under the period-end date move once to the provider day, so a re-import is not counted twice', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const h = await createSyncHarness('a129-relabel@beeloft.id', 'facebook');
    // Stored by the previous convention: the Pacific day of Dec 1 (900 views) under its end date Dec 2.
    const owner = (await h.repo.getUserById(h.userId))!;
    owner.workspace.metricsSeries[String(h.blogId)] = {
      ...(owner.workspace.metricsSeries[String(h.blogId)] ?? {}),
      facebook: [
        { date: '2026-12-01', impressions: 700, reach: 0, followers: 0, interactions: 0, clicks: 0 },
        { date: '2026-12-02', impressions: 900, reach: 0, followers: 480, interactions: 0, clicks: 0, followersObserved: true }
      ]
    } as never;
    await h.repo.saveUser(owner);

    const fixtures = (url: string) => {
      if (url.includes('/insights')) {
        const name = new URL(url).searchParams.get('metric')!;
        if (name !== 'page_media_view') return { data: [] };
        return {
          data: [
            {
              name,
              period: 'day',
              values: [
                { value: 700, end_time: '2026-12-01T08:00:00+0000' },
                { value: 900, end_time: '2026-12-02T08:00:00+0000' },
                { value: 300, end_time: '2026-12-03T08:00:00+0000' }
              ]
            }
          ]
        };
      }
      if (url.includes('/posts')) return { data: [] };
      if (url.includes('fields=')) return { followers_count: 500, fan_count: 500, name: 'Page' };
      return undefined;
    };
    await h.sync(fixtures);
    await h.sync(fixtures);
    const rows = await h.series();
    const views = Object.fromEntries(rows.filter((r) => r.impressions > 0).map((r) => [r.date, r.impressions]));
    expect(views).toEqual({ '2026-11-30': 700, '2026-12-01': 900, '2026-12-02': 300 });
    expect(rows.reduce((sum, r) => sum + r.impressions, 0)).toBe(1900);
    // The follower observation of Dec 2 stays on Dec 2.
    expect(rows.find((r) => r.date === '2026-12-02')).toMatchObject({ followers: 480 });
    await h.app.close();
  });
});
