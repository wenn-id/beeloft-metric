import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { syncBrandChannelMetrics } from '../services/socialSync.js';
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

  let seq = 0;
  /** `minutesAgo` orders the rows in time: smaller = newer. */
  const insert = (minutesAgo: number, patch: Partial<WebEventRow> = {}) =>
    repo.insertWebEvent({
      id: `wev_a143_${(seq += 1)}`,
      blogId,
      visitorId: `vis_${seq}`,
      sessionId: `ses_ext_${seq}`,
      eventType: 'pageview',
      path: '/',
      eventName: 'page_view',
      utmSource: null,
      utmMedium: null,
      referrer: null,
      countryCode: null,
      countryName: null,
      createdAt: new Date(Date.now() - minutesAgo * 60000).toISOString(),
      ...patch
    });
  const syncWebDetail = async () => {
    const row = (await repo.getUserById(userId))!;
    const brand = row.workspace.brands.find((b) => b.blogId === blogId)!;
    for (const conn of Object.values(brand.connections)) conn.connected = conn.network === 'web';
    const result = await syncBrandChannelMetrics({ repo, workspace: row.workspace, brand });
    return result.details.web;
  };
  return { repo, blogId, insert, syncWebDetail };
}

describe('Analytics audit #30 (#143): the 30-day website sync message is a filtered count, not a capped sample', () => {
  for (const [label, makeRepo] of REPOS) {
    it(`2,001 external events in the last 30 days are reported as 2,001, not 2,000 (${label})`, async () => {
      const c = await ctx(`a143-cap-${label.toLowerCase()}@example.com`, makeRepo());
      for (let i = 0; i < 2001; i += 1) await c.insert(i + 1);
      // Outside the 30-day range: not counted.
      await c.insert(31 * 24 * 60);

      const detail = await c.syncWebDetail();
      expect(detail.startsWith('2001 ')).toBe(true);
      expect(await c.repo.countBrandWebEvents(c.blogId, new Date(Date.now() - 30 * 86400000).toISOString())).toBe(2001);
    }, 60000);

    it(`50 older external events behind 2,000 newer internal events are reported as 50, not 0 (${label})`, async () => {
      const c = await ctx(`a143-internal-${label.toLowerCase()}@example.com`, makeRepo());
      // Older: what the website actually recorded.
      for (let i = 0; i < 50; i += 1) await c.insert(3000 + i);

      // Newer: dashboard telemetry and Connections test beacons (never brand traffic).
      for (let i = 0; i < 2000; i += 1) {
        await c.insert(i + 1, i % 2 === 0
          ? { eventType: 'dashboard', eventName: 'route_view' }
          : { eventType: 'verification', eventName: 'verification_ping', path: '/verification-test' });
      }
      const detail = await c.syncWebDetail();
      expect(detail.startsWith('50 ')).toBe(true);
    }, 60000);
  }
});
