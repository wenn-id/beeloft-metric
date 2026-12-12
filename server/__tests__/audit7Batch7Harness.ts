import { expect } from 'vitest';
import { buildBrowserTestApp as buildApp } from './testBrowserApp.js';
import { D1PlatformRepository } from '../storage/d1Repository.js';
import { MemoryPlatformRepository } from '../storage/memoryRepository.js';
import type { BeeloftDatabase, Brand, DailyMetricPoint, NetworkKey, PlatformRepository } from '../types.js';
import { createSqliteD1Adapter, extractCookie } from './sqliteD1Helper.js';

export const REPOS = [
  ['memory', () => new MemoryPlatformRepository() as PlatformRepository],
  ['D1', () => new D1PlatformRepository(createSqliteD1Adapter().db) as PlatformRepository]
] as const;

/** A registered owner on a paid plan with an empty brand, on the given repository. */
export async function createBrandHarness(email: string, repo: PlatformRepository) {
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

  /** Loads the owner, lets the test change the workspace, and saves it through the repository. */
  async function mutate(fn: (ws: BeeloftDatabase, brand: Brand) => void): Promise<void> {
    const user = (await repo.getUserById(userId))!;
    fn(user.workspace, user.workspace.brands.find((b) => b.blogId === blogId)!);
    await repo.saveUser(user);
  }

  // Starts from a clean slate: no seeded series, posts or trackers, reports allowed, UTC days.
  {
    const user = (await repo.getUserById(userId))!;
    user.plan = 'STARTER';
    const ws = user.workspace;
    ws.brands.find((b) => b.blogId === blogId)!.timezone = 'UTC';
    ws.metricsSeries[String(blogId)] = {};
    ws.topPosts = ws.topPosts.filter((p) => p.blogId !== blogId);
    ws.plannerPosts = ws.plannerPosts.filter((p) => p.blogId !== blogId);
    ws.adCampaigns = ws.adCampaigns.filter((c) => c.blogId !== blogId);
    ws.campaignsDashboard = ws.campaignsDashboard.filter((c) => c.blogId !== blogId);
    ws.hashtags = ws.hashtags.filter((h) => h.blogId !== blogId);
    await repo.saveUser(user);
  }

  /** Marks a channel connected and stores dated rows for it, as a completed sync would. */
  async function seedDaily(
    network: NetworkKey,
    rows: Array<Partial<DailyMetricPoint> & { date: string }>
  ): Promise<void> {
    await mutate((ws, brand) => {
      const conn = brand.connections[network];
      conn.connected = true;
      conn.verified = true;
      const key = String(blogId);
      if (!ws.metricsSeries[key]) ws.metricsSeries[key] = {};
      const list = ws.metricsSeries[key][network] ?? [];
      for (const row of rows) {
        list.push({ impressions: 0, reach: 0, followers: 0, interactions: 0, clicks: 0, ...row });
      }
      ws.metricsSeries[key][network] = list;
    });
  }

  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } });
  const post = (url: string, payload: Record<string, unknown>) =>
    app.inject({ method: 'POST', url, headers: { cookie }, payload });

  async function summary(query: string) {
    return get(`/api/v2/evolution/summary?blogId=${blogId}&${query}`);
  }

  /** Data rows of the CSV export as cell arrays (header removed). */
  async function csv(query: string) {
    const res = await get(`/api/v2/evolution/export.csv?blogId=${blogId}&${query}`);
    const rows = res.statusCode === 200 ? res.body.trim().split('\r\n').slice(1).map((l) => l.split(',')) : [];
    return { res, rows };
  }

  async function workspace() {
    return (await repo.getUserById(userId))!.workspace;
  }

  return { app, repo, userId, blogId, cookie, mutate, seedDaily, get, post, summary, csv, workspace };
}

export type BrandHarness = Awaited<ReturnType<typeof createBrandHarness>>;

export function kpiOf(data: { kpis: Array<{ id: string; value: unknown; deltaText: string }> }, id: string) {
  return data.kpis.find((k) => k.id === id)!;
}
