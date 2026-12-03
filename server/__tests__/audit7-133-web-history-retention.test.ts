import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { computeCanonicalBrandMetrics } from '../services/analyticsMetrics.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import type { PlatformRepository, WebEventRow } from '../types.js';
import { setToday } from './auditSyncHarness.js';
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
  // UTC brand: the dates below are plain UTC days (timezone bucketing is covered by #129).
  const owner = (await repo.getUserById(userId))!;
  owner.workspace.brands.find((b) => b.blogId === blogId)!.timezone = 'UTC';
  await repo.saveUser(owner);
  const metrics = async (dateFrom: string, dateTo: string, fillMissingDates = false) => {
    const fresh = (await repo.getUserById(userId))!;
    return computeCanonicalBrandMetrics({
      repo,
      workspace: fresh.workspace,
      brand: fresh.workspace.brands.find((b) => b.blogId === blogId)!,
      network: 'web',
      dateFrom,
      dateTo,
      fillMissingDates
    });
  };
  const seedStoredWebRow = async (row: { date: string; impressions: number; reach: number }) => {
    const fresh = (await repo.getUserById(userId))!;
    const map = (fresh.workspace.metricsSeries[String(blogId)] ??= {} as never);
    (map as Record<string, unknown[]>).web = [
      ...(((map as Record<string, unknown[]>).web as unknown[]) ?? []),
      { ...row, followers: row.reach, interactions: 0, clicks: 0 }
    ];
    await repo.saveUser(fresh);
  };
  return { app, repo, cookie, blogId, userId, metrics, seedStoredWebRow };
}

let seq = 0;
const pageview = (blogId: number, createdAt: string, visitorId?: string): WebEventRow => ({
  id: `wev_a133_${(seq += 1)}`,
  blogId,
  visitorId: visitorId ?? `vis_a133_${seq}`,
  sessionId: `ses_a133_${seq}`,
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

async function insertPageviews(repo: PlatformRepository, blogId: number, count: number, startIso: string, stepMs = 60000) {
  const startMs = Date.parse(startIso);
  for (let i = 0; i < count; i += 1) {
    await repo.insertWebEvent(pageview(blogId, new Date(startMs + i * stepMs).toISOString()));
  }
}

describe('Analytics audit #20 (#133): website history survives retention and has one source per day', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  for (const [label, makeRepo] of REPOS) {
    it(`60 real pageviews on a day whose raw events are pruned are still reported as 60 (${label})`, async () => {
      setToday('2026-12-03T10:00:00.000Z');
      const c = await ctx(`a133-prune-${label.toLowerCase()}@example.com`, makeRepo());
      // 2026-08-20 is 105 days old: past the 90-day raw retention.
      await insertPageviews(c.repo, c.blogId, 60, '2026-08-20T09:00:00.000Z');
      expect((await c.metrics('2026-08-20', '2026-08-20')).impressions).toBe(60);

      const pruned = await c.repo.pruneExpiredRecords(90);
      expect(pruned.deletedWebEvents).toBe(60);
      expect(await c.repo.listWebEventsSince(c.blogId, '2026-01-01T00:00:00.000Z', 100)).toHaveLength(0);

      const day = await c.metrics('2026-08-20', '2026-08-20');
      expect(day.impressions).toBe(60);
      expect(day.series).toHaveLength(1);
      expect(day.series[0]).toMatchObject({ date: '2026-08-20', impressions: 60, webSource: 'finalized', reachUnavailable: true });
      // Distinct visitors are gone with the raw events: unavailable, not a number.
      expect(day.series[0].visitors).toBeUndefined();
      expect(day.webCoverage).toMatchObject({ sources: { finalized: 1 }, reachUnavailableDays: 1 });

      // A second prune does not count the materialised day twice.
      await c.repo.pruneExpiredRecords(90);
      expect((await c.metrics('2026-08-20', '2026-08-20')).impressions).toBe(60);

      const csv = await c.app.inject({
        method: 'GET',
        url: `/api/v2/evolution/export.csv?blogId=${c.blogId}&network=web&dateFrom=2026-08-20&dateTo=2026-08-20`,
        headers: { cookie: c.cookie }
      });
      expect(csv.statusCode).toBe(200);
      const lines = csv.body.trim().split('\r\n');
      expect(lines).toHaveLength(2);
      expect(lines[1]).toContain('2026-08-20');
      expect(lines[1]).toContain(',60,');
      expect(lines[1]).toContain('finalized');
      await c.app.close();
    });

    it(`a partial older count of 40 plus 20 later disjoint events is 60, with unique reach unavailable (${label})`, async () => {
      // "Now" is 90 days after 2026-09-04T12:00Z: retention removes the first half of that day only.
      setToday('2026-12-03T12:00:00.000Z');
      const c = await ctx(`a133-partial-${label.toLowerCase()}@example.com`, makeRepo());
      await insertPageviews(c.repo, c.blogId, 40, '2026-09-04T08:00:00.000Z');
      await insertPageviews(c.repo, c.blogId, 20, '2026-09-04T15:00:00.000Z');
      await c.repo.pruneExpiredRecords(90);
      expect(await c.repo.listWebEventsSince(c.blogId, '2026-01-01T00:00:00.000Z', 100)).toHaveLength(20);

      const day = await c.metrics('2026-09-04', '2026-09-04');
      expect(day.impressions).toBe(60);
      expect(day.series[0]).toMatchObject({ impressions: 60, webSource: 'partial', reachUnavailable: true });
      expect(day.webUniqueVisitors?.basis).toBe('daily_sum');
      await c.app.close();
    });

    it(`a legacy snapshot of 90 impressions does not override 60 live pageviews of the same day (${label})`, async () => {
      setToday('2026-12-03T10:00:00.000Z');
      const c = await ctx(`a133-legacy-${label.toLowerCase()}@example.com`, makeRepo());
      await c.seedStoredWebRow({ date: '2026-12-01', impressions: 90, reach: 5 });
      await c.seedStoredWebRow({ date: '2026-11-20', impressions: 30, reach: 3 });
      await insertPageviews(c.repo, c.blogId, 60, '2026-12-01T09:00:00.000Z');

      const out = await c.metrics('2026-11-20', '2026-12-01');
      const byDate = Object.fromEntries(out.series.map((pt) => [pt.date, pt]));
      expect(byDate['2026-12-01']).toMatchObject({ impressions: 60, webSource: 'raw' });
      // A snapshot with no event coverage behind it is kept, and labelled as such.
      expect(byDate['2026-11-20']).toMatchObject({ impressions: 30, webSource: 'legacy_snapshot' });
      expect(out.impressions).toBe(90);
      expect(out.webCoverage?.sources).toMatchObject({ raw: 1, legacy_snapshot: 1 });
      await c.app.close();
    });
  }

  it('memory: one in-window event of a brand is not erased by 20,000 newer events of another brand', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const repo = new MemoryPlatformRepository();
    const a = await ctx('a133-evict-a@example.com', repo);
    await repo.insertWebEvent(pageview(a.blogId, '2026-12-01T09:00:00.000Z'));
    const otherBlogId = a.blogId + 100000;
    const startMs = Date.parse('2026-12-02T00:00:00.000Z');
    for (let i = 0; i < 20000; i += 1) {
      await repo.insertWebEvent(pageview(otherBlogId, new Date(startMs + i * 1000).toISOString(), 'vis_other'));
    }
    const day = await a.metrics('2026-12-01', '2026-12-01');
    expect(day.impressions).toBe(1);
    await a.app.close();
  }, 60000);

  it('days before any retained website history are labelled unretained instead of being reported as zero', async () => {
    setToday('2026-12-03T10:00:00.000Z');
    const c = await ctx('a133-unretained@example.com', new MemoryPlatformRepository());
    await insertPageviews(c.repo, c.blogId, 3, '2026-12-02T09:00:00.000Z');
    await c.repo.pruneExpiredRecords(90);
    const res = await c.app.inject({
      method: 'GET',
      url: `/api/v2/evolution/summary?blogId=${c.blogId}&network=web&dateFrom=2026-08-01&dateTo=2026-12-03`,
      headers: { cookie: c.cookie }
    });
    expect(res.statusCode).toBe(200);
    const data = res.json().data as {
      analyticsNotice: string | null;
      webCoverage: { unretainedDays: number; retainedFrom: string; rawRetentionDays: number };
    };
    // Retention started at 2026-09-04T10:00Z: Aug 1 .. Sep 3 (34 days) were never retained.
    expect(data.webCoverage).toMatchObject({ unretainedDays: 34, retainedFrom: '2026-09-04', rawRetentionDays: 90 });
    expect(data.analyticsNotice).toContain('no retained history');
    await c.app.close();
  });
});
